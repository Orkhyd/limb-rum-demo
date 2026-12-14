// Watch-room sync maths: pure, no DOM, no clock reads. The server owns {playing, position, updatedAt};
// each browser only decides how to follow it.
import type { RoomStateMsg } from "../src/types.ts";

export type PingSample = { sent: number; received: number; serverNow: number }; // local ms, server ms

/** What the people asked for: a held room is meant to play (it waits for someone), so its button reads Pause and
 *  Space pauses it. `playing` stays the effective value the video follows. */
export const meantToPlay = (s: RoomStateMsg | null): boolean => !!s && (s.playing || s.held);

/** Median of `serverNow − (sent + received) / 2`: the median drops the odd slow round trip, and the offset
 *  keeps sync right when the viewer's own clock is minutes off. Add it to local time to get server time. */
export function clockOffset(samples: PingSample[]): number {
  if (samples.length === 0) return 0;
  const offsets = samples.map((s) => s.serverNow - (s.sent + s.received) / 2).sort((a, b) => a - b);
  const mid = offsets.length >> 1;
  return offsets.length % 2 ? (offsets[mid] ?? 0) : ((offsets[mid - 1] ?? 0) + (offsets[mid] ?? 0)) / 2;
}

/** Where the room is at `serverNow` (the client's estimate: local now + clockOffset), in movie seconds. */
export function expectedPosition(s: RoomStateMsg, serverNow: number, duration: number): number {
  const elapsed = s.playing ? Math.max(0, serverNow - s.updatedAt) / 1000 : 0;
  return Math.min(Math.max(s.position + elapsed, 0), duration);
}

/** The catch-up speeds: ±1 %. The room page plays them with `preservesPitch = false` (see room.ts), so the browser
 *  resamples instead of time-stretching: Chromium's WSOLA (and Firefox's SoundTouch tempo mode) warbles sustained
 *  music at any rate but 1, which is what people heard at the old ±5 %. Resampled, 1 % shifts the pitch by 17 cents,
 *  below what anyone notices on a film's soundtrack, with no modulation at all. 1 % closes 0.2 s in 20 s. */
export const CATCH_UP_RATES = { slower: 0.99, faster: 1.01 } as const;
/** Drift (s) that starts a catch-up while playing: a play() takes 150 to 250 ms to start the picture, and a quarter
 *  second apart is not noticeable in a watch party, so a resume or a seek no longer bends the speed every time. */
export const DRIFT_ENTER_S = 0.25;
/** Drift (s) at which a catch-up stops: well below DRIFT_ENTER_S, so the speed never toggles around one threshold
 *  (each toggle was audible), and once back at 1 the viewer stays there until it really drifts again. */
export const DRIFT_EXIT_S = 0.05;
/** Drift (s) past which a playing viewer seeks instead: what 1 % would take well over a minute to close. */
export const DRIFT_SEEK_S = 1;

export type DriftAction = { kind: "none" } | { kind: "rate"; rate: 0.99 | 1.01 } | { kind: "seek" };

/** How long after a mute or unmute the page leaves drift alone: on Android Chrome (Bluetooth audio first) the toggle
 *  makes the audio clock jump, and the video clock with it, for a moment; correcting that blip turned it into a seek
 *  or a speed wobble everyone could see. */
export const MUTE_GRACE_MS = 1500;

/** `drift` = local − expected, in seconds. Drift past DRIFT_ENTER_S is absorbed by a gentle rate change, kept up
 *  (`rate`: the video's current playbackRate) until the drift is under DRIFT_EXIT_S or has crossed zero; paused
 *  video has no rate to bend, so it is corrected with a seek as soon as it is visible. `sinceMuteMs`: time since this
 *  viewer last muted or unmuted (see MUTE_GRACE_MS). */
export function driftAction(drift: number, playing: boolean, sinceMuteMs = Number.POSITIVE_INFINITY, rate = 1): DriftAction {
  if (sinceMuteMs < MUTE_GRACE_MS) return { kind: "none" };
  const d = Math.abs(drift);
  if (!playing) return d > 0.05 ? { kind: "seek" } : { kind: "none" };
  if (d >= DRIFT_SEEK_S) return { kind: "seek" };
  const want = drift > 0 ? CATCH_UP_RATES.slower : CATCH_UP_RATES.faster;
  // Already correcting this way: carry on down to the exit threshold. Correcting the other way (it overshot): stop.
  if (d >= DRIFT_ENTER_S || (rate === want && d > DRIFT_EXIT_S)) return { kind: "rate", rate: want };
  return { kind: "none" };
}

/** How long a viewer may wait on its buffer before it holds the room. */
export const STALL_MS = 3000;
/** What a stalled viewer needs buffered past its position before it lets the room go on: 1.5 HLS segments (4 s
 *  each). `canplay` fires with a fraction of a second in hand; resuming on it ran dry again at once, so the room
 *  played, held and replayed the same frames in a loop. */
export const RESUME_AHEAD_S = 6;
/** How far past the room's position a stream must have written before the viewer follows it there (else preparing):
 *  more than RESUME_AHEAD_S, so a viewer that reaches the room can also buffer enough to stay with it. */
export const READY_AHEAD_S = 8;

/** Buffered `ahead` seconds past movie time `pos`: enough to play on, or all that is left of the film. An unknown
 *  duration (0) asks for the full margin. */
export function recovered(ahead: number, pos: number, duration: number): boolean {
  const need = duration > 0 ? Math.min(RESUME_AHEAD_S, Math.max(0, duration - pos - 0.5)) : RESUME_AHEAD_S;
  return ahead >= need;
}

/** `available` is the end of what this viewer can play (Infinity for DIRECT or a finished remux). Preparing
 *  never holds the room; stalled does. Preparing is checked first: a viewer waiting on a remux that has not
 *  reached the position is not "stalled". */
export function viewerStatus(p: {
  available: number;
  expected: number;
  waitingSince: number | null;
  now: number;
}): "ready" | "preparing" | "stalled" {
  if (p.available < p.expected + READY_AHEAD_S) return "preparing";
  if (p.waitingSince !== null && p.now - p.waitingSince >= STALL_MS) return "stalled";
  return "ready";
}

/** Wait before reconnect attempt `attempt` (0-based): 1, 2, 4, then 8 s. Short at first, so a blip heals quickly;
 *  capped, so a page whose server is restarting keeps checking without hammering it. */
export function reconnectDelay(attempt: number): number {
  return 1000 * 2 ** Math.min(Math.max(attempt, 0), 3);
}

/** Where a correcting seek aims while the room plays: as far past the room's position as the last seek took to land
 *  (capped at 10 s). A stream whose seeks take longer than the 1 s seek threshold would otherwise always land behind
 *  and seek again, forever. A paused room does not move, so there the target is exact. */
export function seekTarget(expected: number, lastSeekS: number, playing: boolean, duration: number): number {
  if (!playing) return expected;
  return Math.min(expected + Math.min(Math.max(lastSeekS, 0), 10), duration);
}

/** Correcting seeks in a row that still leave the viewer over 1 s off: past this, the viewer reports `stalled`, so
 *  the room holds for them (and says so) instead of them chasing it unseen. */
export const CHASE_LIMIT = 3;

/** `ahead`: the server's reuse window for a running lower-quality stream (SessionInfo.ahead). */
type Stream = { start: number; remuxed: number; done: boolean; ahead?: number };

/** How far a viewer's stream plays on from movie time `t` (Infinity: to the end of the film). A lower-quality stream
 *  starts mid-film: before its start it shows nothing, so a viewer there is preparing, not ready. */
export function streamReach(s: Stream, t: number): number {
  if (t < s.start) return 0;
  return s.done ? Number.POSITIVE_INFINITY : s.remuxed;
}

/** A running lower-quality stream is worth waiting for while the room is at most this far past what it has written,
 *  when the server does not say (`ahead`, from the stream's measured speed: `reuseWindow` in src/playback.ts, the
 *  server's reuse rule): further on, a stream started at the room's position is there sooner. */
export const STREAM_AHEAD_S = 30;

/** The room is somewhere this viewer's lower-quality stream will not reach soon: before its start, or far past it. */
export function outsideStream(s: Stream, t: number): boolean {
  return t < s.start || (!s.done && t > s.remuxed + (s.ahead ?? STREAM_AHEAD_S));
}

/** How long the room stays outside a viewer's stream before the page asks for one at the room's position: a jump
 *  back and forth, or a seek the viewer is about to follow up, does not start an encode on the iGPU. Short: ±10 s
 *  presses are already gathered into one seek (JUMP_DEBOUNCE_MS in room.ts) and a seek-bar drag sends one on release,
 *  so 2 s only added to every skip's wait. */
export const OUTSIDE_MS = 800;
