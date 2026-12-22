import { startRoom } from "../public/room.ts";
import { createDemoBackend, DEFAULT_ROOM_ID, getRoomRow, prepareDemoDb } from "./backend.ts";
import { FILM_BY_ID } from "./catalog.ts";
import { createDbStore, installFetchBridge, startDemo } from "./kit/index.ts";
import { demoStill } from "./stills.ts";
import { installRoomWebSocketBridge } from "./ws-bridge.ts";

const STORAGE_KEY = "limb-rum-demo:db:v2";

function ensureRoomPath(): string {
  const parts = location.pathname.split("/").filter(Boolean);
  if (parts[0] === "w" && parts[1]) {
    return decodeURIComponent(parts[1]);
  }
  const target = `/w/${DEFAULT_ROOM_ID}${location.search}${location.hash}`;
  history.replaceState(null, "", target);
  return DEFAULT_ROOM_ID;
}

function installVideoSrcRewrite(resolveMovieMedia: (roomId: string) => string | null): void {
  const video = document.getElementById("video");
  if (!(video instanceof HTMLVideoElement)) return;
  const proto = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
  if (!proto?.set || !proto.get) return;
  const nativeSet = proto.set;
  const nativeGet = proto.get;
  Object.defineProperty(video, "src", {
    configurable: true,
    get() {
      return nativeGet.call(this);
    },
    set(value: string) {
      const m = /^\/w\/([^/]+)\/media\/raw$/.exec(value);
      if (m) {
        const media = resolveMovieMedia(decodeURIComponent(m[1]));
        if (media) {
          nativeSet.call(this, media);
          return;
        }
      }
      nativeSet.call(this, value);
    },
  });
}

function enhanceBanner(roomId: string): void {
  const banner = document.querySelector<HTMLElement>("[data-demo-banner]");
  if (!banner) return;
  banner.classList.add("demo-room-banner");

  const hostLink = document.createElement("a");
  hostLink.href = "/host.html";
  hostLink.className = "demo-banner-btn";
  hostLink.textContent = "Host lobby";

  const secondBtn = document.createElement("button");
  secondBtn.type = "button";
  secondBtn.className = "demo-banner-btn";
  secondBtn.textContent = "Open 2nd viewer";
  secondBtn.title = "Opens another browser tab synced live with this room via BroadcastChannel";
  secondBtn.addEventListener("click", () => {
    const tab = window.open(`/w/${encodeURIComponent(roomId)}?as=Guest`, "_blank");
    if (tab) tab.opener = null;
  });

  const resetBtn = banner.querySelector("[data-demo-reset]");
  if (resetBtn) {
    banner.insertBefore(hostLink, resetBtn);
    banner.insertBefore(secondBtn, resetBtn);
  } else {
    banner.append(hostLink, secondBtn);
  }

  const fit = () => document.documentElement.style.setProperty("--demo-h", `${banner.offsetHeight}px`);
  fit();
  new ResizeObserver(fit).observe(banner);
}

const roomId = ensureRoomPath();

const runtime = await startDemo({
  storageKey: STORAGE_KEY,
  wasmUrl: "/sql-wasm.wasm",
  prepare: prepareDemoDb,
  createHandler: (db) => createDemoBackend(db),
});

const roomApiHandler = createDemoBackend(runtime.db, { still: demoStill });
installFetchBridge(roomApiHandler, { prefix: "/w/" });

const store = createDbStore(STORAGE_KEY);
installRoomWebSocketBridge(runtime.db, () => {
  store.save(runtime.db.serialize());
});

installVideoSrcRewrite((id) => {
  const row = getRoomRow(runtime.db, id);
  return row ? (FILM_BY_ID.get(row.movie_id)?.mediaPath ?? null) : null;
});

enhanceBanner(roomId);

void startRoom();
