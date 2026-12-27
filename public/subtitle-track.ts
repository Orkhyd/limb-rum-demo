// A WebVTT preview <track> on a video: fetch the extracted file (polling while the server extracts it), show it.
// The file is in movie time; a stream that starts mid-film (a lower quality) plays on its own clock, so the cues are
// shifted by the player's offset (player time − movie time) and shifted again whenever that offset changes.
import { sleep } from "./ui.ts";

const TIMING = /^(\S+)[ \t]+-->[ \t]+(\S+)(.*)$/;
const STAMP = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/;

/** A mark is pressed after the line it is about: that line still counts this long after it went. */
const LINE_GRACE_MS = 3000;

/** A WebVTT timestamp (`mm:ss.ttt` or `hh:mm:ss.ttt`) in milliseconds, or null when it is not one. */
function parseStamp(s: string): number | null {
  const m = STAMP.exec(s);
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
}

function formatStamp(ms: number): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/**
 * Every cue of WebVTT `text` moved by `by` seconds. A cue that would end at or before 0 is dropped (with its id); one
 * that would start before 0 starts at 0. The header, NOTE, STYLE and REGION blocks, cue ids and cue settings are kept.
 */
export function shiftVtt(text: string, by: number): string {
  const byMs = Math.round(by * 1000);
  if (byMs === 0) return text;
  const blocks = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n+$/, "")
    .split(/\n{2,}/);
  const out: string[] = [];
  for (const block of blocks) {
    if (block.trim() === "") continue;
    const lines = block.split("\n");
    // A cue's timing is its first line, or its second after a cue id. Header, NOTE, STYLE and REGION have none.
    const at = /^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0] ?? "") ? -1 : lines.slice(0, 2).findIndex((l) => l.includes("-->"));
    const m = at >= 0 ? TIMING.exec(lines[at] ?? "") : null;
    const start = m ? parseStamp(m[1] ?? "") : null;
    const end = m ? parseStamp(m[2] ?? "") : null;
    if (!m || start === null || end === null) {
      out.push(block);
      continue;
    }
    if (end + byMs <= 0) continue;
    lines[at] = `${formatStamp(Math.max(0, start + byMs))} --> ${formatStamp(end + byMs)}${m[3] ?? ""}`;
    out.push(lines.join("\n"));
  }
  return `${out.join("\n\n")}\n`;
}

/** What is said at `at` seconds in WebVTT `text`: the line on screen, or the one that has just gone. null for silence. */
export function lineAt(text: string, at: number): string | null {
  const ms = at * 1000;
  let best: { end: number; words: string } | null = null;
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const i = lines.slice(0, 2).findIndex((l) => l.includes("-->"));
    const m = i >= 0 ? TIMING.exec(lines[i] ?? "") : null;
    const start = m ? parseStamp(m[1] ?? "") : null;
    const end = m ? parseStamp(m[2] ?? "") : null;
    if (start === null || end === null || start > ms || end + LINE_GRACE_MS < ms || (best && end < best.end)) continue;
    // Two people speaking ("- Hi.\n- Hello.") keep a line each; any other break was only for the picture's width.
    const words = lines
      .slice(i + 1)
      .map((l) =>
        l
          .replace(/<[^>]*>/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .reduce((all, l) => (all ? `${all}${/^[-–—]/.test(l) ? "\n" : " "}${l}` : l), "");
    if (words) best = { end, words };
  }
  return best?.words ?? null;
}

/** A browser writes cues at 5 % of the picture's height, each on a line a little taller. */
const CUE_LINE_SHARE = 0.054;

/** The WebVTT `line` that keeps a cue of `rows` lines clear of what covers the foot of the picture (both in pixels).
 *  `size`: how much larger than the browser's own the text is. */
export function lineAbove(covered: number, height: number, rows: number, size = 1): number {
  const under = height > 0 ? Math.ceil(covered / (height * CUE_LINE_SHARE * size)) : 0;
  return -(under + rows);
}

export function createSubtitleTrack(
  video: HTMLVideoElement,
  notify: (msg: string, error: boolean) => void,
  shift: () => number = () => 0,
  retryMs = 1500,
) {
  let token = 0;
  let blobUrl: string | null = null;
  /** The file as the server sent it (movie time), while a track is on; and the shift its <track> carries. */
  let raw: string | null = null;
  let applied = 0;
  /** The server matched this file to the film's voices. */
  let timed = false;

  function removeTrack() {
    for (const t of video.querySelectorAll("track")) {
      // Disabled before it goes: Chromium otherwise keeps the last cue box painted on the video, frozen.
      t.track.mode = "disabled";
      t.remove();
    }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  }

  /** A fresh <track> from the raw file at the current shift (a track's cues cannot be retimed in place everywhere). */
  function attach(text: string) {
    removeTrack();
    applied = shift();
    blobUrl = URL.createObjectURL(new Blob([shiftVtt(text, applied)], { type: "text/vtt" }));
    const tr = document.createElement("track");
    tr.kind = "subtitles";
    tr.src = blobUrl;
    tr.default = true;
    video.append(tr);
    tr.track.mode = "showing";
  }

  /** Remove the current track; also cancels a fetch still in progress. */
  function clear() {
    token++;
    raw = null;
    timed = false;
    removeTrack();
  }

  /** The player's offset moved (a stream starting elsewhere, a remux's offset arriving): rebuild the cues on it. */
  function retime() {
    if (raw === null || Math.abs(shift() - applied) <= 0.001) return;
    attach(raw);
  }

  /**
   * A newer call (or `clear`) cancels an older one still waiting on the server. Without a connection it keeps asking:
   * the subtitles come back with it. Resolves false when the server has none to give, so the menu can say Off.
   */
  async function show(url: string | null): Promise<boolean> {
    clear();
    if (!url) return true;
    const mine = token;
    let announced = false;
    for (;;) {
      const got = await fetch(url).then(
        async (res) => ({ res, text: res.ok && res.status !== 202 ? await res.text() : "" }),
        () => null,
      );
      if (mine !== token) return true;
      if (!got || got.res.status === 202) {
        if (!announced) notify(got ? "Loading subtitles…" : "The subtitles will load once you are connected again", false);
        announced = true;
        await sleep(retryMs);
        if (mine !== token) return true;
        continue;
      }
      if (!got.res.ok) {
        const body = await got.res.json().catch(() => ({}));
        if (mine !== token) return true;
        notify(`Subtitles: ${(body as { error?: string }).error ?? got.res.status}`, true);
        return false;
      }
      raw = got.text;
      timed = got.res.headers.has("x-subtitles-timed");
      attach(got.text);
      return true;
    }
  }

  /** The line said at movie time `t`, while a track is on. */
  const said = (t: number) => (raw === null ? null : lineAt(raw, t));

  return { show, clear, retime, said, timed: () => timed };
}
