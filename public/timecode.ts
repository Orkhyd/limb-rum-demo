// Pure timecode and frame maths used by the watch room. No DOM, no module state: unit-tested in test/timecode.test.ts.

const pad = (n: number) => String(n).padStart(2, "0");

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** HH:MM:SS:FF where HH:MM:SS is real time and FF the frame inside that second. */
export function fmtTimecode(t: number | null, fps: number) {
  if (t == null || !Number.isFinite(t)) return "--:--:--:--";
  const time = Math.max(0, t);
  const s = Math.floor(time + 1e-6);
  const ff = clamp(Math.floor((time - s) * fps + 1e-3), 0, Math.ceil(fps) - 1);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
}

/** H:MM:SS or M:SS, rounded to the second (ruler labels, progress). */
export function fmtShortTime(t: number) {
  const s = Math.round(t);
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function fmtDuration(sec: number) {
  if (sec < 60) return `${sec.toFixed(2)}s`;
  const m = Math.floor(sec / 60);
  return `${m}:${(sec - m * 60).toFixed(2).padStart(5, "0")}`;
}

/** Accepts HH:MM:SS:FF, HH:MM:SS(.mmm), MM:SS(.mmm) or plain seconds. */
export function parseTimecode(str: string, fps: number): number | null {
  const s = str.trim().replace(",", ".");
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(":");
  if (parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  const n = parts.map(Number);
  if (n.length === 4) {
    // FF counts frames from the start of the displayed second (see fmtTimecode). At fractional frame rates a second
    // does not start on a frame boundary, so the first frame labelled :00 is the first one at or after it.
    const firstFrame = Math.ceil((n[0] * 3600 + n[1] * 60 + n[2]) * fps - 1e-3);
    return (firstFrame + n[3]) / fps;
  }
  if (n.length === 3) return n[0] * 3600 + n[1] * 60 + n[2];
  if (n.length === 2) return n[0] * 60 + n[1];
  return null;
}

/** Index of the last frame of a movie of `duration` seconds. */
export const lastFrameOf = (duration: number, fps: number) => Math.max(0, Math.floor(duration * fps) - 1);

/** Frame containing time `t` (the epsilon absorbs float error right on a frame boundary). */
export const frameAt = (t: number, fps: number, lastFrame: number) => clamp(Math.floor(t * fps + 1e-3), 0, lastFrame);
