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
  key: string; // "e<streamIndex>" for embedded, "s<n>" for sidecar files, "d<fileId>" for downloaded ones
  kind: "embedded" | "sidecar" | "download";
  codec: string;
  lang: string | null;
  title: string | null;
  forced: boolean;
  /** Text subtitles can be shown in the watch room player; image subtitles (PGS/VobSub) are skipped. */
  text: boolean;
  width?: number;
  height?: number;
};

/** A subtitle file OpenSubtitles has for the room's film. */
export type FoundSubtitle = {
  fileId: number;
  lang: string; // "fr", "pt-br"
  /** The release it was made for. */
  release: string;
  downloads: number;
  /** Uploaded for this very video file: in time with it. */
  matches: boolean;
  /** Made for the same release: very likely in time. */
  sameRelease: boolean;
  deaf: boolean;
  /** Only the foreign lines of the film. */
  forced: boolean;
  /** Translated by a machine. */
  machine: boolean;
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
  /** Movie time the stream starts at: 0, except for a transcode or a remux started mid-film. */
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
   * While it is written (never COMPAT): how far past `remuxed` a viewer still waits for it rather than asking for a new one,
   * from its measured speed (`reuseWindow` in src/playback.ts, the server's own reuse rule).
   */
  ahead?: number;
};

// ---- Watch room protocol (shared by the server and the room page) ----

/** `colour`: 1 to 6 (tokens.css `--who-*`), given by the room on arrival, so a person looks the same on every screen. */
export type RoomPerson = { id: string; name: string; avatarUrl: string | null; colour?: number };
export type RoomViewer = RoomPerson & { status: "ready" | "catching-up" | "stalled" | "lobby" }; // lobby: on the Join card, not watching yet
/** A press on Mark this: the movie time on the presser's screen. The room tells its owner only, on every screen of theirs. */
export type RoomMark = { position: number };
export type RoomAction = "play" | "pause" | "seek" | "hold" | "resume" | "audio" | "end";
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
  | { type: "marked"; position: number } // your mark is saved: shown as a caption, nothing moves
  | { type: "marks"; marks: RoomMark[] } // on connect: what you marked in this room before
  | { type: "unmarked"; position: number } // you took your last mark back (MARK_UNDO_MS)
  // A song lookup came back (`position`: the press, clamped): a hit goes to the whole room, any other result to the presser only
  | { type: "song"; by: RoomPerson; position: number; result: "hit" | "miss" | "unavailable" | "busy"; song: Song | null }
  | { type: "subtitle"; track: SubtitleTrack; by: RoomPerson } // someone downloaded subtitles: everyone has them in the menu
  | { type: "subtitleRemoved"; key: string } // someone took downloaded subtitles out of the film's list
  | { type: "subtitleTimed"; key: string } // this track was matched to the film's voices: its lines have moved, read it again
  | { type: "ended" };
export type RoomClientMsg =
  | { type: "joined" } // the viewer pressed Join: the visit starts here, not when the socket opens
  | { type: "play" }
  | { type: "pause"; position: number }
  | { type: "seek"; position: number }
  | { type: "audio"; index: number }
  | { type: "mark"; position: number } // the sender's own movie time: a mark records what is on their screen
  | { type: "unmark" } // takes the sender's last mark back, a few seconds after it at most
  | { type: "song"; position: number } // "What's this song?": the sender's own movie time, like a mark
  | { type: "status"; status: "ready" | "preparing" | "stalled" }
  | { type: "ping"; t: number };
export type RoomInfo = {
  id: string;
  /** The film's id: how the Android app knows a file it has downloaded. */
  film: string;
  title: string;
  year: number | null;
  duration: number;
  video: MovieInfo["video"];
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
  direct: boolean;
  /** The original's bitrate in Mbit/s, null when unknown: what "Original" costs next to the lower versions. */
  mbps?: number | null;
  /** Lower-quality versions this room can offer, highest first; empty without the iGPU or for a low-bitrate film. */
  qualities: { id: QualityId; label: string; mbps?: number }[];
  /** For a browser that cannot play the original of a film without `qualities` (`standIn` in src/ladder.ts). */
  standIn?: RoomInfo["qualities"][number] | null;
  you: RoomPerson;
  /** Song lookup is on: the room page offers the button. */
  songs: boolean;
  /** Subtitles can be searched on OpenSubtitles: the room page offers it. */
  findSubtitles?: boolean;
  /** The film's original language (ISO 639-1), null when unknown. */
  originalLang?: string | null;
  /** Subtitle key the room page turns on by default, null for none. */
  defaultSubtitle?: string | null;
};
/** An open room on the host page. */
export type RoomSummary = {
  id: string;
  movieId: string;
  title: string;
  duration: number;
  inviteUrl: string;
  started: number;
  /** What the people asked for: still true while the room waits for someone. */
  playing: boolean;
  /** Seconds of movie time when this was answered. */
  position: number;
  viewers: Pick<RoomViewer, "name" | "status">[];
};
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
