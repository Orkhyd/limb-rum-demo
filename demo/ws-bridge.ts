import type { RoomClientMsg, RoomPerson, RoomServerMsg, RoomStateMsg, RoomViewer } from "../src/types.ts";
import { CAMILLE, DEFAULT_ROOM_ID, DEFAULT_ROOM_POSITION, getRoomRow, recordMark, roomMarks, SACHA, viewerFromQuery } from "./backend.ts";
import { FILM_BY_ID, findSongAt } from "./catalog.ts";
import type { Database } from "./kit/sqlite.ts";

type PeerMsg =
  | { kind: "state"; state: RoomStateMsg; senderId: string }
  | { kind: "presence"; viewer: RoomViewer; peerId: string }
  | { kind: "leave"; peerId: string }
  | { kind: "marked"; by: RoomPerson; position: number; senderId: string }
  | { kind: "song"; msg: Extract<RoomServerMsg, { type: "song" }>; senderId: string }
  | { kind: "ask-state"; peerId: string };

const COMPANIONS: readonly RoomViewer[] = [
  { ...CAMILLE, status: "ready" },
  { ...SACHA, status: "ready" },
];

export function installRoomWebSocketBridge(db: Database, onPersist: () => void): () => void {
  const NativeWebSocket = globalThis.WebSocket;

  class DemoRoomSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;

    readonly url: string;
    readyState = 0;
    bufferedAmount = 0;
    extensions = "";
    protocol = "";
    binaryType: BinaryType = "blob";

    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onclose: ((ev: CloseEvent) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;

    private readonly roomId: string;
    private readonly movieId: string;
    private readonly duration: number;
    private readonly peerId = crypto.randomUUID();
    private readonly you: RoomPerson;
    private readonly peers = new Map<string, RoomViewer>();
    private channel: BroadcastChannel | null = null;
    private myStatus: RoomViewer["status"] = "lobby";
    private state: RoomStateMsg;

    constructor(url: string) {
      super();
      this.url = url;
      const parsed = new URL(url, location.href);
      const match = /^\/w\/([^/]+)\/ws$/.exec(parsed.pathname);
      this.roomId = match ? decodeURIComponent(match[1]) : "";
      const row = getRoomRow(db, this.roomId);
      const film = row ? FILM_BY_ID.get(row.movie_id) : undefined;
      this.movieId = film?.info.id ?? "";
      this.duration = film?.info.duration ?? 0;
      this.you = viewerFromQuery(location.search);
      this.state = {
        type: "state",
        playing: false,
        held: false,
        position: this.roomId === DEFAULT_ROOM_ID ? DEFAULT_ROOM_POSITION : 0,
        updatedAt: Date.now(),
        audio: 1,
        action: null,
        by: null,
        waitingFor: [],
      };

      if (!row || !film) {
        queueMicrotask(() => {
          this.readyState = 3;
          this.emitClose(4404, "room ended");
        });
        return;
      }

      if (typeof BroadcastChannel !== "undefined") {
        this.channel = new BroadcastChannel(`limb-rum-demo:room:${this.roomId}`);
        this.channel.onmessage = (ev: MessageEvent<PeerMsg>) => this.onPeer(ev.data);
      }

      window.setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        const openEv = new Event("open");
        this.onopen?.(openEv);
        this.dispatchEvent(openEv);
        this.postPeer({ kind: "ask-state", peerId: this.peerId });
        this.postPeer({ kind: "presence", viewer: this.selfViewer(), peerId: this.peerId });
        this.deliver(this.state);
        this.deliver({ type: "viewers", viewers: this.allViewers() });
        const marks = roomMarks(db, this.roomId);
        if (marks.length) this.deliver({ type: "marks", marks });
      }, 45);
    }

    private selfViewer(): RoomViewer {
      return { ...this.you, status: this.myStatus };
    }

    private allViewers(): RoomViewer[] {
      const list: RoomViewer[] = [this.selfViewer()];
      const seen = new Set<string>([this.you.id]);
      for (const peer of this.peers.values()) {
        if (!seen.has(peer.id)) {
          seen.add(peer.id);
          list.push(peer);
        }
      }
      for (const companion of COMPANIONS) {
        if (!seen.has(companion.id)) {
          seen.add(companion.id);
          list.push(companion);
        }
      }
      return list;
    }

    private currentPosition(now: number): number {
      const elapsed = this.state.playing ? Math.max(0, now - this.state.updatedAt) / 1000 : 0;
      return Math.min(Math.max(this.state.position + elapsed, 0), this.duration);
    }

    private deliver(msg: RoomServerMsg): void {
      if (this.readyState !== 1) return;
      const ev = new MessageEvent("message", { data: JSON.stringify(msg) });
      this.onmessage?.(ev);
      this.dispatchEvent(ev);
    }

    private postPeer(msg: PeerMsg): void {
      try {
        this.channel?.postMessage(msg);
      } catch {}
    }

    private onPeer(msg: PeerMsg): void {
      if (this.readyState !== 1) return;
      if (msg.kind === "ask-state") {
        this.postPeer({ kind: "presence", viewer: this.selfViewer(), peerId: this.peerId });
        this.postPeer({ kind: "state", state: this.state, senderId: this.peerId });
        return;
      }
      if (msg.kind === "presence") {
        this.peers.set(msg.peerId, msg.viewer);
        this.deliver({ type: "viewers", viewers: this.allViewers() });
        return;
      }
      if (msg.kind === "leave") {
        this.peers.delete(msg.peerId);
        this.deliver({ type: "viewers", viewers: this.allViewers() });
        return;
      }
      if (msg.kind === "state") {
        if (msg.state.updatedAt >= this.state.updatedAt) {
          this.state = msg.state;
          this.deliver(this.state);
        }
        return;
      }
      if (msg.kind === "marked") {
        this.deliver({ type: "marked", by: msg.by, position: msg.position });
        return;
      }
      if (msg.kind === "song") {
        this.deliver(msg.msg);
      }
    }

    send(raw: string): void {
      if (this.readyState !== 1) return;
      let msg: RoomClientMsg;
      try {
        msg = JSON.parse(raw) as RoomClientMsg;
      } catch {
        return;
      }
      const now = Date.now();
      if (msg.type === "ping") {
        window.setTimeout(() => {
          this.deliver({ type: "pong", t: msg.t, serverNow: Date.now() });
        }, 12);
        return;
      }
      if (msg.type === "joined") {
        this.myStatus = "ready";
        this.postPeer({ kind: "presence", viewer: this.selfViewer(), peerId: this.peerId });
        this.deliver({ type: "viewers", viewers: this.allViewers() });
        if (!this.state.playing && this.state.action === null) {
          this.state = {
            ...this.state,
            playing: true,
            updatedAt: now,
            action: "play",
            by: this.you,
          };
          this.postPeer({ kind: "state", state: this.state, senderId: this.peerId });
          this.deliver(this.state);
        }
        return;
      }
      if (msg.type === "status") {
        this.myStatus = msg.status === "preparing" ? "catching-up" : msg.status;
        this.postPeer({ kind: "presence", viewer: this.selfViewer(), peerId: this.peerId });
        this.deliver({ type: "viewers", viewers: this.allViewers() });
        return;
      }
      if (msg.type === "play") {
        const pos = this.currentPosition(now);
        this.state = {
          ...this.state,
          playing: true,
          held: false,
          position: pos >= this.duration - 0.2 ? 0 : pos,
          updatedAt: now,
          action: "play",
          by: this.you,
          waitingFor: [],
        };
        this.postPeer({ kind: "state", state: this.state, senderId: this.peerId });
        this.deliver(this.state);
        return;
      }
      if (msg.type === "pause") {
        const pos = Math.min(Math.max(msg.position, 0), this.duration);
        this.state = {
          ...this.state,
          playing: false,
          held: false,
          position: pos,
          updatedAt: now,
          action: "pause",
          by: this.you,
          waitingFor: [],
        };
        this.postPeer({ kind: "state", state: this.state, senderId: this.peerId });
        this.deliver(this.state);
        return;
      }
      if (msg.type === "seek") {
        const pos = Math.min(Math.max(msg.position, 0), this.duration);
        this.state = {
          ...this.state,
          position: pos,
          updatedAt: now,
          action: "seek",
          by: this.you,
        };
        this.postPeer({ kind: "state", state: this.state, senderId: this.peerId });
        this.deliver(this.state);
        return;
      }
      if (msg.type === "audio") {
        this.state = {
          ...this.state,
          position: this.currentPosition(now),
          updatedAt: now,
          audio: msg.index,
          action: "audio",
          by: this.you,
        };
        this.postPeer({ kind: "state", state: this.state, senderId: this.peerId });
        this.deliver(this.state);
        return;
      }
      if (msg.type === "mark") {
        const pos = Math.min(Math.max(msg.position, 0), this.duration);
        recordMark(db, this.roomId, this.movieId, pos, this.you);
        onPersist();
        this.postPeer({ kind: "marked", by: this.you, position: pos, senderId: this.peerId });
        this.deliver({ type: "marked", by: this.you, position: pos });
        return;
      }
      if (msg.type === "song") {
        const pos = Math.min(Math.max(msg.position, 0), this.duration);
        const song = findSongAt(this.movieId, pos);
        window.setTimeout(() => {
          const reply: Extract<RoomServerMsg, { type: "song" }> = song
            ? { type: "song", by: this.you, position: pos, result: "hit", song }
            : { type: "song", by: this.you, position: pos, result: "miss", song: null };
          if (reply.result === "hit") {
            this.postPeer({ kind: "song", msg: reply, senderId: this.peerId });
          }
          this.deliver(reply);
        }, 420);
      }
    }

    private emitClose(code: number, reason: string): void {
      const ev = new CloseEvent("close", { code, reason, wasClean: code === 1000 });
      this.onclose?.(ev);
      this.dispatchEvent(ev);
    }

    close(code = 1000, reason = ""): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.postPeer({ kind: "leave", peerId: this.peerId });
      this.channel?.close();
      this.channel = null;
      this.emitClose(code, reason);
    }
  }

  const PatchedWebSocket = function (url: string | URL, protocols?: string | string[]) {
    const href = typeof url === "string" ? url : url.toString();
    const parsed = new URL(href, location.href);
    if (/^\/w\/[^/]+\/ws$/.test(parsed.pathname)) {
      return new DemoRoomSocket(href) as unknown as WebSocket;
    }
    return new NativeWebSocket(url, protocols);
  } as unknown as typeof WebSocket;

  Object.defineProperties(PatchedWebSocket, {
    CONNECTING: { value: 0 },
    OPEN: { value: 1 },
    CLOSING: { value: 2 },
    CLOSED: { value: 3 },
  });

  globalThis.WebSocket = PatchedWebSocket;
  return () => {
    globalThis.WebSocket = NativeWebSocket;
  };
}
