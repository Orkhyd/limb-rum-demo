// The watch room page's words: captions, the join card's lines, time and the diagnostics sync line. Pure; tested in
// test/room-text.test.ts. Every string here reaches the DOM through textContent, never innerHTML.
import type { AudioTrack, RoomPerson, RoomStateMsg, RoomViewer, SubtitleTrack } from "../src/types.ts";
import { SONG_BUSY, SONG_MISS, SONG_UNAVAILABLE, songText } from "./song-text.ts";
import { meantToPlay } from "./sync.ts";
import { channelLabel, languageName, namesLanguage } from "./tracks.ts";

const pad = (n: number) => String(n).padStart(2, "0");

/** `HH:MM:SS`: frames mean nothing to a viewer. */
export function fmtClock(t: number): string {
  const s = Number.isFinite(t) && t > 0 ? Math.floor(t) : 0;
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/** At most `max` characters as a reader sees them (an emoji family is one), with an ellipsis when cut: a caption
 *  must keep its verb visible whatever the display name. */
export function shortName(name: string, max = 24): string {
  const chars = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)].map((s) => s.segment);
  return chars.length <= max ? name : `${chars.slice(0, max - 1).join("")}…`;
}

/** What someone else just did to the room; null for your own actions (they already happened on your screen) and for
 *  changes nobody made. A hold names who the room waits for, so a pause is never unexplained. */
export function caption(m: RoomStateMsg, selfId: string, audioLabel?: (index: number) => string | null): string | null {
  if (m.action === "hold") {
    return m.waitingFor.length ? `Waiting for ${m.waitingFor.map((n) => shortName(n)).join(", ")}` : "Waiting for a viewer";
  }
  if (!m.by || m.by.id === selfId) return null;
  const who = shortName(m.by.name);
  switch (m.action) {
    case "play":
      return `${who} resumed`;
    case "pause":
      return `${who} paused`;
    case "seek":
      return `${who} jumped to ${fmtClock(m.position)}`;
    case "audio": {
      const label = m.audio === null ? null : (audioLabel?.(m.audio) ?? null);
      return label ? `${who} switched the audio to ${label}` : `${who} switched the audio`;
    }
    default:
      return null;
  }
}

/** What a mark says: the marker sees their own as plain feedback (a mark changes nothing on screen), the others see who. */
export function markedCaption(m: { by: RoomPerson; position: number }, selfId: string): string {
  const at = fmtClock(m.position);
  return m.by.id === selfId ? `Marked ${at}` : `${shortName(m.by.name)} marked ${at}`;
}

/** The join card's line about the film: where the room is, or that it has not started. A held room is playing as
 *  far as the newcomer is concerned: it moves on as soon as the one it waits for catches up. */
export function joinStatus(m: RoomStateMsg | null, position: number): string {
  if (meantToPlay(m)) return `Playing · ${fmtClock(position)}`;
  if (!m || position < 1) return "Starts at 00:00";
  return `Paused · ${fmtClock(position)}`;
}

const others = (viewers: RoomViewer[], selfId: string) => viewers.filter((v) => v.id !== selfId);

/** Who else is waiting for their stream to reach the room's position. */
export function catchingUp(viewers: RoomViewer[], selfId: string): string | null {
  const names = others(viewers, selfId)
    .filter((v) => v.status === "catching-up")
    .map((v) => shortName(v.name));
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is catching up`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are catching up`;
  return `${names.length} people are catching up`;
}

/** "Léa", "Léa and Tom", "Léa, Tom and 3 others". */
function nameList(viewers: RoomViewer[]): string {
  const names = viewers.map((v) => shortName(v.name));
  if (names.length <= 3) return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** The Join card's "who is here": the people on the film first, else the ones waiting on their own Join card. */
export function hereLine(viewers: RoomViewer[], selfId: string): string {
  const rest = others(viewers, selfId);
  const inside = rest.filter((v) => v.status !== "lobby");
  if (inside.length) return `${nameList(inside)} ${inside.length === 1 ? "is" : "are"} already in`;
  if (rest.length) return `${nameList(rest)} ${rest.length === 1 ? "is" : "are"} about to join too`;
  return "Nobody else is here yet";
}

/** The Join button: there is somebody to join, or you are the first. */
export const joinLabel = (viewers: RoomViewer[], selfId: string) =>
  others(viewers, selfId).some((v) => v.status !== "lobby") ? "Join them" : "Join";

/** The status ring's meaning, for screen readers and the avatar's tooltip. */
export const statusLabel = (s: RoomViewer["status"]) =>
  s === "ready" ? "watching" : s === "stalled" ? "buffering" : s === "lobby" ? "on the join card" : "catching up";

/** The room's line in the Shift+D readout. `drift` = local − expected, in seconds; null before joining. */
export function syncLine(drift: number | null, rate: number): string {
  if (drift === null) return "sync    not joined yet";
  return `sync    drift ${drift < 0 ? "-" : "+"}${Math.abs(drift).toFixed(2)} s, rate ×${rate.toFixed(2)}`;
}

/** A track's own title, unless it only repeats the language. */
const ownTitle = (t: { title: string | null; lang: string | null }) => (t.title && !namesLanguage(t.title, t.lang) ? t.title : null);

/** The menu's audio choice: "English · AC3 5.1 · Commentary". */
export function audioChoice(a: AudioTrack): string {
  return [languageName(a.lang), `${a.codec.toUpperCase()} ${channelLabel(a.channels)}`, ownTitle(a)].filter(Boolean).join(" · ");
}

/** The menu's subtitle choice: "French · forced · Signs". */
export function subtitleChoice(s: SubtitleTrack): string {
  const from = s.kind === "sidecar" ? "separate file" : ownTitle(s);
  return [languageName(s.lang), s.forced ? "forced" : "", from].filter(Boolean).join(" · ");
}

export { SONG_BUSY, SONG_MISS, SONG_UNAVAILABLE } from "./song-text.ts";

/** What a song lookup says. A hit is news for everyone (who found it, for the others); a miss, unavailable or busy
 *  only ever reaches the one who pressed. The ♪ glyph marks a found song's text, nothing else. */
export function songCaption(m: { by: RoomPerson; result: string; song: { artist: string; title: string } | null }, selfId: string): string {
  if (m.result === "unavailable") return SONG_UNAVAILABLE;
  if (m.result === "busy") return SONG_BUSY;
  if (m.result !== "hit" || !m.song) return SONG_MISS;
  const text = songText(m.song);
  return m.by.id === selfId ? text : `${shortName(m.by.name)} found ${text}`;
}

/** The proxy answered for an overloaded box while the page asked for a stream: the player asks again on its own. */
export const SERVER_BUSY_RETRYING = "Server is busy, retrying…";
/** …and still did after the player's retries. */
export const SERVER_BUSY = "The server is busy";
