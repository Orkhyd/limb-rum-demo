// The player used by the watch room (it came from c-limb's editor, which still has its own copy): DIRECT file or an HLS session (REMUX / COMPAT) on a <video>.
// It owns the source, the session polling, the timeline offset and the single-seek-in-flight rule. The page words
// every message (hooks) and decides what to do when the preview has to change mode.
import Hls from "hls.js";
import type { MovieInfo, QualityId, SessionInfo } from "../src/types.ts";
import { api, isOffline, isTransient, postJson, sleep } from "./ui.ts";

export type PlayerMode = "direct" | SessionInfo["mode"];
export type Playable = Pick<MovieInfo, "duration" | "direct" | "video" | "audio">;
export type PlayerUrls = { raw: string; session: string; poll: (sid: string) => string };
export type Fallback = "undecodable" | "codec-refused" | "direct-failed";
export type PlayerHooks = {
  onChange?: () => void; // mode, session or progress changed
  onNotice?: (msg: string, error: boolean) => void;
  onFallback?: (why: Fallback) => void; // the page words it (editor: today's toasts)
  onOffset?: (keep: number) => void; // offset just arrived; keep = movie time to stay on
  onLog?: (text: string) => void; // diagnostics events
  /** A lower-quality stream failed (its ffmpeg stopped with an error) or never started: the page decides what plays now. */
  onStreamFailed?: () => void;
  /** Asking for a stream got the proxy's bodyless 502/503/504: the player asks again shortly (the page words it). */
  onBusyRetry?: () => void;
  /** The server gave no stream, and said why (onNotice): nothing is loaded, the page decides when to ask again. */
  onNoStream?: () => void;
};
export type PlayerOptions = {
  /** How long a stream started mid-film may take to send its first picture before it counts as failed (tests shorten it). */
  startTimeoutMs?: number;
  /** Waits before asking again for a stream after a transient answer (`STREAM_RETRY_MS`; tests shorten them). */
  retryDelaysMs?: readonly number[];
  /** Between two tries while the connection is gone (`OFFLINE_RETRY_MS`; tests shorten it). */
  offlineRetryMs?: number;
};

/**
 * Waits before asking again for a stream the proxy answered for (a bodyless 502/503/504 while the box is overloaded):
 * short at first, about 7.5 s in all, then the error is shown. limb-rum's own refusals (BusyError's sentence) are not
 * retried: the page has its plan for them.
 */
export const STREAM_RETRY_MS: readonly number[] = [500, 1000, 2000, 4000];

/** Between two tries while the connection is gone: as many as it takes, the film must come back with the connection. */
export const OFFLINE_RETRY_MS = 2000;
/** MediaError codes: the network gave out; the source did not open (a format it cannot play, or no answer). */
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

export function codecString(v: Pick<MovieInfo["video"], "codec" | "bitDepth" | "height">): string | null {
  switch (v.codec) {
    case "h264":
      return v.bitDepth > 8 ? "avc1.6e0028" : "avc1.640028";
    case "hevc":
      return `${v.bitDepth > 8 ? "hvc1.2.4" : "hvc1.1.6"}.L${v.height > 1100 ? 153 : 120}.B0`;
    case "av1":
      return `av01.0.08M.${v.bitDepth > 8 ? "10" : "08"}`;
    case "vp9":
      return "vp09.00.40.08";
    default:
      return null;
  }
}

const mediaSource = () => window.MediaSource ?? (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;

/**
 * `quality` asks for a lower version (a transcode session starting at `startAt`; never the file itself); absent means
 * the original. `session`: one the page already obtained with requestSession(), played without asking again.
 */
export type LoadOpts = { audio: number | null; compat: boolean; startAt: number; quality?: QualityId; session?: SessionInfo };

/** The ladder's height caps (src/ladder.ts, whose values are server code and do not ship to the browser). */
export const QUALITY_HEIGHT: Record<QualityId, number> = { "1080p": 1080, "720p": 720 };

/** Player time minus movie time. A stream may start mid-film: its timeline begins at `start`, not 0. */
export function sessionOffset(s: Pick<SessionInfo, "offset" | "start"> | null): number {
  return s ? (s.offset ?? 0) - s.start : 0;
}

/** Index of the tallest level within `maxHeight`, else the smallest one (hls.js sorts levels by bitrate, so the order is not assumed). */
export function levelFor(levels: { height: number }[], maxHeight: number): number {
  let best = -1;
  levels.forEach((l, i) => {
    if (l.height <= maxHeight && (best < 0 || l.height > (levels[best]?.height ?? 0))) best = i;
  });
  if (best >= 0) return best;
  let smallest = 0;
  levels.forEach((l, i) => {
    if (l.height < (levels[smallest]?.height ?? Infinity)) smallest = i;
  });
  return smallest;
}

/**
 * Position of an audio track among a transcode's renditions (`SessionInfo.audioTracks`, chosen by the server); the
 * first (the film's default) when the stream does not carry it, which the room page tells the viewer.
 */
export function audioRenditionFor(tracks: readonly number[] | undefined, audioIndex: number | null): number {
  return audioIndex === null ? 0 : Math.max(0, tracks?.indexOf(audioIndex) ?? 0);
}

/** What the player says when a stream's ffmpeg stops with an error: the editor's previews are remuxes (COMPAT too). */
export const stoppedNote = (mode: SessionInfo["mode"], error: string) => `${mode === "transcode" ? "Stream" : "Remux"} stopped: ${error}`;

/**
 * A transcode master offers every quality and audio track; the viewer picked one of each, so pin hls.js to them (no
 * adaptive switching: the room must not change picture on its own). Safari's native HLS fallback cannot be locked:
 * it takes whatever the browser picks.
 */
function lockRendition(hls: Hls, s: SessionInfo, opts: LoadOpts) {
  hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
    // A fixed currentLevel switches adaptive selection off (autoLevelEnabled is read-only, derived from it).
    if (opts.quality) {
      const level = levelFor(data.levels, QUALITY_HEIGHT[opts.quality]);
      hls.currentLevel = level;
      hls.loadLevel = level;
    }
  });
  // Not at MANIFEST_PARSED: hls.js fills the tracks of the active audio group only later, and an audioTrack set before
  // that is rejected ("Invalid audio track id") yet still cancels the default pick. Renditions are matched by
  // position: ffmpeg names them audio_<n>, not after the stream index. No audio group, no event, nothing to lock.
  hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
    hls.audioTrack = audioRenditionFor(s.audioTracks, opts.audio);
  });
}

export function createPlayer(video: HTMLVideoElement, hooks: PlayerHooks = {}, options: PlayerOptions = {}) {
  const note = (msg: string, error: boolean) => hooks.onNotice?.(msg, error);
  const changed = () => hooks.onChange?.();

  let mode: PlayerMode = "direct";
  let session: SessionInfo | null = null;
  let hls: Hls | null = null;
  let sessionTimer = 0;
  let pendingSeek: number | null = null;
  let hlsNetRetries = 0;
  let token = 0;
  let loaded: { m: Playable; urls: PlayerUrls; opts: LoadOpts } | null = null;
  let decodableNow = false;
  let compatNow = false;
  let duration = 0;
  /** Ends load()'s wait for the first picture of a stream started mid-film, as failed. */
  let abandonStart: (() => void) | null = null;
  /** onStreamFailed was called for the stream loaded now (two slow polls may both bring the error). */
  let failReported = false;
  /** Stream requests in flight: the server may already have stopped the stream on screen for the one asked for. */
  let requesting = 0;

  /** This browser decodes the film's own picture. */
  const decodes = (m: Pick<Playable, "video">) => m.video.copyable && canDecode(codecString(m.video));

  function canDecode(codec: string | null) {
    if (!codec) return false;
    const type = `video/mp4; codecs="${codec}"`;
    if (mediaSource()?.isTypeSupported?.(type)) return true;
    return video.canPlayType(type) !== "";
  }

  /** Audio codecs this browser decodes in fMP4: those are copied untouched, which makes the remux run at disk speed. */
  const audioCodecs = (() => {
    const MS = mediaSource();
    const probes: Record<string, string> = { aac: "mp4a.40.2", ac3: "ac-3", eac3: "ec-3", opus: "opus", flac: "flac", mp3: "mp4a.69" };
    return Object.entries(probes)
      .filter(([, c]) => {
        const type = `audio/mp4; codecs="${c}"`;
        return MS?.isTypeSupported?.(type) || (!MS && video.canPlayType(type) !== "");
      })
      .map(([name]) => name);
  })();

  /** Movie time of the frame on screen (player clock minus the remux timeline offset). */
  const offset = () => (mode !== "direct" ? sessionOffset(session) : 0);
  const mediaNow = () => (video.currentTime || 0) - offset();
  /** Where the playhead is going: the queued seek target if a seek is in flight, else the media time. */
  const pos = () => pendingSeek ?? mediaNow();

  /** How much of the movie can be played now: all of it for a file or a finished remux, else what is written. */
  function available() {
    if (!loaded) return 0;
    if (mode === "direct" || !session) return duration;
    return session.done ? duration : session.remuxed;
  }

  /**
   * Only one seek in flight at a time: while the browser is still seeking (HLS fragments loading), keep just the
   * latest target and apply it on `seeked`. Scrubbing and reverse playback then always converge on the newest
   * position instead of queueing stale ones.
   */
  function rawSeek(t: number) {
    if (video.seeking) pendingSeek = t;
    else {
      pendingSeek = null;
      video.currentTime = t + offset();
    }
  }

  function teardown() {
    abandonStart?.();
    failReported = false;
    clearInterval(sessionTimer);
    sessionTimer = 0;
    hls?.destroy();
    hls = null;
    session = null;
    pendingSeek = null;
    loaded = null;
    hlsNetRetries = 0;
    video.removeAttribute("src");
    video.load();
  }

  /** A lower version is H.264, which every browser decodes: COMPAT is only ever about the original. */
  const wantsCompat = (m: Pick<Playable, "video">, opts: LoadOpts) => !opts.quality && (opts.compat || !decodes(m));

  /**
   * Asks the server for the stream `opts` describes, without touching the one playing. A lower quality can be refused
   * (both iGPU slots busy): the page asks first and keeps the current stream on a refusal. Throws the server's sentence.
   * While the connection is gone it keeps asking, for as long as the answer is still `wanted`.
   */
  async function requestSession(m: Pick<Playable, "video">, urls: Pick<PlayerUrls, "session">, opts: LoadOpts, wanted = () => true) {
    const body = {
      audio: opts.audio,
      compat: wantsCompat(m, opts),
      audioCodecs,
      position: opts.startAt,
      ...(opts.quality ? { quality: opts.quality } : {}),
    };
    const delays = options.retryDelaysMs ?? STREAM_RETRY_MS;
    requesting++;
    try {
      for (let attempt = 0; ; ) {
        try {
          return await postJson<SessionInfo>(urls.session, body);
        } catch (e) {
          if (isOffline(e) && wanted()) {
            await sleep(options.offlineRetryMs ?? OFFLINE_RETRY_MS);
            if (wanted()) continue;
            throw e;
          }
          const wait = delays[attempt++];
          if (!isTransient(e) || wait === undefined) throw e;
          hooks.onBusyRetry?.();
          hooks.onLog?.(`stream request: ${(e as Error).message}, retrying`);
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    } finally {
      requesting--;
    }
  }

  async function load(m: Playable, urls: PlayerUrls, opts: LoadOpts): Promise<boolean> {
    const mine = ++token;
    teardown();
    loaded = { m, urls, opts };
    duration = m.duration;
    decodableNow = decodes(m);
    compatNow = wantsCompat(m, opts);
    const def = m.audio.find((a) => a.default) ?? m.audio[0];
    const direct = !opts.quality && m.direct && !compatNow && (opts.audio == null || opts.audio === def?.index);

    if (direct) {
      mode = "direct";
      video.src = urls.raw;
    } else {
      let s: SessionInfo;
      try {
        s = opts.session ?? (await requestSession(m, urls, opts, () => mine === token && loaded !== null));
      } catch (e) {
        const why = isTransient(e) ? "the server is busy, try again in a moment" : (e as Error).message;
        if (mine === token && loaded) {
          note(`Cannot start playback: ${why}`, true);
          hooks.onNoStream?.();
        }
        return false;
      }
      if (mine !== token) return false;
      session = s;
      mode = s.mode;
      if (Hls.isSupported()) {
        hls = new Hls({
          startPosition: 0,
          maxBufferLength: 30,
          maxMaxBufferLength: 90,
          backBufferLength: 120,
          manifestLoadingTimeOut: 30_000,
          manifestLoadingMaxRetry: 6,
          levelLoadingMaxRetry: 8,
          fragLoadingMaxRetry: 8,
          lowLatencyMode: false,
        });
        hls.on(Hls.Events.ERROR, (_e, data) => onHlsError(data));
        if (s.mode === "transcode") lockRendition(hls, s, opts);
        hls.loadSource(s.url);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = s.url; // Safari / iOS native HLS
      } else {
        note("This browser cannot play HLS", true);
      }
      sessionTimer = window.setInterval(poll, 1000);
    }
    if (compatNow && !decodableNow && !opts.compat) hooks.onFallback?.("undecodable");
    changed();
    // With startAt the caller seeks once this resolves: the editor clamps to the remuxed range and tells the user why.
    if (opts.startAt > 0) {
      const started = await firstPicture(mode === "transcode");
      if (mine !== token) return false;
      // A stream that never started: ffmpeg failed before its master playlist (the poll reports that and calls the
      // hook), or nothing came in time.
      if (!started) {
        if (!session?.error) failed();
        return false;
      }
      // How far it is written by now, rather than at the next second: the page follows the room as soon as it is enough.
      if (session) await poll();
      if (mine !== token) return false;
    }
    return true;
  }

  /**
   * Resolves true on the stream's metadata, false when the session reports an error first (an ffmpeg that failed
   * before writing the master answers 503, so the metadata would never come), when `timed` and it takes longer than
   * startTimeoutMs, or when the page loads something else.
   */
  function firstPicture(timed: boolean) {
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        video.removeEventListener("loadedmetadata", onMeta);
        clearTimeout(timer);
        abandonStart = null;
        resolve(ok);
      };
      const onMeta = () => done(true);
      video.addEventListener("loadedmetadata", onMeta);
      const timer = timed ? window.setTimeout(() => done(false), options.startTimeoutMs ?? 30_000) : 0;
      abandonStart = () => done(false);
    });
  }

  /** A lower-quality stream that failed: once per load, and only when the page has a plan for it. */
  function failed() {
    if (mode !== "transcode" || !session || failReported) return;
    failReported = true;
    clearInterval(sessionTimer);
    sessionTimer = 0;
    hooks.onStreamFailed?.();
  }

  function onHlsError(data: { fatal: boolean; type: string; details: string }) {
    hooks.onLog?.(`hls ${data.fatal ? "fatal " : ""}${data.details}`);
    if (!data.fatal || !hls) return;
    if (/Codec|Incompatible/i.test(data.details) && !loaded?.opts.compat) {
      hooks.onFallback?.("codec-refused");
      return;
    }
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      // As long as it takes: whoever lost their connection for a minute comes back to the film. The poll finds out
      // whether the server dropped the stream meanwhile (a 404 starts it again).
      const mine = hls;
      const wait = hlsNetRetries++ < 20 ? 1500 : 5000;
      setTimeout(() => {
        if (hls !== mine) return;
        mine.startLoad();
        void poll();
      }, wait);
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      note(`Playback error: ${data.details}`, true);
    }
  }

  video.addEventListener("error", () => {
    if (mode !== "direct" || !loaded) return;
    // A lost connection is not a film this browser cannot play: converting it would not bring it back. "Not supported"
    // is also what a file that never answered gets, so reopen() asks which of the two it is.
    const code = video.error?.code;
    if (code === MEDIA_ERR_NETWORK || code === MEDIA_ERR_SRC_NOT_SUPPORTED) void reopen(code === MEDIA_ERR_NETWORK);
    else if (!loaded.opts.compat) hooks.onFallback?.("direct-failed");
  });

  /** The same file again, from the same moment, once the server answers for it. `lost`: the connection gave out; else
   *  a file that answers at once is one this browser cannot play. */
  async function reopen(lost: boolean) {
    const mine = token;
    const again = loaded;
    if (!again) return;
    const at = pos();
    for (let waited = lost; ; waited = true) {
      const there = await fetch(again.urls.raw, { headers: { range: "bytes=0-0" } }).then(
        (r) => r.ok,
        () => false,
      );
      if (mine !== token || loaded !== again) return;
      if (there && !waited) {
        if (!again.opts.compat) hooks.onFallback?.("direct-failed");
        return;
      }
      if (there) break;
      await sleep(options.offlineRetryMs ?? OFFLINE_RETRY_MS);
      if (mine !== token || loaded !== again) return;
    }
    if ((await load(again.m, again.urls, { ...again.opts, startAt: at })) && at > 0) rawSeek(at);
  }

  video.addEventListener("seeked", () => {
    if (pendingSeek != null) {
      const t = pendingSeek;
      pendingSeek = null;
      video.currentTime = t + offset();
    }
  });

  async function poll() {
    if (!session || !loaded) return;
    const id = session.id;
    try {
      const s = await api<SessionInfo>(loaded.urls.poll(id));
      if (session?.id !== id) return;
      const offsetArrived = session.offset == null && s.offset != null;
      const keep = pos();
      session = s;
      // The timeline offset is known once the first segment exists: stay on the same movie frame.
      if (offsetArrived && s.offset) hooks.onOffset?.(keep);
      if (s.done || s.error) {
        clearInterval(sessionTimer);
        sessionTimer = 0;
      }
      if (s.error) {
        note(stoppedNote(s.mode, s.error), true);
        abandonStart?.();
        failed();
      }
    } catch (e) {
      // The proxy answering for a busy box, or nobody at all (the connection is gone): the session may well still be
      // there, the next poll asks again. Restarting it here emptied the player for good on an 8 s network drop: the
      // request for the new one failed too (2026-12-23). And while another stream is being asked for, the server stops
      // the one this viewer leaves (a skip): restarting it here would send the viewer back to where they left.
      if (isTransient(e) || isOffline(e) || requesting > 0) return;
      // Session expired on the server (idle): restart it where we are.
      if (loaded && session?.id === id) {
        const keep = pos(); // load() tears down first, which drops the queued seek
        void load(loaded.m, loaded.urls, { ...loaded.opts, session: undefined, startAt: keep }).then((ok) => {
          if (ok && keep > 0) rawSeek(keep);
        });
      }
    }
    changed();
  }

  return {
    load,
    requestSession,
    decodes,
    teardown,
    mode: () => mode,
    session: () => session,
    decodable: () => decodableNow,
    compat: () => compatNow,
    offset,
    mediaNow,
    pos,
    available,
    rawSeek,
    audioCodecs,
  };
}

export type Player = ReturnType<typeof createPlayer>;
