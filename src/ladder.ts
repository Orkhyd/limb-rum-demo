import type { MovieInfo } from "./types.ts";

export type QualityId = "1080p" | "720p";
export type Quality = { id: QualityId; maxHeight: number; kbps: number };

/** Lower-quality versions a room can offer, highest first. */
export const LADDER: readonly Quality[] = [
  { id: "1080p", maxHeight: 1080, kbps: 4000 },
  { id: "720p", maxHeight: 720, kbps: 2000 },
];

/** What an encode needs of a version. */
export type Rung = Pick<Quality, "maxHeight" | "kbps">;

/** Only made ahead (src/light.ts): for connections the others are too heavy for. */
const SMALLEST: Rung = { maxHeight: 480, kbps: 900 };

/** The versions made ahead for a film: those a room can ask for, and the smallest. The iGPU is there, or none is made. */
export const preparedLadder = (info: Pick<MovieInfo, "bitrate" | "video">): Rung[] => [...streamQualities(info, true), SMALLEST];

/**
 * A version is worth offering only when it is clearly smaller than the original: at most 60 % of its bitrate.
 *
 * Also for an original some browsers cannot decode (HEVC 10-bit): 1080p is not added there as a sharper stand-in
 * for it. One ffmpeg writes every offered rung, so 1080p would ride along on every 720p skip: on the N100 a
 * 1920×800 HEVC 10-bit film (4.9 Mbit/s) started its first 720p segment in 1.0 s at ~10× alone, and in 1.6–2.0 s
 * at ~5.5× with 1080p beside it (2026-11-21). A 1080p for such films would need its own session per quality.
 */
const WORTH_IT = 0.6;

/** Qualities to offer for a film. None without the iGPU (the CPU would not keep up) or when the bitrate is unknown. */
export function qualityOptions(info: Pick<MovieInfo, "bitrate" | "video">, gpu: boolean): Quality[] {
  if (!gpu || info.bitrate <= 0) return [];
  return LADDER.filter(
    // A film no taller than the cap would only be re-encoded at the same size.
    (q) => q.kbps <= WORTH_IT * info.bitrate && (q.maxHeight < 1080 || info.video.height > 720),
  );
}

/**
 * The version for a browser that cannot play a film too light for `qualityOptions`, null when it has some. Not a choice
 * for the others: it saves them nothing. Unlike COMPAT, which always converts from 0:00, it starts where the room is.
 */
export function standIn(info: Pick<MovieInfo, "bitrate" | "video">, gpu: boolean): Quality | null {
  return gpu && qualityOptions(info, gpu).length === 0 ? (LADDER.find((q) => q.id === "720p") ?? null) : null;
}

/** What a room may ask a stream of: the offered qualities, else the stand-in. */
export function streamQualities(info: Pick<MovieInfo, "bitrate" | "video">, gpu: boolean): Quality[] {
  const instead = standIn(info, gpu);
  return instead ? [instead] : qualityOptions(info, gpu);
}

/**
 * Where a transcode session starts: the room position rounded down to the second. Rounding to 10 s made every skip
 * encode up to 10 s nobody would watch before the target frame; nearby viewers still share one session through
 * `reusableTranscode` and the starts in progress (`startTranscode`), not through equal ids.
 */
export const transcodeStart = (position: number): number => Math.max(0, Math.floor(position));
