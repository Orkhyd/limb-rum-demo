import type { RoomPerson, RoomSummary } from "../src/types.ts";
import { CAMILLE, DEFAULT_ROOM_ID, DEFAULT_ROOM_POSITION, SACHA } from "./backend.ts";
import { newSyncRoom, positionAt, reduce, type SyncEvent, type SyncRoom, viewersMessage } from "./room-sync.ts";
import { STORAGE_KEY } from "./runtime.ts";

type Seat = { viewer: RoomPerson; joined: boolean; seen: number };
type Clock = { room: SyncRoom; seats: Record<string, Seat> };
const key = (id: string) => `${STORAGE_KEY}:clock:${id}`;

function initial(id: string, duration: number, now: number): Clock {
  let room = newSyncRoom(duration, now, 1);
  if (id === DEFAULT_ROOM_ID) {
    room.position = DEFAULT_ROOM_POSITION;
    for (const viewer of [CAMILLE, SACHA]) {
      room = reduce(room, { type: "join", viewer }, now).room;
      room = reduce(room, { type: "joined", id: viewer.id }, now).room;
      room = reduce(room, { type: "status", id: viewer.id, status: "ready" }, now).room;
    }
  }
  return { room, seats: {} };
}

export function clearClocks(id?: string) {
  if (id) localStorage.removeItem(key(id));
  else for (const k of Object.keys(localStorage)) if (k.startsWith(key(""))) localStorage.removeItem(k);
}

function read(id: string, duration: number, now: number): Clock {
  const raw = localStorage.getItem(key(id));
  const clock: Clock = raw ? JSON.parse(raw) : initial(id, duration, now);
  // pagehide isn't guaranteed on a phone. An abandoned tab must eventually release its seat and any hold.
  for (const [peer, seat] of Object.entries(clock.seats)) {
    if (now - seat.seen < 90_000) continue;
    clock.room = reduce(clock.room, { type: "leave", id: seat.viewer.id, joined: seat.joined }, now).room;
    delete clock.seats[peer];
  }
  if (!Object.keys(clock.seats).length) return initial(id, duration, now);
  return clock;
}

export function summary(s: RoomSummary): RoomSummary {
  const now = Date.now();
  const { room } = read(s.id, s.duration, now);
  const position = positionAt(room, now);
  return { ...s, position, playing: room.playing && position < room.duration, viewers: viewersMessage(room, now) };
}

export function advance(id: string, duration: number, peer: string, viewer: RoomPerson, event: SyncEvent) {
  const now = Date.now();
  const clock = read(id, duration, now);
  const { seats } = clock;
  if (!seats[peer] && event.type !== "leave") {
    seats[peer] = { viewer, joined: false, seen: now };
    clock.room = reduce(clock.room, { type: "join", viewer }, now).room;
  }
  if (event.type === "leave") delete seats[peer];
  else {
    seats[peer].seen = now;
    if (event.type === "joined") seats[peer].joined = true;
  }
  // Existing viewers supply the clock at the door, even when their last action predates the new tab.
  let change = reduce(clock.room, event.type === "join" ? { type: "tick" } : event, now);
  if (event.type === "join") change.viewers = true;
  // Only the seeded screening is already under way. Fresh rooms keep the real Start the film step.
  if (id === DEFAULT_ROOM_ID && event.type === "joined" && change.room.action === null) {
    change = { ...reduce(change.room, { type: "play", id: viewer.id }, now), viewers: true };
  }
  clock.room = change.room;
  if (Object.keys(seats).length) localStorage.setItem(key(id), JSON.stringify(clock));
  else clearClocks(id);
  return change;
}
