import type { RoomServerMsg, RoomSummary } from "../src/types.ts";
import { createDemoBackend, prepareDemoDb } from "./backend.ts";
import { createDbStore, Database, type StartDemoOptions, startDemo } from "./kit/index.ts";
import { demoStill } from "./stills.ts";

export const STORAGE_KEY = "limb-rum-demo:db:v3";
const banner: StartDemoOptions["banner"] = {
  appName: "limb-rum",
  tagline: "One film, two tabs, a shared clock.",
  accent: "#ffbc00",
  tone: "dark",
  repoUrl: "https://github.com/Orkhyd/limb-rum-demo",
  tips: [
    "Join in both tabs. Pause in one, then jump ahead in the other.",
    "Press B to mark a moment for c-limb. Only you see it. Z takes it back.",
    "Press S to share the current soundtrack cue. Switch Audio to hear the scene’s ambience.",
    "In Subtitles, choose Find more subtitles. Pick a festival cut and watch the demo match its lines to the voices.",
  ],
};

export type Notice = Extract<RoomServerMsg, { type: "subtitle" | "subtitleRemoved" | "ended" }>;
export type Access = <T>(write: boolean, run: (db: Database) => T | Promise<T>) => Promise<T>;

export async function locked<T>(key: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(key, run) : run();
}

// A tab's copy of SQLite goes stale as soon as another viewer writes a mark or the host ends a room.
// Serialize read/modify/write, keeping the kit's boot snapshot untouched so it can't overwrite newer work.
export async function boot(opts: {
  roomId?: string;
  summary?: (room: RoomSummary) => RoomSummary;
  notice?: (msg: Notice) => void;
  subtitle?: (key: string, headers: Headers) => void;
}) {
  const store = createDbStore(STORAGE_KEY);
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(STORAGE_KEY) : null;
  const receive = (id: string, msg: Notice) => {
    if (id === opts.roomId) opts.notice?.(msg);
  };
  if (channel) channel.onmessage = ({ data }) => receive(data.id, data.msg);
  const notify = (id: string, msg: Notice) => {
    channel?.postMessage({ id, msg });
    receive(id, msg);
  };
  const home = opts.roomId ? "/" : "/host.html";
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY && e.newValue === null) location.replace(home);
  });

  const access: Access = (write, run) =>
    locked(STORAGE_KEY, async () => {
      const bytes = store.load();
      if (!bytes) return run(runtime.db);
      const db = Database.deserialize(bytes);
      try {
        const result = await run(db);
        if (write) store.save(db.serialize());
        return result;
      } finally {
        db.close();
      }
    });
  const runtime = await locked(STORAGE_KEY, () =>
    startDemo({
      banner,
      storageKey: STORAGE_KEY,
      wasmUrl: "/sql-wasm.wasm",
      prepare: prepareDemoDb,
      reload: () => location.replace(home),
      prefix: opts.roomId ? "/w/" : "/api/",
      createHandler: () => async (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/subtitles")) await new Promise((resolve) => setTimeout(resolve, request.method === "GET" ? 280 : 450));
        const response = await access(request.method !== "GET", (db) =>
          createDemoBackend(db, { still: demoStill, summary: opts.summary, notify })(request),
        );
        const key = /\/media\/subs\/([^/]+)$/.exec(path)?.[1];
        if (key && response.ok) opts.subtitle?.(key, response.headers);
        return response;
      },
    }),
  );
  return { access, db: runtime.db };
}

export function link(label: string, href: string, newTab = false) {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = label;
  if (newTab) {
    anchor.target = "_blank";
    anchor.rel = "noopener";
  }
  document.querySelector("[data-dk-source]")?.before(anchor);
  return anchor;
}
