// The watch room page's words: captions, the join card's lines, time and the diagnostics sync line. Pure; tested in
// test/room-text.test.ts. Every string here reaches the DOM through textContent, never innerHTML.
import type { AudioTrack, FoundSubtitle, RoomPerson, RoomStateMsg, RoomViewer, SubtitleTrack } from "../src/types.ts";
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

/** "Léa", "Léa and Tom", "Léa, Tom and Max". */
export const allNames = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * Who the held room waits for, from the live list of viewers: the state message only names who held it when the hold
 * began, and a hold passes from one viewer to another without a new one. `waitingFor` (names) speaks until the list
 * has arrived. To the one it waits for it says so, never "Waiting for Léa" to Léa, and speaks of their connection only
 * once it drags on (`late`): a few seconds are what any film takes. `mine`: this viewer is one of them.
 */
export function holdLine(viewers: RoomViewer[], waitingFor: string[], self: RoomPerson, late = false): { text: string; mine: boolean } {
  const inside = viewers.filter((v) => v.status !== "lobby");
  const stalled = inside.filter((v) => v.status === "stalled");
  // Nobody can watch yet: the room waits for everyone in it.
  const holders = stalled.length ? stalled : inside.filter((v) => v.status !== "ready");
  const known = holders.length > 0;
  const mine = known ? holders.some((v) => v.id === self.id) : waitingFor.includes(self.name);
  const others = (known ? holders.filter((v) => v.id !== self.id).map((v) => v.name) : waitingFor.filter((n) => n !== self.name)).map((n) =>
    shortName(n),
  );
  if (!mine) return { text: others.length ? `Waiting for ${allNames(others)}` : "Waiting for a viewer", mine };
  if (others.length) return { text: `Waiting for you${others.length > 1 ? ", " : " and "}${allNames(others)}`, mine };
  return { text: late && inside.length > 1 ? "Everyone is waiting for your connection" : "Loading the film…", mine };
}

/** What the caption line rests on while the room is paused by someone else: look back from Discord, the reason is there. */
export const pausedLine = (by: RoomPerson) => `Paused by ${shortName(by.name)}`;

/** What someone else just did to the room; null for your own actions (they already happened on your screen), for
 *  changes nobody made and for a hold (holdLine). */
export function caption(m: RoomStateMsg, selfId: string, audioLabel?: (index: number) => string | null): string | null {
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

/** What a mark says to the one who pressed (a mark changes nothing on screen, and nobody else is told). */
export const markedCaption = (position: number) => `Marked ${fmtClock(position)}`;

/** What the door says of the film under its title: "1986 · 1 h 30 min". */
export function filmFacts(year: number | null, duration: number): string {
  const mins = Math.round(duration / 60);
  const h = Math.floor(mins / 60);
  const length = [h ? `${h} h` : "", mins % 60 ? `${mins % 60} min` : ""].filter(Boolean).join(" ");
  return [year, length].filter(Boolean).join(" · ");
}

/** The join card's line about the film: where the room is, or that it has not started. A held room is playing as
 *  far as the newcomer is concerned: it moves on as soon as the one it waits for catches up. */
export function joinStatus(m: RoomStateMsg | null, position: number): string {
  if (meantToPlay(m)) return `Playing · ${fmtClock(position)}`;
  if (!m || position < 1) return "Not started yet";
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
export function nameList(people: readonly RoomPerson[]): string {
  const names = people.map((p) => shortName(p.name));
  if (names.length <= 3) return allNames(names);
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

/** People who were watching and are no longer in the room. */
export function leftLine(names: string[]): string | null {
  return names.length ? `${allNames(names.map((n) => shortName(n)))} left` : null;
}

/** People who just started watching, and those the room had said left. */
export function arrivedLine(joined: string[], back: string[]): string | null {
  const say = (names: string[], verb: string) => (names.length ? `${allNames(names.map((n) => shortName(n)))} ${verb}` : "");
  return [say(joined, "joined"), say(back, back.length === 1 ? "is back" : "are back")].filter(Boolean).join(", ") || null;
}

/** The Join button: there is somebody to join, or you are the first. */
export const joinLabel = (viewers: RoomViewer[], selfId: string) =>
  others(viewers, selfId).some((v) => v.status !== "lobby") ? "Join them" : "Join";

/** The status ring's meaning, for screen readers and the avatar's tooltip. */
export const statusLabel = (s: RoomViewer["status"]) =>
  s === "ready" ? "watching" : s === "stalled" ? "loading" : s === "lobby" ? "not in yet" : "catching up";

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

/** The menu's subtitle choices: "French", "French · forced · Signs"; two that would read the same are numbered. */
export function subtitleChoices(subs: readonly SubtitleTrack[]): string[] {
  const labels = subs.map((s) =>
    [languageName(s.lang), s.forced ? "forced" : "", s.kind === "sidecar" ? null : ownTitle(s)].filter(Boolean).join(" · "),
  );
  const seen = new Map<string, number>();
  return labels.map((label) => {
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return n === 1 ? label : `${label} ${n}`;
  });
}

/** What helps to choose between two results: "Made for this file · 12,345 downloads · for the deaf". */
export function foundFacts(f: FoundSubtitle): string {
  return [
    f.matches ? "Made for this file" : f.sameRelease ? "Same release" : "",
    f.machine ? "machine translation" : "",
    f.forced ? "foreign lines only" : "",
    f.deaf ? "for the deaf" : "",
    `${f.downloads.toLocaleString("en")} download${f.downloads === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the others read when someone adds subtitles. */
export const addedCaption = (by: RoomPerson, lang: string | null) => `${shortName(by.name)} added ${languageName(lang)} subtitles`;

/** How far this viewer moved the subtitles: "0.5 s later", "2 s earlier". `timed`: they were matched to the film's voices. */
export const timingText = (delay: number, timed = false) =>
  delay === 0 ? (timed ? "In time with the voices" : "As in the file") : `${Math.abs(delay)} s ${delay > 0 ? "later" : "earlier"}`;

/** The menu's quality choice, with what it asks of the connection: "Original · 12 Mb/s". */
export const qualityChoice = (label: string, mbps: number | null | undefined) => (mbps ? `${label} · ${mbps} Mb/s` : label);

/** A pin's words: who, when, and the line said there. */
export const pinLine = (position: number, said: string | null) => `${fmtClock(position)}${said ? ` · “${shortName(said, 60)}”` : ""}`;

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
