// The playback diagnostics readout (Shift+D): what the player is doing, to tell a stutter's cause apart (buffer
// running dry, frames dropped by the decoder, a speed that is not 1×, player warnings). Pure; tested in
// test/diagnostics.test.ts. app.ts takes the snapshot and shows the lines.
import type { PlayerMode } from "./player.ts";
import { fmtShortTime } from "./timecode.ts";

export type DiagEvent = { at: number; text: string };

export type DiagSnapshot = {
  mode: PlayerMode;
  sessionId: string | null;
  /** A lower-quality stream (watch room): which one, and the movie time it starts at. */
  transcode?: { quality: string; start: number } | null;
  /** Remux timeline offset, in seconds. */
  offset: number;
  currentTime: number;
  playbackRate: number;
  paused: boolean;
  seeking: boolean;
  readyState: number;
  /** The video element's buffered ranges, in player time. */
  buffered: [number, number][];
  /** Seconds of the film playable so far; null when the whole film is (DIRECT, or a finished remux). */
  ready: number | null;
  duration: number;
  /** From getVideoPlaybackQuality(); null when the browser does not report it. */
  quality: { total: number; dropped: number } | null;
  /** Frames dropped since the previous refresh (one second); null when not reported. */
  recentDropped: number | null;
  /** Newest first. */
  events: DiagEvent[];
  now: number;
};

/**
 * A range starting this little after the playhead counts as under it, as browsers play it. A stream opens at 0 and its
 * first frame is often dated a frame or two later (0.021 s for a lower quality, 0.083 s for a copied film).
 */
const START_GAP_S = 0.1;

/** Seconds of media buffered ahead of `t` without a gap (0 when `t` is in no range). */
export function bufferAhead(ranges: [number, number][], t: number) {
  const r = ranges.find(([a, b]) => t >= a - START_GAP_S && t <= b);
  return r ? r[1] - t : 0;
}

/** Keep the newest `max` events, newest first. */
export const pushEvent = (list: DiagEvent[], e: DiagEvent, max = 6) => [e, ...list].slice(0, max);

const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};

export function diagnosticsLines(s: DiagSnapshot) {
  const state = s.seeking ? "seeking" : s.paused ? "paused" : "playing";
  const ready =
    s.ready === null
      ? "whole film"
      : `${fmtShortTime(s.ready)} / ${fmtShortTime(s.duration)} (${Math.round((s.ready / (s.duration || 1)) * 100)}%)`;
  const frames = s.quality
    ? `${s.quality.total} shown, ${s.quality.dropped} dropped${s.recentDropped === null ? "" : ` (${s.recentDropped} in the last second)`}`
    : "not reported by this browser";
  const lines = [
    `mode    ${s.mode.toUpperCase()}${s.transcode ? ` ${s.transcode.quality} from ${fmtShortTime(s.transcode.start)}` : ""}${s.sessionId ? `  ${s.sessionId}` : ""}`,
    `play    ${state} ×${s.playbackRate.toFixed(2)}  (readyState ${s.readyState})`,
    `buffer  ${bufferAhead(s.buffered, s.currentTime).toFixed(1)} s ahead`,
    `ready   ${ready}`,
    `frames  ${frames}`,
    `offset  ${Math.round(s.offset * 1000)} ms`,
  ];
  if (!s.events.length) lines.push("events  none yet");
  s.events.forEach((e, i) => {
    lines.push(`${i === 0 ? "events" : "      "}  ${ago(s.now - e.at)}  ${e.text}`);
  });
  return lines;
}
