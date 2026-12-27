// The room's shared clock: pure state transitions. The server is authoritative over {playing, position, updatedAt};
// the WebSocket layer feeds events in, broadcasts what the flags say changed, and owns no policy.
import type { RoomAction, RoomPerson, RoomStateMsg, RoomViewer } from "../src/types.ts";

/**
 * A viewer stalled for longer than this stops holding the room, so one dead connection cannot freeze the viewers who
 * can watch. It never applies while nobody joined is ready: the clock would only run ahead over black screens.
 */
export const STALL_HOLD_MS = 30_000;

/** One per person: `conns` counts their sockets, `joinedConns` those that pressed Join (the status belongs to them). */
export type SyncViewer = RoomPerson & {
  conns: number;
  joinedConns: number;
  status: "lobby" | "ready" | "preparing" | "stalled";
  stalledSince: number | null;
};
export type SyncRoom = {
  duration: number;
  playing: boolean; // what the people asked for
  audio: number | null; // the room's shared track
  held: boolean; // someone stalled, or nobody joined can watch yet: effective playback is paused
  position: number; // seconds at updatedAt
  updatedAt: number; // ms
  action: RoomAction | null;
  by: RoomPerson | null;
  viewers: SyncViewer[];
};
export type SyncEvent =
  | { type: "join"; viewer: RoomPerson }
  | { type: "joined"; id: string }
  | { type: "leave"; id: string; joined: boolean } // joined: the closing socket had sent `joined`
  | { type: "play"; id: string }
  | { type: "pause"; id: string; position: number }
  | { type: "seek"; id: string; position: number }
  | { type: "audio"; id: string; index: number }
  | { type: "status"; id: string; status: Exclude<SyncViewer["status"], "lobby"> }
  | { type: "tick" };

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
const stallHolds = (v: SyncViewer, now: number) =>
  v.status === "stalled" && v.stalledSince !== null && now - v.stalledSince < STALL_HOLD_MS;
/** Someone pressed Join and nobody who did can watch yet (all preparing or stalled). */
const nobodyReady = (viewers: readonly SyncViewer[]) => {
  const joined = viewers.filter((v) => v.status !== "lobby");
  return joined.length > 0 && joined.every((v) => v.status !== "ready");
};
/**
 * Who holds the room at `now`. While nobody is ready, every joined viewer does, with no time limit: a lone viewer
 * loading the original on 4G freezes the clock instead of watching it run ahead. Once someone is ready, only a recent
 * stall holds: a late joiner preparing holds nothing, and a long stall gives up so the ready viewers keep watching.
 */
const holdersAt = (viewers: readonly SyncViewer[], now: number): ((v: SyncViewer) => boolean) =>
  nobodyReady(viewers) ? (v) => v.status !== "lobby" : (v) => stallHolds(v, now);
const person = (v: RoomPerson): RoomPerson => ({
  id: v.id,
  name: v.name,
  avatarUrl: v.avatarUrl,
  ...(v.colour === undefined ? {} : { colour: v.colour }),
});

export function newSyncRoom(duration: number, now: number, audio: number | null): SyncRoom {
  return { duration, audio, playing: false, held: false, position: 0, updatedAt: now, action: null, by: null, viewers: [] };
}

export function positionAt(r: SyncRoom, now: number): number {
  const moved = r.playing && !r.held ? (now - r.updatedAt) / 1000 : 0;
  return clamp(r.position + moved, r.duration);
}

export function reduce(r: SyncRoom, e: SyncEvent, now: number): { room: SyncRoom; state: boolean; viewers: boolean } {
  // Rebase first, with the stored `held`: the time since updatedAt was played (or frozen) under the old rules.
  const next: SyncRoom = { ...r, position: positionAt(r, now), updatedAt: now, viewers: r.viewers.map((v) => ({ ...v })) };
  let state = false;
  let viewers = false;
  const author = next.viewers.find((v) => "id" in e && v.id === e.id);
  const by = author ? person(author) : null;

  // The film ran out: the room stops there, or every page would start the film again to follow a room that "plays".
  // Judged on what was played until now, so a jump to the last second is said as a jump first.
  if (next.playing && !next.held && next.position >= next.duration) {
    next.playing = false;
    next.action = "end";
    next.by = null;
    state = true;
  }

  switch (e.type) {
    case "join": {
      const known = next.viewers.find((v) => v.id === e.viewer.id);
      if (known) known.conns++;
      else next.viewers.push({ ...person(e.viewer), conns: 1, joinedConns: 0, status: "lobby", stalledSince: null });
      viewers = true;
      break;
    }
    case "joined":
      if (!author) break;
      author.joinedConns++;
      // A second tab of the same person pressing Join keeps the status the first one reports.
      if (author.status !== "lobby") break;
      author.status = "preparing";
      viewers = true;
      break;
    case "leave": {
      if (!author) break;
      author.conns--;
      if (e.joined) author.joinedConns--;
      if (author.conns <= 0) next.viewers = next.viewers.filter((v) => v !== author);
      else if (author.joinedConns <= 0 && author.status !== "lobby") {
        // Their last joined tab closed and a Join-card tab stays (the invite opened twice): they are not watching any
        // more, so they neither keep the room in use nor hold it with the stall of a tab that is gone.
        author.status = "lobby";
        author.stalledSince = null;
      }
      viewers = true;
      break;
    }
    case "play":
      // Already meant to play (held or not): nothing changes, and the last action keeps its caption, so a Play
      // pressed during a hold never reads "Léa resumed" over a frozen picture.
      // Nor at the film's end, where there is nothing left to play.
      if (!author || next.playing || next.position >= next.duration) break;
      next.playing = true;
      next.action = "play";
      next.by = by;
      state = true;
      break;
    case "pause":
      if (!author) break;
      next.playing = false;
      next.position = clamp(e.position, next.duration);
      next.action = "pause";
      next.by = by;
      state = true;
      break;
    case "seek":
      if (!author) break;
      next.position = clamp(e.position, next.duration);
      next.action = "seek";
      next.by = by;
      state = true;
      break;
    case "audio":
      // Position and hold are untouched: only the track changes. Choosing the current track says nothing new.
      if (!author || next.audio === e.index) break;
      next.audio = e.index;
      next.action = "audio";
      next.by = by;
      state = true;
      break;
    case "status":
      // A viewer on the Join card has no stream to report: its status waits for `joined`.
      if (!author || author.status === "lobby") break;
      // The clock starts when the stall starts; repeated stalled reports must not extend it.
      if (e.status === "stalled") author.stalledSince ??= now;
      else author.stalledSince = null;
      if (author.status !== e.status) viewers = true;
      author.status = e.status;
      break;
    case "tick":
      break;
  }

  // A stall expiring, or another viewer becoming ready, changes a label ("stalled" to "catching-up") without any event
  // about that viewer. updatedAt is rebased on every reduce, so r.updatedAt is the previous evaluation: compare the
  // labels then and now.
  const before = new Map(r.viewers.map((v) => [v.id, viewerLabel(v, r.viewers, r.updatedAt)]));
  if (next.viewers.some((v) => before.has(v.id) && before.get(v.id) !== viewerLabel(v, next.viewers, now))) viewers = true;

  const held = next.playing && next.viewers.some(holdersAt(next.viewers, now));
  if (held !== next.held) {
    next.held = held;
    state = true;
    viewers = true;
    // A pause that ends the hold keeps its own caption: hold/resume only describe a room that is meant to play.
    if (next.playing) {
      next.action = held ? "hold" : "resume";
      next.by = null;
    }
  }
  return { room: next, state, viewers };
}

export function stateMessage(r: SyncRoom): RoomStateMsg {
  // reduce() sets updatedAt to the time it evaluated the holds, so it is the right "now" for who is still holding.
  const waitingFor = r.held ? r.viewers.filter(holdersAt(r.viewers, r.updatedAt)).map((v) => v.name) : [];
  return {
    type: "state",
    playing: r.playing && !r.held,
    held: r.held,
    audio: r.audio,
    position: r.position,
    updatedAt: r.updatedAt,
    action: r.action,
    by: r.by,
    waitingFor,
  };
}

export function viewersMessage(r: SyncRoom, now: number): RoomViewer[] {
  return r.viewers.map((v) => ({
    ...person(v),
    status: viewerLabel(v, r.viewers, now),
  }));
}

/** "stalled" only while that stall holds the room; preparing, or a stall that stopped holding, reads "catching-up". */
function viewerLabel(v: SyncViewer, viewers: readonly SyncViewer[], now: number): RoomViewer["status"] {
  if (v.status === "lobby" || v.status === "ready") return v.status;
  return v.status === "stalled" && holdersAt(viewers, now)(v) ? "stalled" : "catching-up";
}
