// Labels and <option> lists for the audio and subtitle menus. Pure; unit-tested in test/tracks.test.ts.
import type { AudioTrack, SubtitleTrack } from "../src/types.ts";
import { esc } from "./html.ts";

export const channelLabel = (n: number) => (n === 1 ? "mono" : n === 2 ? "stereo" : n === 6 ? "5.1" : n === 8 ? "7.1" : `${n}ch`);

const CODEC_NAMES: Record<string, string> = { hdmv_pgs_subtitle: "PGS", dvd_subtitle: "VobSub", subrip: "SRT" };

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });

/** "eng" → "English". What the file has when it is no language code, "Unnamed" when it has nothing. */
export function languageName(code: string | null) {
  if (!code || code === "und") return "Unnamed";
  try {
    return LANGUAGES.of(code) ?? code;
  } catch {
    return code;
  }
}

/** MKV's older language codes, which Intl can't name in their own language. */
const MODERN_CODES: Record<string, string> = { fre: "fr", ger: "de", dut: "nl", cze: "cs", gre: "el", rum: "ro", slo: "sk", chi: "zh" };

/** Many files title a track with its own language ("Français"): said once is enough. */
export function namesLanguage(title: string, code: string | null) {
  if (!code) return false;
  const t = title.toLowerCase();
  try {
    const modern = MODERN_CODES[code] ?? code;
    const own = new Intl.DisplayNames([modern], { type: "language" }).of(modern);
    return t === languageName(code).toLowerCase() || t === own?.toLowerCase();
  } catch {
    return false;
  }
}

/** "fr · SRT · forced · file · …fr.hi.srt", already HTML-escaped. */
export function subtitleLabel(s: SubtitleTrack) {
  const codec = CODEC_NAMES[s.codec] ?? s.codec.toUpperCase();
  // Sidecar names repeat the whole release name: keep the distinctive tail ("….fr.hi.srt").
  const sidecarTail = (n: string | null) => (n ? `…${n.split(".").slice(-3).join(".")}` : "");
  const where = s.kind === "sidecar" ? "file" : "";
  return [s.lang ?? "und", codec, s.forced ? "forced" : "", where, s.kind === "sidecar" ? sidecarTail(s.title) : s.title]
    .filter(Boolean)
    .map((x) => esc(String(x)))
    .join(" · ");
}

export function audioOptions(audio: AudioTrack[], selected: number | null) {
  if (!audio.length) return `<option value="">No audio</option>`;
  return audio
    .map(
      (a, i) =>
        `<option value="${a.index}" ${a.index === selected ? "selected" : ""}>${i + 1}. ${esc(a.lang ?? "und")} · ${esc(a.codec)} ${channelLabel(a.channels)}${a.title ? ` · ${esc(a.title)}` : ""}</option>`,
    )
    .join("");
}

/** Preview menu: image subtitles are listed but disabled (they can only be burned in). */
export const previewSubtitleOptions = (subs: SubtitleTrack[]) =>
  `<option value="">Off</option>${subs
    .map((s) => `<option value="${esc(s.key)}" ${s.text ? "" : "disabled"}>${subtitleLabel(s)}${s.text ? "" : " (burn-in only)"}</option>`)
    .join("")}`;

export const burnSubtitleOptions = (subs: SubtitleTrack[]) =>
  `<option value="">None</option>${subs.map((s) => `<option value="${esc(s.key)}">${subtitleLabel(s)}</option>`).join("")}`;
