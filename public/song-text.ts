// The song lookup's words, of the watch room. Pure; every string reaches the DOM through
// textContent, never innerHTML.

export const SONG_LISTENING = "Listening…";
export const SONG_MISS = "No match for this moment";
export const SONG_UNAVAILABLE = "Song lookup is unavailable right now";
export const SONG_BUSY = "Song lookup is busy, try again in a moment";

/** Shazam's own track pages only: the link is the one thing from a lookup that is not plain text. */
const SHAZAM_PREFIX = "https://www.shazam.com/";
const URL_MAX = 500;

/** A found song's text. The ♪ glyph marks it, and nothing else. */
export const songText = (s: { artist: string; title: string }) => `♪ ${s.artist} — ${s.title}`;

/** The song's Shazam page, or null when its link is anything else (the server already filters; this is the second lock). */
export const listenUrl = (s: { url: string | null }) => (s.url?.startsWith(SHAZAM_PREFIX) ? s.url : null);

/** Album artwork over HTTPS only, with no embedded credentials (second lock on the client). */
export function coverArtUrl(s: { coverArt: string | null }): string | null {
  const raw = s.coverArt;
  if (!raw?.startsWith("https://") || raw.length > URL_MAX) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? raw : null;
  } catch {
    return null;
  }
}

/** Secondary metadata after the artist: "A Night at the Opera · 1975", either alone, or empty. */
export function songAlbumYear(s: { album: string | null; year: number | null }): string {
  return [s.album?.trim() || null, s.year !== null ? String(s.year) : null].filter(Boolean).join(" · ");
}

/** One-line plain summary for tooltips and accessible names. */
export function songSummary(s: { title: string; artist: string; album: string | null; year: number | null }): string {
  const extra = songAlbumYear(s);
  return extra ? `${s.title} — ${s.artist} · ${extra}` : `${s.title} — ${s.artist}`;
}
