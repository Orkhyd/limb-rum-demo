import type { RoomClientMsg, RoomServerMsg } from "../src/types.ts";
import { forgetLastMark, recordMark, roomMarks, viewerFromQuery } from "./backend.ts";
import { type DemoFilm, findSongAt } from "./catalog.ts";
import { advance } from "./clock.ts";
import { type SyncEvent, stateMessage, viewersMessage } from "./room-sync.ts";
import { type Access, locked, STORAGE_KEY } from "./runtime.ts";

type Shared = Extract<RoomServerMsg, { type: "viewers" | "state" | "song" }>;

export function installRoomWebSocketBridge(id: string, film: DemoFilm, access: Access) {
  const you = viewerFromQuery(location.search);
  const { duration, id: movie } = film.info;
  const key = `${STORAGE_KEY}:room:${id}`;
  let socket: DemoRoomSocket | undefined;

  class DemoRoomSocket {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onclose: ((ev: CloseEvent) => void) | null = null;
    private readonly peer = crypto.randomUUID();
    private readonly channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(key) : null;
    private joined = false;
    private timer = 0;
    private nextTick = 0;

    constructor() {
      socket = this;
      if (this.channel) this.channel.onmessage = (e: MessageEvent<Shared>) => this.deliver(e.data);
      void this.update({ type: "join", viewer: you });
    }

    deliver(msg: RoomServerMsg) {
      if (this.readyState === 1) this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(msg) }));
    }

    private share(msg: Shared) {
      this.channel?.postMessage(msg);
      this.deliver(msg);
    }

    private update(event: SyncEvent) {
      return locked(key, async () => {
        if (this.readyState === 3) return;
        const change = advance(id, duration, this.peer, you, event);
        if (event.type === "join") {
          this.readyState = 1;
          this.onopen?.();
          this.timer = window.setInterval(() => {
            if (Date.now() >= this.nextTick) void this.update({ type: "tick" });
          }, 500);
          void access(false, (db) => roomMarks(db, id, you.id)).then((marks) => this.deliver({ type: "marks", marks }));
        }
        const state = stateMessage(change.room);
        this.nextTick = Date.now() + Math.min(15000, state.playing ? (duration - state.position) * 1000 : 15000);
        if (change.state) this.share(state);
        else if (event.type === "join") this.deliver(state);
        if (change.viewers) this.share({ type: "viewers", viewers: viewersMessage(change.room, Date.now()) });
      });
    }

    send(raw: string) {
      if (this.readyState !== 1) return;
      const msg = JSON.parse(raw) as RoomClientMsg;
      if (msg.type === "ping") {
        window.setTimeout(() => this.deliver({ type: "pong", t: msg.t, serverNow: Date.now() }), 12);
      } else if (msg.type === "mark") {
        const position = Math.min(duration, Math.max(0, msg.position));
        void access(true, (db) => recordMark(db, id, movie, position, you)).then(() => this.deliver({ type: "marked", position }));
      } else if (msg.type === "unmark") {
        void access(true, (db) => forgetLastMark(db, id, you.id)).then((position) => {
          if (position !== null) this.deliver({ type: "unmarked", position });
        });
      } else if (msg.type === "song") {
        const position = msg.position;
        const cue = findSongAt(movie, position);
        const song = cue?.coverArt ? { ...cue, coverArt: new URL(cue.coverArt, location.origin).href } : cue;
        window.setTimeout(() => {
          if (this.readyState !== 1) return;
          if (song) this.share({ type: "song", by: you, position, result: "hit", song });
          else this.deliver({ type: "song", by: you, position, result: "miss", song: null });
        }, 850);
      } else {
        if (msg.type === "joined") this.joined = true;
        void this.update({ ...msg, id: you.id });
      }
    }

    close() {
      if (this.readyState === 3) return;
      clearInterval(this.timer);
      // pagehide may be the last turn of this tab, so publish the departure synchronously.
      if (this.readyState === 1) {
        this.readyState = 3;
        const { room, state } = advance(id, duration, this.peer, you, { type: "leave", id: you.id, joined: this.joined });
        this.share({ type: "viewers", viewers: viewersMessage(room, Date.now()) });
        if (state) this.share(stateMessage(room));
      }
      this.readyState = 3;
      this.channel?.close();
      this.onclose?.(new CloseEvent("close", { code: 1000, wasClean: true }));
    }
  }

  const Native = globalThis.WebSocket;
  globalThis.WebSocket = new Proxy(Native, {
    construct(target, args) {
      if (new URL(args[0], location.href).pathname === `/w/${id}/ws`) return new DemoRoomSocket();
      return Reflect.construct(target, args);
    },
  });
  window.addEventListener("pagehide", () => socket?.close());
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) location.reload();
  });
  return (msg: RoomServerMsg) => socket?.deliver(msg);
}
