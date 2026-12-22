import type { QualityId } from "./ladder.ts";

// Shared between the server and the browser bundle.

export type { QualityId };

export type AudioTrack = {
  index: number; // absolute stream index in the file
  codec: string;
  lang: string | null;
  channels: number;
  title: string | null;
  /** The file's default track, or the one the language defaults chose (the film's original language). */
  default: boolean;
  webPlayable: boolean;
  /** Flagged as the original-language track in the file (disposition `original`). Absent when not. */
  original?: boolean;
  /** Flagged as commentary or for the visually impaired (dispositions `comment`, `visual_impaired`). Absent when not. */
  commentary?: boolean;
};

export type SubtitleTrack = {
  key: string; // "e<streamIndex>" for embedded, "s<n>" for sidecar files
  kind: "embedded" | "sidecar";
  codec: string;
  lang: string | null;
  title: string | null;
  forced: boolean;
  /** Text subtitles can be shown in the watch room player; image subtitles (PGS/VobSub) are skipped. */
  text: boolean;
  width?: number;
  height?: number;
};

export type MovieInfo = {
  id: string;
  title: string;
  year: number | null;
  rel: string;
  size: number;
  duration: number;
  /** kbit/s of the whole file (ffprobe, else size / duration); 0 when unknown. */
  bitrate: number;
  container: string;
  video: {
    index: number;
    codec: string;
    profile: string | null;
    pixFmt: string | null;
    width: number;
    height: number;
    fps: number;
    bitDepth: number;
    hdr: boolean;
    colorTransfer: string | null;
    tag: string | null;
    /** Can the browser decode this codec at all (subject to hardware support for HEVC). */
    copyable: boolean;
  };
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
  /** Direct play is possible with the default audio track. */
  direct: boolean;
  /** The film's original language (ISO 639-1, from TMDB), null when unknown. */
  originalLang: string | null;
  /** Subtitle key shown by default (English text subtitles for a film neither in English nor French), else null. */
  defaultSubtitle: string | null;
};

export type SessionInfo = {
  id: string;
  url: string;
  /** `transcode`: the lower versions of a watch room (every quality and audio track, behind a master playlist). */
  mode: "remux" | "compat" | "transcode";
  /** Movie time the stream starts at: 0, except for a transcode started mid-film. */
  start: number;
  remuxed: number; // movie time written so far (seconds)
  /**
   * Player time minus (movie time − start). Remuxing B-frame video into fMP4 shifts the timeline (typically by 2
   * frames); the client subtracts this so positions stay aligned with the source. null until the first segment is measured.
   */
  offset: number | null;
  done: boolean;
  error: string | null;
  /** A transcode only: the audio tracks (stream indexes) it carries, in rendition order; the first is the default. */
  audioTracks?: number[];
  /**
   * A running transcode only: how far past `remuxed` a viewer still waits for it rather than asking for a new one,
   * from its measured encoding speed (`reuseWindow` in src/playback.ts, the server's own reuse rule).
   */
  ahead?: number;
};

// ---- Watch room protocol (shared by the server and the room page) ----

export type RoomPerson = { id: string; name: string; avatarUrl: string | null };
export type RoomViewer = RoomPerson & { status: "ready" | "catching-up" | "stalled" | "lobby" }; // lobby: on the Join card, not watching yet
/** Someone pressed Mark this: who, and the movie time on their screen. */
export type RoomMark = { by: RoomPerson; position: number };
export type RoomAction = "play" | "pause" | "seek" | "hold" | "resume" | "audio";
export type RoomStateMsg = {
  type: "state";
  playing: boolean; // effective: false while the room is held
  held: boolean; // someone stalled: the room is meant to play (play/pause toggles on playing || held) but waits
  position: number; // seconds of movie time at updatedAt
  updatedAt: number; // server ms
  audio: number | null; // the room's audio track (absolute stream index): followers play it, a personal pick overrides it
  action: RoomAction | null;
  by: RoomPerson | null;
  waitingFor: string[];
};
export type RoomServerMsg =
  | RoomStateMsg
  | { type: "viewers"; viewers: RoomViewer[] }
  | { type: "pong"; t: number; serverNow: number }
  | { type: "marked"; by: RoomPerson; position: number } // someone pressed Mark this: shown as a caption, nothing moves
  | { type: "marks"; marks: RoomMark[] } // on connect: what was marked in this room before
  // A song lookup came back (`position`: the press, clamped): a hit goes to the whole room, any other result to the presser only
  | { type: "song"; by: RoomPerson; position: number; result: "hit" | "miss" | "unavailable" | "busy"; song: Song | null }
  | { type: "ended" };
export type RoomClientMsg =
  | { type: "joined" } // the viewer pressed Join: the visit starts here, not when the socket opens
  | { type: "play" }
  | { type: "pause"; position: number }
  | { type: "seek"; position: number }
  | { type: "audio"; index: number }
  | { type: "mark"; position: number } // the sender's own movie time: a mark records what is on their screen
  | { type: "song"; position: number } // "What's this song?": the sender's own movie time, like a mark
  | { type: "status"; status: "ready" | "preparing" | "stalled" }
  | { type: "ping"; t: number };
export type RoomInfo = {
  id: string;
  title: string;
  year: number | null;
  duration: number;
  video: MovieInfo["video"];
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
  direct: boolean;
  /** Lower-quality versions this room can offer, highest first; empty without the iGPU or for a low-bitrate film. */
  qualities: { id: QualityId; label: string }[];
  you: RoomPerson;
  /** Song lookup is on: the room page offers the button. */
  songs: boolean;
  /** The film's original language (ISO 639-1), null when unknown. */
  originalLang?: string | null;
  /** Subtitle key the room page turns on by default, null for none. */
  defaultSubtitle?: string | null;
};
export type RoomSummary = { id: string; movieId: string; title: string; viewers: number; inviteUrl: string; started: number };
export type Song = {
  id: number;
  start: number;
  end: number;
  artist: string;
  title: string;
  album: string | null;
  year: number | null;
  coverArt: string | null;
  url: string | null;
};
