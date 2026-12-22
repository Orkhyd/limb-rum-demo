// The watch room page (/w/<id>): the film fills the window, the server's clock decides where everyone is, and the
// interface only steps forward to explain something. Glue only: the sync maths is in sync.ts, the words in
// room-text.ts, the player in player.ts. Everything a guest typed (display names) reaches the DOM as text.
import type { QualityId, RoomClientMsg, RoomInfo, RoomPerson, RoomServerMsg, RoomStateMsg, RoomViewer, Song } from "../src/types.ts";
import { bufferAhead, type DiagEvent, diagnosticsLines, pushEvent } from "./diagnostics.ts";
import { createMarkBoard } from "./marks.ts";
import { createPeople } from "./people.ts";
import { audioRenditionFor, createPlayer, type LoadOpts, type PlayerUrls } from "./player.ts";
import {
  audioChoice,
  caption,
  catchingUp,
  fmtClock,
  hereLine,
  joinLabel,
  joinStatus,
  markedCaption,
  SERVER_BUSY,
  SERVER_BUSY_RETRYING,
  SONG_UNAVAILABLE,
  songCaption,
  statusLabel,
  subtitleChoice,
  syncLine,
} from "./room-text.ts";
import { coverArtUrl, listenUrl, SONG_LISTENING, songSummary } from "./song-text.ts";
import { createSubtitleTrack, lineAbove } from "./subtitle-track.ts";
import {
  CHASE_LIMIT,
  clockOffset,
  driftAction,
  expectedPosition,
  MUTE_GRACE_MS,
  meantToPlay,
  OUTSIDE_MS,
  outsideStream,
  type PingSample,
  READY_AHEAD_S,
  reconnectDelay,
  recovered,
  STALL_MS,
  seekTarget,
  streamReach,
  viewerStatus,
} from "./sync.ts";
import { languageName } from "./tracks.ts";
import { isTransient } from "./ui.ts";

export type RoomOptions = {
  /** How long another viewer's action stays on screen. */
  captionMs?: number;
  /** Pointer stillness before the controls fade while playing. */
  idleMs?: number;
  /** A fixed reconnect delay instead of the 1, 2, 4, 8 s backoff (tests). */
  retryMs?: number;
  /** How long after a refused lower quality the page tries it once more (tests shorten it). */
  qualityRetryMs?: number;
  /** How long a lower-quality stream may take to start before the page gives up on it (tests shorten it). */
  streamStartMs?: number;
  /** Waits before asking again for a stream the proxy answered for (the player's STREAM_RETRY_MS; tests shorten them). */
  streamRetryMs?: readonly number[];
  /** How long a song lookup may take before the page gives up on it (tests shorten it). */
  songTimeoutMs?: number;
  /** The server's gap between two presses of one person (tests shorten it). */
  songGapMs?: number;
  /** How long a found song stays in the bottom bar before clearing (tests shorten it). */
  songBarMs?: number;
  /** How long a song lookup status (miss, busy, unavailable) stays in the bottom bar before clearing (tests shorten it). */
  songStatusMs?: number;
  /** How long after the last ±10 s press the accumulated jump is sent as one seek; 0 sends each press at once (tests). */
  jumpDebounceMs?: number;
};

const TICK_MS = 250;
const PINGS_AT_CONNECT = 5;
const PING_EVERY_MS = 30_000;
const JUMP_S = 10;
/** Presses of ±10 s within this of each other add up into one seek (+10, +20, +30…), sent once they stop: one seek
 *  each loaded a different half-buffered frame on the way, over a slow link. */
const JUMP_DEBOUNCE_MS = 380;
const DOUBLE_TAP_MS = 300;
/** The server closes with this code when the room is over (src/rooms.ts). */
const CLOSE_ENDED = 4000;
const VOLUME_KEY = "room.volume";
const QUALITY_KEY = "room.quality";
/** The menu's value for the film itself. */
const ORIGINAL = "original";
const COMPAT_NOTE = "Your browser can't play this film's format: playing a converted version";
/** The Original row when this browser cannot play the film's own picture and lower qualities exist: picking it would
 *  only start a converted stream from the film's beginning, so it is shown disabled with the reason. */
const ORIGINAL_UNPLAYABLE = "Original (your browser can't play it)";
const MARK_WAIT = "You can mark once your stream has caught up";
const SONG_WAIT = "You can look up a song once your stream has caught up";
const SONG_COOLING = "You can look up another song in a moment";
/** A lookup can wait behind 2 others in the server's queue, and each takes up to 20 s to cut its clip plus 20 s to
 *  recognise it: an answer later than this is not coming (a dropped socket, a restart). */
const SONG_TIMEOUT_MS = 60_000;
/**
 * src/rooms.ts drops a person's press within 10 s of their last one, silently. Its 10 s start when the press arrives,
 * ours when it is sent, so a press right at the end of a 10 s window here could still land inside the server's and get
 * no answer: 1 s of slack covers the transit time.
 */
const SONG_GAP_MS = 11_000;
/** How long a found song stays tucked in the bottom bar (fades with the bar while the film plays). */
const SONG_BAR_MS = 60_000;
/** How long a song lookup status (miss, busy, unavailable) stays in the bottom bar before clearing. */
const SONG_STATUS_MS = 8_000;
const STREAM_FAILED = "The lower-quality stream failed";
const AUDIO_MISSING_NOTE = "This lower-quality stream doesn't carry your audio track";
/** Held upright (or a narrow window beside Discord), the film sits on top and the controls below it: see room.css. */
const STACKED = "(max-width: 760px) and (orientation: portrait)";
/** How often the picture behind the Join card catches up with a playing room (the server moves it in steps this long). */
const STILL_EVERY_MS = 30_000;
/** Cues due this soon get their place before they show: Chromium ignores a line written while it is putting the cue up. */
const CUE_AHEAD_S = 10;
/** HTMLMediaElement.readyState: the frame at the playhead is decoded; and enough to play on from it. */
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;

/** Keys a slider moves itself with; every other key (Space, M, F, ?) still reaches the room. */
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/** The focused control handles this key itself: text fields and the menu's radios take every key, sliders only theirs. */
function ownsKey(el: EventTarget | null, key: string) {
  if (el instanceof HTMLInputElement) return el.type === "range" ? SLIDER_KEYS.has(key) : true;
  return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

export async function startRoom(opts: RoomOptions = {}): Promise<{ stop(): void }> {
  const captionMs = opts.captionMs ?? 3000;
  const idleMs = opts.idleMs ?? 3000;
  const roomId = location.pathname.split("/")[2] ?? "";
  const base = `/w/${roomId}`;

  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const body = document.body;
  const video = $<HTMLVideoElement>("video");
  // Catch-up speeds (CATCH_UP_RATES in sync.ts) resample rather than time-stretch: the pitch-preserving stretch
  // warbles music at any rate but 1, a 1 % resample is a 17-cent shift nobody hears. At rate 1 both are the same.
  // Safari before 17 only knows the prefixed name.
  video.preservesPitch = false;
  (video as HTMLVideoElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = false;
  const stage = $("stage");
  const stillEl = $<HTMLImageElement>("still");
  const joinEl = $("join");
  const joinBtn = $<HTMLButtonElement>("joinBtn");
  const avatarsEl = $("avatars");
  const captionEl = $("caption");
  const catchingEl = $("catching");
  const controlsEl = $("controls");
  const topEl = $("top");
  const seekEl = $<HTMLInputElement>("seek");
  const playBtn = $<HTMLButtonElement>("playBtn");
  const markBtn = $<HTMLButtonElement>("markBtn");
  const songBtn = $<HTMLButtonElement>("songBtn");
  const songBarEl = $("songBar");
  const jumpChip = $("jumpChip");
  const nowEl = $("now");
  const totalEl = $("total");
  const muteBtn = $<HTMLButtonElement>("muteBtn");
  const volumeEl = $<HTMLInputElement>("volume");
  const menuEl = $("menu");
  const qualityList = $("qualityList");
  const menuParts = [...controlsEl.querySelectorAll<HTMLButtonElement>("button[data-part]")];
  const ownAudio = $<HTMLInputElement>("ownAudio");
  const audioHint = $("audioHint");
  const fsBtn = $<HTMLButtonElement>("fsBtn");
  const rotateBtn = $<HTMLButtonElement>("rotateBtn");
  const helpEl = $("help");
  const helpCard = helpEl.querySelector<HTMLElement>(".modal-card");
  const spinnerEl = $("spinner");
  const reconnectingEl = $("reconnecting");
  const endedEl = $("ended");
  const noteEl = $("note");
  const diagEl = $("diag");

  // Every listener goes through `on`, so stop() removes them all at once.
  const life = new AbortController();
  const on = { signal: life.signal };

  let info: RoomInfo | null = null;
  let selfId = "";
  let room: RoomStateMsg | null = null;
  let people: RoomViewer[] = [];
  let joined = false;
  let ended = false;
  let stopped = false;
  let playerReady = false;
  let compatWanted = false;
  let compatNoted = false;
  let audioIdx: number | null = null;
  /** This viewer's stream: a lower quality, or null for the original. Per viewer, never sent to the room. */
  let quality: QualityId | null = null;
  /** Bumped by every loadPlayer(): an older one still waiting on the server gives way. */
  let loadSeq = 0;
  /** Since when the room has been where this viewer's lower-quality stream will not reach soon. */
  let outsideSince: number | null = null;
  /** The lower quality on screen is itself the one later try after a refusal or a failure: no further try. */
  let qualityRetried = false;
  /** Lower-quality stream requests in flight: reachRoom does not ask again while the server is still answering. */
  let asking = 0;

  let socket: WebSocket | null = null;
  let attempt = 0;
  let snapshotNext = false;
  let samples: PingSample[] = [];
  let burst = 0;
  let offsetMs = 0;
  let lastStatus: string | null = null;
  let waitingSince: number | null = null;
  /** The movie time a held seek waits to have buffered (the playhead gets there on the next correcting seek); null:
   *  the playhead itself. */
  let waitingAt: number | null = null;
  let drift: number | null = null;
  /** How long the last correcting seek took to land, in seconds; the start of the one in flight; how many in a row
   *  landed over a second off. */
  let seekLatency = 0;
  let syncSeekAt: number | null = null;
  let missedSeeks = 0;
  let dragging = false;
  /** ±10 s presses adding up: where they started, the sum so far (kept inside the film) and its target, else null. */
  let pendingJump: { from: number; by: number; target: number } | null = null;
  let holding = false;
  /** The hold caption while the latest state is held, else null. */
  let holdText: string | null = null;
  /** The movie time of this viewer's song lookup while it waits for its answer, else null. The server echoes it back,
   *  which tells our answer from a late one for a press the page already gave up on. */
  let songPending: number | null = null;
  /** When this viewer last pressed: the server drops another press within SONG_GAP_MS of it. */
  let songPressedAt: number | null = null;
  let playPending = false;
  let lastTap: { at: number; side: number } | null = null;
  let helpReturnFocus: HTMLElement | null = null;
  let diagEvents: DiagEvent[] = [];
  let lastDropped: number | null = null;
  /** The volume a mute (volume 0) goes back to. */
  let savedVolume = 1;
  /** When this viewer last went silent or loud again: drift is left alone for MUTE_GRACE_MS after. */
  let lastMuteAt = Number.NEGATIVE_INFINITY;
  /** The viewer picked a subtitle track (or Off) themselves: the film's default no longer applies. */
  let subsPicked = false;
  let stillUrl = "";

  const timers = {
    tick: 0,
    ping: 0,
    retry: 0,
    caption: 0,
    idle: 0,
    note: 0,
    tap: 0,
    diag: 0,
    quality: 0,
    song: 0,
    songBar: 0,
    marked: 0,
    markPop: 0,
    jump: 0,
    still: 0,
  };
  const clearTimers = () => {
    for (const k of Object.keys(timers) as (keyof typeof timers)[]) {
      clearTimeout(timers[k]);
      clearInterval(timers[k]);
    }
  };

  const logDiag = (text: string) => {
    diagEvents = pushEvent(diagEvents, { at: Date.now(), text });
  };

  // ───────────── player ─────────────
  const urls: PlayerUrls = { raw: `${base}/media/raw`, session: `${base}/media/session`, poll: (sid) => `${base}/media/session/${sid}` };
  const player = createPlayer(
    video,
    {
      onChange: () => renderSeek(),
      onNotice: (msg, error) => showNote(msg, error),
      onFallback: (why) => {
        // A lower version refused by the decoder: the original would not do better, so stay and say so.
        if (player.mode() === "transcode") {
          showNote("Your browser can't play this quality: pick another in the menu", true, 8000);
          return;
        }
        // "undecodable": the player already chose the converted stream. The other two found out while playing that the
        // original does not play here (so COMPAT from now on): the highest lower quality when there is one (made on the
        // iGPU, sharper than COMPAT), else COMPAT. A refused lower quality also lands on COMPAT (loadPlayer).
        if (why !== "undecodable") {
          compatWanted = true;
          const highest = info?.qualities[0]?.id;
          void loadPlayer(highest && !quality ? highest : null);
          renderOriginal();
        }
        if (!compatNoted) showNote(COMPAT_NOTE, false, 8000);
        compatNoted = true;
      },
      onOffset: (keep) => player.rawSeek(keep),
      onLog: logDiag,
      // At start or later: nothing of it is worth keeping, so like a refusal, the original and one later try.
      onStreamFailed: () => {
        if (quality && !ended && !stopped) toOriginal(quality, STREAM_FAILED, qualityRetried);
      },
      onBusyRetry: () => showNote(SERVER_BUSY_RETRYING, false, 4000),
    },
    { startTimeoutMs: opts.streamStartMs, retryDelaysMs: opts.streamRetryMs },
  );
  // Cues are in movie time; the player's offset puts them on a mid-film stream's clock (retimed in tick()).
  const subs = createSubtitleTrack(
    video,
    (msg, error) => showNote(msg, error),
    () => player.offset(),
  );
  const faces = createPeople(() => selfId);
  const board = createMarkBoard(
    { controls: controlsEl, pins: $("pins"), tip: $("markedChip"), say: $("markedSay"), list: $("momentList"), none: $("momentsNone") },
    { selfId: () => selfId, duration: () => info?.duration ?? 0, face: faces.face, colour: faces.colour, said: subs.said },
  );
  async function showSubtitles(url: string | null) {
    await subs.show(url);
    board.render();
  }

  // ───────────── the picture before the film's own ─────────────
  /** The film at the room's moment, behind the Join card. Without one (an old film, a busy box) the lobby is black. */
  async function loadStill() {
    const res = await fetch(`${base}/still`).catch(() => null);
    if (!res?.ok) return;
    const url = URL.createObjectURL(await res.blob());
    if (joined || ended || stopped) {
      URL.revokeObjectURL(url);
      return;
    }
    if (stillUrl) URL.revokeObjectURL(stillUrl);
    stillUrl = url;
    stillEl.src = url;
    stillEl.hidden = false;
  }
  function dropStill() {
    stillEl.hidden = true;
    stillEl.removeAttribute("src");
    if (stillUrl) URL.revokeObjectURL(stillUrl);
    stillUrl = "";
  }
  /** The film's shape: the corners hug the picture, and the stacked layout gives it exactly its own height. */
  function setShape(w: number, h: number) {
    if (w > 0 && h > 0) document.documentElement.style.setProperty("--film-ar", (w / h).toFixed(4));
  }
  video.addEventListener("resize", () => setShape(video.videoWidth, video.videoHeight), on);

  /** Where this viewer's stream ends, seen from movie time `t`: everything for a file or a finished remux, nothing
   *  before the start of a lower-quality stream. */
  function coverage(t: number) {
    const s = player.session();
    if (player.mode() === "direct") return Number.POSITIVE_INFINITY;
    return s ? streamReach(s, t) : 0;
  }

  const serverNow = () => Date.now() + offsetMs;
  const roomPosition = () => (room && info ? expectedPosition(room, serverNow(), info.duration) : 0);
  /** Whether this screen shows the room's moment: set by the sync loop, false while the stream is still preparing. */
  let following = false;
  /** Where this viewer is: the frame on screen once it follows the room, the room's own position before that (an
   *  action taken while catching up must not send the room back to whatever frame happens to be loaded). */
  const here = () => (following ? player.pos() : roomPosition());
  /** The stream can show `t` now (a seek there will not wait on the remux). */
  const canShow = (t: number) => playerReady && coverage(t) >= t + READY_AHEAD_S;

  /** What the browser holds of the stream, in player time. */
  function bufferedRanges(): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i < video.buffered.length; i++) out.push([video.buffered.start(i), video.buffered.end(i)]);
    return out;
  }
  /** The browser holds enough past movie time `t` to play on from there (RESUME_AHEAD_S, or the rest of the film). */
  const bufferedAt = (t: number) => recovered(bufferAhead(bufferedRanges(), t + player.offset()), t, info?.duration ?? 0);
  /** A seek to `t` lands where nothing is buffered: hold the room now, at the target, instead of letting it run on for
   *  STALL_MS while this viewer loads, then chasing it with correcting seeks that each land on an empty buffer again.
   *  The picture stops here at once too (follow() leaves a seek in flight alone, so it played the first frames that
   *  arrived, stopped for the hold, then started again): it plays once, when enough is buffered. A seek into what is
   *  buffered changes nothing: no pause, no spinner. The caller's tick() reports the stall in the same turn. */
  function holdUnlessBuffered(t: number) {
    if (bufferedAt(t)) return;
    waitingSince = Date.now() - STALL_MS;
    waitingAt = t;
    if (!video.paused) video.pause();
    spinnerEl.hidden = false;
  }

  /**
   * Plays quality `q` (null: the original) from the room's position. A lower quality is asked for before anything
   * changes, so a refusal (both iGPU slots busy) leaves the stream on screen playing. `pick`: the viewer chose it in
   * the menu, so it is remembered once granted. `retry`: the one later try after a refusal.
   */
  async function loadPlayer(q: QualityId | null = quality, { pick = false, retry = false } = {}) {
    if (!info) return;
    const mine = ++loadSeq;
    const want: LoadOpts = { audio: audioIdx, compat: compatWanted, startAt: roomPosition(), ...(q ? { quality: q } : {}) };
    if (q) {
      asking++;
      try {
        want.session = await player.requestSession(info, urls, want).finally(() => asking--);
      } catch (e) {
        if (mine !== loadSeq || ended || stopped) return;
        const busy = isTransient(e);
        const why = busy ? SERVER_BUSY : (e as Error).message;
        // The proxy still answered for an overloaded box after the player's retries, while this viewer's lower-quality
        // stream plays: keep it rather than switch a slow link to the original; reachRoom asks again while the room is
        // out of its reach.
        if (busy && !pick && playerReady && player.mode() === "transcode") {
          showNote(`${SERVER_BUSY}, trying again in a moment`, false, 8000);
          return;
        }
        // A pick refused: the stream on screen plays on and the menu says so.
        if (pick) {
          showNote(why, false, 8000);
          renderQuality();
          return;
        }
        // Anything else refused (joining, the room out of the stream's reach, a fallback) has no stream worth keeping.
        toOriginal(q, why, retry);
        return;
      }
      if (mine !== loadSeq || ended || stopped) return;
      showPlayingAudio(want.session.audioTracks ?? []);
    }
    quality = q;
    qualityRetried = retry;
    renderQuality();
    if (pick) rememberQuality(q);
    playerReady = false;
    following = false;
    outsideSince = null;
    const ok = await player.load(info, urls, want);
    if (!ok || ended || stopped || mine !== loadSeq) return;
    playerReady = true;
    // load() resolves on the metadata: over a slow link no frame is decoded yet (readyState 1). A room meant to play
    // waits for this viewer now, rather than running on over a black screen for STALL_MS.
    if (meantToPlay(room) && video.readyState < HAVE_CURRENT_DATA && canShow(roomPosition())) {
      waitingSince = Date.now() - STALL_MS;
      waitingAt = null;
    }
    tick(); // join the room's position now rather than on the next tick
  }

  /**
   * Lower quality `q` cannot play (refused, or its stream failed): the original (COMPAT when it does not play here),
   * never a dead end, and `q` once more later unless this was already that later try.
   */
  function toOriginal(q: QualityId, why: string, retried: boolean) {
    const now = info && !originalPlays(info) ? "playing a converted version" : "playing the original";
    showNote(`${why} (${now} for now)`, false, 8000);
    if (!retried) {
      clearTimeout(timers.quality);
      timers.quality = window.setTimeout(() => {
        if (quality === null && joined && !ended) void loadPlayer(q, { retry: true });
      }, opts.qualityRetryMs ?? 60_000);
    }
    void loadPlayer(null);
  }

  /**
   * A lower-quality stream carries up to 4 audio tracks, chosen when it started (maybe for another viewer's track):
   * without this viewer's, the first one plays, and the menu and a note say so. `audioIdx` keeps the wanted track,
   * so the room's next audio message does not reload into the same stream again.
   */
  function showPlayingAudio(tracks: readonly number[]) {
    const playing = tracks[audioRenditionFor(tracks, audioIdx)];
    if (playing === undefined || playing === audioIdx) return;
    for (const r of $("audioList").querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === String(playing);
    renderPicks();
    showNote(AUDIO_MISSING_NOTE, false, 8000);
  }

  function play() {
    if (playPending) return;
    playPending = true;
    Promise.resolve(video.play())
      .catch((e: Error) => {
        // Sound needs a user gesture; if the browser still refused it, play muted rather than not at all.
        if (e.name === "NotAllowedError" && !video.muted) {
          video.muted = true;
          showNote("Your browser started the film muted: press M or the speaker to turn the sound on", false, 8000);
        }
      })
      .finally(() => {
        playPending = false;
      });
  }

  /** Browsers (iOS Safari first) allow sound only from a play() called inside the user's click: Join calls it there,
   *  and the sync loop's later play() calls inherit the permission. Paused again if the stream is not following the
   *  room yet; a refusal here (no source yet) is fine, the sync loop plays when it can. */
  function unlockSound() {
    Promise.resolve(video.play())
      .then(() => {
        if (!following) video.pause();
      })
      .catch(() => {});
  }

  const setRate = (r: number) => {
    if (video.playbackRate !== r) video.playbackRate = r;
  };

  // ───────────── the sync loop ─────────────
  function tick() {
    if (ended || !info) return;
    const expected = roomPosition();
    if (!joined) {
      $("joinStatus").textContent = joinStatus(room, expected);
      renderTime(expected);
      return;
    }
    const now = Date.now();
    // Waiting ends on what is buffered where the playhead is going, not on `canplay`: that fires with a fraction of a
    // second in hand, and resuming the room on it ran dry again at once (the same frames, held and replayed).
    // A frame to show, too: buffered bytes are not a decoded picture (a stream just loaded over a slow link has its
    // metadata and nothing else). A paused room only needs the frame on screen; a playing one the next ones as well.
    const framed = video.readyState >= (meantToPlay(room) ? HAVE_FUTURE_DATA : HAVE_CURRENT_DATA);
    const at = waitingAt ?? player.pos();
    if (waitingSince !== null && framed && bufferedAt(at)) {
      waitingSince = null;
      waitingAt = null;
    }
    // Not while preparing: that never holds the room, and the stream is not at the room's position yet anyway.
    if (canShow(expected) && meantToPlay(room) && !framed && !bufferedAt(at)) waitingSince ??= now;
    let status = playerReady ? viewerStatus({ available: coverage(expected), expected, waitingSince, now }) : "preparing";
    // Seeks keep landing behind a playing room: let it wait (and say so) rather than chase it unseen.
    if (status === "ready" && missedSeeks >= CHASE_LIMIT) status = "stalled";
    reachRoom(status, expected, now);
    if (status !== lastStatus && send({ type: "status", status })) lastStatus = status;
    following = playerReady && status !== "preparing";
    spinnerEl.hidden = status !== "preparing" && waitingSince === null;
    if (room && playerReady && !dragging) follow(room, status, expected);
    renderPlay();
    renderMark();
    renderSong();
    renderTime();
    applyCueLines();
    subs.retime();
    // Joined with the picture from the lobby still up: it goes once the film shows the room's moment. Its own frame is
    // enough, whatever else the browser says it has: the picture must never stay over a film that plays.
    if (!stillEl.hidden && following && !video.seeking && video.readyState >= HAVE_CURRENT_DATA) dropStill();
  }

  /** A lower-quality stream starts mid-film and runs ahead slowly: when the room jumps where it will not reach soon,
   *  ask for one at the room's position (the server reuses another viewer's when it covers it). */
  function reachRoom(status: string, expected: number, now: number) {
    const s = player.session();
    if (asking > 0 || !playerReady || !s || player.mode() !== "transcode" || status !== "preparing" || !outsideStream(s, expected)) {
      outsideSince = null;
      return;
    }
    outsideSince ??= now;
    if (now - outsideSince > OUTSIDE_MS) {
      logDiag(`outside the stream: reloading at ${fmtClock(expected)}`);
      outsideSince = null; // the next ask waits as long again, so a slow answer is not asked twice
      void loadPlayer();
    }
  }

  function follow(r: RoomStateMsg, status: string, expected: number) {
    if (status === "preparing") {
      // The stream has not reached the room yet: wait on this frame, and jump in once it has.
      if (!video.paused) video.pause();
      setRate(1);
      drift = null;
      return;
    }
    // A seek in flight has not landed yet: measuring now would order another one.
    if (video.seeking) return;
    drift = player.pos() - expected;
    const sinceMute = Date.now() - lastMuteAt;
    const a = driftAction(drift, r.playing, sinceMute, video.playbackRate);
    // On the held (paused) room's frame: the chase is over, so this viewer is ready again and the room can go on.
    if (!r.playing && a.kind === "none" && sinceMute >= MUTE_GRACE_MS) missedSeeks = 0;
    if (a.kind === "seek") {
      syncSeekAt = Date.now();
      player.rawSeek(seekTarget(expected, seekLatency, r.playing, info?.duration ?? expected));
      setRate(1);
    } else setRate(a.kind === "rate" ? a.rate : 1);
    // Still waiting for enough buffered (tick() ends the wait): starting now would play a few frames and stop again.
    if (r.playing && video.paused && waitingSince === null) play();
    else if (!r.playing && !video.paused) video.pause();
  }

  // A correcting seek landed: remember how long it took (the next one aims that far ahead) and whether it still left
  // this viewer over a second off the room (a few in a row and the viewer reports stalled; see CHASE_LIMIT).
  video.addEventListener(
    "seeked",
    () => {
      if (syncSeekAt === null) return;
      seekLatency = (Date.now() - syncSeekAt) / 1000;
      syncSeekAt = null;
      missedSeeks = Math.abs(player.pos() - roomPosition()) > 1 ? missedSeeks + 1 : 0;
    },
    on,
  );
  video.addEventListener(
    "waiting",
    () => {
      waitingSince ??= Date.now();
      logDiag("waiting: buffer ran dry");
    },
    on,
  );
  // A new source starts afresh. `canplay` and `playing` do not end the wait: tick() does, once enough is buffered.
  video.addEventListener(
    "emptied",
    () => {
      waitingSince = null;
      waitingAt = null;
    },
    on,
  );
  video.addEventListener("seeking", () => logDiag(`seek to ${fmtClock(player.mediaNow())}`), on);
  video.addEventListener("stalled", () => logDiag("stalled: no data arriving"), on);
  video.addEventListener("ratechange", () => logDiag(`speed ×${video.playbackRate.toFixed(2)}`), on);

  // ───────────── own actions: applied here at once, then sent ─────────────
  function act(m: RoomClientMsg, local: Partial<RoomStateMsg>) {
    if (!joined || !room || !info) return;
    send(m);
    room = { ...room, ...local, updatedAt: serverNow(), by: info.you, waitingFor: [] };
    tick();
  }

  function togglePlay() {
    if (!room) return;
    flushJump(); // the jump pressed just before goes first, so Pause stops where the viewer asked
    const position = here();
    // On the intent, not the frozen picture: during a hold the room is meant to play, so Space pauses it.
    if (meantToPlay(room)) act({ type: "pause", position }, { playing: false, held: false, position, action: "pause" });
    else act({ type: "play" }, { playing: true, position, action: "play" });
    showControls();
  }

  function seekTo(t: number) {
    if (!info) return;
    const position = Math.min(Math.max(t, 0), info.duration);
    if (canShow(position)) player.rawSeek(position);
    holdUnlessBuffered(position);
    act({ type: "seek", position }, { position, action: "seek" });
  }

  /** ±10 s: presses in quick succession add up (the seek bar and the chip show the sum at once) and go out as one seek
   *  once they stop for jumpDebounceMs; nothing loads on the way. */
  function jump(by: number) {
    if (!info || !joined || ended) return;
    const debounce = opts.jumpDebounceMs ?? JUMP_DEBOUNCE_MS;
    if (debounce <= 0) {
      seekTo(here() + by);
      return;
    }
    const duration = info.duration;
    const from = pendingJump?.from ?? Math.min(Math.max(here(), 0), duration);
    // The sum stays inside the film, so a press back after running into the end moves back at once.
    const target = Math.min(Math.max(from + (pendingJump?.by ?? 0) + by, 0), duration);
    pendingJump = { from, by: target - from, target };
    showJumpChip(pendingJump.by);
    renderTime();
    showControls();
    clearTimeout(timers.jump);
    timers.jump = window.setTimeout(flushJump, debounce);
  }
  /** Sends the jump adding up, if any. */
  function flushJump() {
    const p = pendingJump;
    cancelJump();
    if (p) seekTo(p.target);
  }
  /** Drops the jump adding up (a drag of the seek bar, someone else's seek). */
  function cancelJump() {
    clearTimeout(timers.jump);
    if (!pendingJump) return;
    pendingJump = null;
    jumpChip.classList.remove("is-on");
    renderTime();
  }
  /** The sum so far, over the knob; replayed on each press. */
  function showJumpChip(by: number) {
    jumpChip.style.setProperty("--at", ((pendingJump?.target ?? 0) / (info?.duration || 1)).toFixed(5));
    jumpChip.textContent = `${by < 0 ? "\u2212" : "+"}${Math.round(Math.abs(by))}s`;
    jumpChip.classList.remove("is-on");
    void jumpChip.offsetWidth;
    jumpChip.classList.add("is-on");
  }

  /** Mark this: the server only accepts it from a viewer whose last status is ready (on the film, not catching up or
   *  stalled), and says so to everyone once it has. The page goes by the status it sent, so it never marks into silence. */
  const canMark = () => joined && !ended && lastStatus === "ready";
  function mark() {
    if (!joined || ended) return;
    if (canMark()) send({ type: "mark", position: player.pos() });
    else showNote(MARK_WAIT, false, 4000);
  }
  function renderMark() {
    const can = canMark();
    markBtn.disabled = !can;
    markBtn.title = can ? "Mark this moment (B)" : MARK_WAIT;
  }

  /** What's this song: gated like Mark by the server, which also drops a second press within 10 s silently. The page
   *  keeps the button disabled until then, so a press never goes unanswered. */
  const songCooling = () => songPressedAt !== null && Date.now() < songPressedAt + (opts.songGapMs ?? SONG_GAP_MS);
  function lookupSong() {
    if (!joined || ended || !info) return;
    if (!info.songs) showNote(SONG_UNAVAILABLE, false, 4000);
    else if (songPending === null && !songCooling()) {
      // Listening or cooling down: the button's title already says so.
      if (canMark())
        startSong(Math.min(Math.max(player.pos(), 0), info.duration)); // clamped like the server, so its echo matches
      else showNote(SONG_WAIT, false, 4000);
    }
  }
  function startSong(position: number) {
    if (!send({ type: "song", position })) return;
    songPending = position;
    songPressedAt = Date.now();
    // The lookup's own states live in the controls' song card only: a caption up the screen pulled the eye off
    // the transport (and, in full screen on a phone, landed mid-picture).
    showSongStatus(SONG_LISTENING, { listening: true });
    showControls();
    clearTimeout(timers.song);
    timers.song = window.setTimeout(() => {
      songPending = null;
      showSongStatus(SONG_UNAVAILABLE, { error: true });
      showControls();
      renderSong();
    }, opts.songTimeoutMs ?? SONG_TIMEOUT_MS);
    renderSong();
  }
  /** Someone else's hit that covers our moment answers our press too (the server merges presses for the same song into
   *  one broadcast). A miss, unavailable or busy is only news to the one who pressed, and only for the press still
   *  waiting: once the page gave up, it keeps saying unavailable. A late hit still shows: it is good news, for everyone. */
  function onSong(m: Extract<RoomServerMsg, { type: "song" }>) {
    const own = m.by.id === selfId;
    if (m.result !== "hit" && !own) return;
    const p = songPending;
    const answersOurs =
      p !== null && ((own && Math.abs(m.position - p) < 1e-6) || (m.result === "hit" && !!m.song && m.song.start <= p && p <= m.song.end));
    if (m.result !== "hit" && !answersOurs) return;
    if (answersOurs) {
      songPending = null;
      clearTimeout(timers.song);
    }
    const text = songCaption(m, selfId);
    // Only someone else's find is room news for the caption line ("Léa found …"): the card does not say who.
    if (m.result === "hit" && !own) showCaption(text, false);
    if (m.result === "hit" && m.song) {
      showSongBar(m.song);
      showControls();
    } else {
      showSongStatus(text, { error: m.result === "unavailable" });
      showControls();
    }
    renderSong();
  }
  /** Off or catching up: really disabled. Listening or cooling down follow a press, so the button only says it is
   *  unavailable (aria-disabled, lookupSong ignores it): a real disabled would throw the presser's focus to the page. */
  function renderSong() {
    const waiting = songPending !== null || songCooling();
    const off = !info?.songs || (!waiting && !canMark());
    songBtn.disabled = off;
    if (waiting && !off) songBtn.setAttribute("aria-disabled", "true");
    else songBtn.removeAttribute("aria-disabled");
    songBtn.title = !info?.songs
      ? SONG_UNAVAILABLE
      : songPending !== null
        ? SONG_LISTENING
        : waiting
          ? SONG_COOLING
          : off
            ? SONG_WAIT
            : "What's this song? (S)";
  }

  // ───────────── WebSocket ─────────────
  function send(m: RoomClientMsg) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(m));
    return true;
  }

  function ping() {
    send({ type: "ping", t: Date.now() });
  }

  function connect() {
    if (ended || stopped) return;
    const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${base}/ws`);
    socket = s;
    let opened = false;
    s.onopen = () => {
      if (socket !== s) return;
      opened = true;
      attempt = 0;
      reconnectingEl.hidden = true;
      snapshotNext = true;
      lastStatus = null; // the server forgets a status with the connection
      samples = [];
      burst = 1;
      if (joined) send({ type: "joined" }); // a new connection is back in the lobby until it says so
      ping();
      clearInterval(timers.ping);
      timers.ping = window.setInterval(ping, PING_EVERY_MS);
    };
    s.onmessage = (e: MessageEvent) => {
      if (socket === s) onMessage(String(e.data));
    };
    s.onclose = (e: CloseEvent) => {
      if (socket !== s || ended || stopped) return;
      socket = null;
      clearInterval(timers.ping);
      if (e.code === CLOSE_ENDED) return showEnded();
      reconnectingEl.hidden = false;
      // A refused upgrade looks like any failure from here: info says whether the room is still there.
      if (opened) retry();
      else void roomGone().then((gone) => (gone ? showEnded() : retry()));
    };
  }

  function retry() {
    if (ended || stopped) return;
    timers.retry = window.setTimeout(connect, opts.retryMs ?? reconnectDelay(attempt++));
  }

  /** 401 (cookie no longer valid) or 404 (room over): nothing to reconnect to. A network error means try again. */
  async function roomGone() {
    try {
      const res = await fetch(`${base}/info`);
      return res.status === 401 || res.status === 404;
    } catch {
      return false;
    }
  }

  function onMessage(text: string) {
    let m: RoomServerMsg;
    try {
      m = JSON.parse(text) as RoomServerMsg;
    } catch {
      return;
    }
    if (m.type === "state") onState(m);
    else if (m.type === "viewers") {
      people = m.viewers;
      renderPeople();
    } else if (m.type === "pong") {
      samples = [...samples, { sent: m.t, received: Date.now(), serverNow: m.serverNow }].slice(-PINGS_AT_CONNECT);
      offsetMs = clockOffset(samples);
      if (burst > 0 && burst < PINGS_AT_CONNECT) {
        burst++;
        ping();
      }
    } else if (m.type === "marks") board.set(m.marks);
    else if (m.type === "marked") {
      showMarked(m);
      // The confirmation sits on the film's line: bring it up (it fades again as usual).
      if (joined) showControls();
    } else if (m.type === "song") {
      onSong(m);
      if (controlsUp()) showControls();
    } else if (m.type === "ended") showEnded();
  }

  function onState(m: RoomStateMsg) {
    // The snapshot sent on (re)connect repeats the last action, which is old news; a hold is still going on.
    const fresh = !snapshotNext || m.action === "hold";
    snapshotNext = false;
    room = m;
    // Someone jumped: hold at once where nothing is buffered yet, rather than run on and chase (holdUnlessBuffered).
    if (fresh && m.action === "seek" && joined && playerReady) holdUnlessBuffered(roomPosition());
    // Someone else's jump wins over ours still adding up: ours started from where the room no longer is.
    if (fresh && m.action === "seek" && m.by?.id !== selfId) cancelJump();
    // A viewer following the room plays the room's track; one with their own pick keeps it (the caption still says what the room did).
    if (m.audio !== null && !ownAudio.checked) setAudio(m.audio);
    const audioLabel = (i: number) => {
      const a = info?.audio.find((t) => t.index === i);
      return a ? audioChoice(a) : null;
    };
    // While the room is held, "Waiting for Tom" is what explains the frozen picture: another action's caption shows for its
    // moment, then the hold comes back (the server sends no new hold state until the hold changes).
    holdText = m.held ? caption({ ...m, action: "hold" }, selfId) : null;
    const text = fresh ? caption(m, selfId, audioLabel) : null;
    const resting = restingCaption();
    if (text) showCaption(text, m.action === "hold");
    else if (resting) showCaption(resting, true);
    else if (holding) showCaption(null, false);
    // A pause brings the light back up; a resume while it is up starts the fade again (it stopped while paused).
    if (!m.playing || controlsUp()) showControls();
    tick();
  }

  // ───────────── rendering ─────────────
  /** What the caption line comes back to after a passing caption: the hold explains a frozen picture. */
  const restingCaption = () => holdText;

  function showCaption(text: string | null, persist: boolean) {
    clearTimeout(timers.caption);
    captionEl.textContent = text ?? "";
    holding = persist && text !== null;
    if (text && !persist) {
      timers.caption = window.setTimeout(() => {
        const resting = restingCaption();
        captionEl.textContent = resting ?? "";
        holding = resting !== null;
      }, captionMs);
    }
  }

  /** A mark drops its pin on the film's line, with the confirmation beside it for captionMs, rather than a pill over the
   *  picture (on a phone held sideways that landed on someone's face). Own marks also pop the button's flag. */
  function showMarked(m: { by: RoomPerson; position: number }) {
    clearTimeout(timers.marked);
    board.add({ by: m.by, position: m.position }, markedCaption(m, selfId));
    timers.marked = window.setTimeout(board.hideTip, captionMs);
    if (m.by.id !== selfId) return;
    clearTimeout(timers.markPop);
    markBtn.classList.remove("is-marked");
    void markBtn.offsetWidth;
    markBtn.classList.add("is-marked");
    timers.markPop = window.setTimeout(() => markBtn.classList.remove("is-marked"), 700);
  }

  function showNote(msg: string, error: boolean, ms = 6000) {
    clearTimeout(timers.note);
    noteEl.textContent = msg;
    revealNote(error, ms);
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  function svgEl(tag: string, attrs: Record<string, string>) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  function songFallbackIcon() {
    const svg = svgEl("svg", { class: "song-art-icon", viewBox: "0 0 24 24", "aria-hidden": "true" });
    svg.append(
      svgEl("path", { d: "M9 17.5V5.5l10-2v12" }),
      svgEl("circle", { class: "fill", cx: "6.5", cy: "17.5", r: "2.5" }),
      svgEl("circle", { class: "fill", cx: "16.5", cy: "15.5", r: "2.5" }),
    );
    return svg;
  }

  function songExternalIcon() {
    const svg = svgEl("svg", { class: "song-ext", viewBox: "0 0 24 24", "aria-hidden": "true" });
    svg.append(svgEl("path", { d: "M7 17 17 7M9 7h8v8" }));
    return svg;
  }

  function songDismissIcon() {
    const svg = svgEl("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
    svg.append(svgEl("path", { d: "M6 6l12 12M18 6 6 18" }));
    return svg;
  }

  function songDismissBtn(label: string) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "song-dismiss";
    btn.setAttribute("aria-label", label);
    btn.title = "Dismiss";
    btn.append(songDismissIcon());
    btn.addEventListener("click", hideSongBar);
    return btn;
  }

  function hideSongBar() {
    clearTimeout(timers.songBar);
    songBarEl.hidden = true;
    songBarEl.classList.remove("is-status", "is-listening", "is-error");
    songBarEl.replaceChildren();
    controlsEl.classList.remove("has-song");
  }

  function scheduleSongBarHide(ms: number) {
    clearTimeout(timers.songBar);
    timers.songBar = window.setTimeout(() => {
      if (songBarEl.matches(":hover")) {
        scheduleSongBarHide(ms);
        return;
      }
      hideSongBar();
    }, ms);
  }

  /** Song lookup status in the bottom bar: listening (stays until resolved), miss, busy, or error. */
  function showSongStatus(text: string, { listening = false, error = false } = {}) {
    clearTimeout(timers.songBar);
    const art = document.createElement("span");
    art.className = "song-art";
    art.append(songFallbackIcon());

    const infoWrap = document.createElement("span");
    infoWrap.className = "song-info";
    const statusEl = document.createElement("span");
    statusEl.className = "song-status";
    statusEl.textContent = text;
    infoWrap.append(statusEl);

    const main = document.createElement("div");
    main.className = "song-bar-main";
    main.title = text;
    main.append(art, infoWrap);

    songBarEl.classList.add("is-status");
    songBarEl.classList.toggle("is-listening", listening);
    songBarEl.classList.toggle("is-error", error);
    songBarEl.replaceChildren(main, songDismissBtn("Dismiss"));
    songBarEl.hidden = false;
    controlsEl.classList.add("has-song");
    if (!listening) scheduleSongBarHide(opts.songStatusMs ?? SONG_STATUS_MS);
  }

  /** Found song integrated into the bottom transport bar: cover art, title, artist · album · year, Shazam link. */
  function showSongBar(song: Song) {
    const art = document.createElement("span");
    art.className = "song-art";
    const artUrl = coverArtUrl(song);
    if (artUrl) {
      const img = document.createElement("img");
      img.className = "song-art-img";
      img.src = artUrl;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => art.replaceChildren(songFallbackIcon()), { once: true });
      art.append(img);
    } else {
      art.append(songFallbackIcon());
    }

    const infoWrap = document.createElement("span");
    infoWrap.className = "song-info";
    const titleEl = document.createElement("span");
    titleEl.className = "song-title";
    titleEl.textContent = song.title;
    const metaEl = document.createElement("span");
    metaEl.className = "song-meta";
    const artistEl = document.createElement("span");
    artistEl.className = "song-artist";
    artistEl.textContent = song.artist;
    metaEl.append(artistEl);
    const album = song.album?.trim() || null;
    if (album) {
      const albumEl = document.createElement("span");
      albumEl.className = "song-album";
      albumEl.textContent = album;
      metaEl.append(document.createTextNode(" · "), albumEl);
    }
    if (song.year !== null) {
      const yearEl = document.createElement("span");
      yearEl.className = "song-year";
      yearEl.textContent = String(song.year);
      metaEl.append(document.createTextNode(" · "), yearEl);
    }
    infoWrap.append(titleEl, metaEl);

    const url = listenUrl(song);
    const summary = songSummary(song);
    let main: HTMLElement;
    if (url) {
      const a = document.createElement("a");
      a.className = "song-bar-main is-link";
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.title = `${summary} · Listen on Shazam`;
      a.setAttribute("aria-label", `${summary} — Listen on Shazam`);
      a.append(art, infoWrap, songExternalIcon());
      main = a;
    } else {
      const div = document.createElement("div");
      div.className = "song-bar-main";
      div.title = summary;
      div.append(art, infoWrap);
      main = div;
    }

    songBarEl.classList.remove("is-status", "is-listening", "is-error");
    songBarEl.replaceChildren(main, songDismissBtn("Dismiss song"));
    songBarEl.hidden = false;
    controlsEl.classList.add("has-song");
    scheduleSongBarHide(opts.songBarMs ?? SONG_BAR_MS);
  }

  function revealNote(error: boolean, ms: number) {
    noteEl.classList.toggle("err", error);
    if (error) noteEl.setAttribute("role", "alert");
    else noteEl.setAttribute("role", "status");
    noteEl.hidden = false;
    timers.note = window.setTimeout(() => {
      noteEl.hidden = true;
    }, ms);
  }

  function renderPeople() {
    avatarsEl.replaceChildren(
      ...people.map((v) => {
        const li = document.createElement("li");
        li.className = `person ${v.status}`;
        li.title = `${v.name}, ${statusLabel(v.status)}`;
        const name = document.createElement("span");
        name.className = "person-name";
        name.textContent = v.id === selfId ? "You" : v.name;
        const sr = document.createElement("span");
        sr.className = "sr";
        sr.textContent = `, ${statusLabel(v.status)}`;
        li.append(faces.face(v), name, sr);
        return li;
      }),
    );
    // Past a few people the names would push the title out: faces only, each with its name on hover.
    avatarsEl.classList.toggle("is-many", people.length > 4);
    catchingEl.textContent = catchingUp(people, selfId) ?? "";
    $("joinWho").textContent = hereLine(people, selfId);
    if (info) joinBtn.textContent = joinLabel(people, selfId);
  }

  function renderPlay() {
    const playing = meantToPlay(room);
    playBtn.classList.toggle("is-playing", playing);
    playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
    playBtn.title = playing ? "Pause, for everyone (Space)" : "Play, for everyone (Space)";
  }

  function renderTime(at?: number) {
    if (!info) return;
    const t = at ?? (dragging ? Number(seekEl.value) : (pendingJump?.target ?? here()));
    if (!dragging) seekEl.value = String(t);
    nowEl.textContent = fmtClock(t);
    totalEl.textContent = fmtClock(info.duration);
    seekEl.setAttribute("aria-valuetext", `${fmtClock(t)} of ${fmtClock(info.duration)}`);
    seekEl.style.setProperty("--played", `${(t / (info.duration || 1)) * 100}%`);
  }

  /** The written part of a stream shows on the seek bar, from where it starts (mid-film for a lower quality), so a
   *  jump outside it is no surprise. */
  function renderSeek() {
    if (!info) return;
    const pct = (t: number) => `${(t / (info?.duration || 1)) * 100}%`;
    const from = player.mode() === "direct" ? 0 : (player.session()?.start ?? 0);
    seekEl.style.setProperty("--ready-from", pct(from));
    seekEl.style.setProperty("--ready", pct(Math.min(coverage(here()), info.duration)));
  }

  /** Silent either way: muted (iOS, or the autoplay fallback), or the volume at 0 (the mute button elsewhere). */
  const isMuted = () => video.muted || video.volume === 0;

  function renderMute() {
    const silent = isMuted();
    muteBtn.classList.toggle("is-muted", silent);
    muteBtn.setAttribute("aria-pressed", String(silent));
    volumeEl.value = String(silent ? 0 : video.volume);
  }

  // ───────────── controls: house lights ─────────────
  const controlsUp = () => joined && !body.classList.contains("idle");

  function showControls() {
    body.classList.remove("idle", "hide-fast");
    applyCueLines();
    clearTimeout(timers.idle);
    timers.idle = window.setTimeout(fadeControls, idleMs);
  }

  function fadeControls() {
    if (!joined || ended || !room?.playing || dragging || pendingJump || !menuEl.hidden || !helpEl.hidden) return;
    // Keep them while the mouse rests on them. Keyboard focus does not hold them: any key or focus move brings them back.
    if (topEl.matches(":hover") || controlsEl.matches(":hover")) {
      timers.idle = window.setTimeout(fadeControls, idleMs);
      return;
    }
    body.classList.add("idle");
    applyCueLines();
  }

  function applyCueLines() {
    // Stacked, the controls are below the film: the lines stay at its foot.
    const up = controlsUp() && !stackedQ?.matches;
    const film = stage.getBoundingClientRect();
    // The pins stand on the line, faces and all.
    const covered =
      film.bottom -
      Math.min($("line").getBoundingClientRect().top, $("pins").firstElementChild?.getBoundingClientRect().top ?? film.bottom);
    for (const track of Array.from(video.textTracks ?? [])) {
      if (track.mode !== "showing") continue;
      for (const cue of Array.from(track.cues ?? [])) {
        if (cue.endTime < video.currentTime || cue.startTime > video.currentTime + CUE_AHEAD_S) continue;
        if (!("line" in cue)) continue;
        const c = cue as VTTCue;
        // Only on a change: this runs every tick, and each write makes the browser lay the cue out again.
        const line = up ? lineAbove(covered, film.height, c.text.split("\n").length) : "auto";
        if (c.line !== line) c.line = line;
      }
    }
  }
  video.textTracks?.addEventListener?.(
    "addtrack",
    (e) => {
      // A frame later: see CUE_AHEAD_S.
      (e as TrackEvent).track?.addEventListener("cuechange", () => requestAnimationFrame(applyCueLines));
    },
    on,
  );

  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "mouse") showControls();
    },
    on,
  );

  // A focus ring must stay visible (WCAG 2.4.7): a focus move (Tab, a click, a script) brings the light up and starts
  // the fade over, like any key does (see the keydown handler).
  document.addEventListener(
    "focusin",
    () => {
      if (joined && !ended) showControls();
    },
    on,
  );

  // Phone: a tap shows or hides the controls; a double-tap on a side third jumps like ←/→.
  stage.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerType === "mouse" || !joined) return;
      const w = window.innerWidth;
      const side = e.clientX < w / 3 ? -1 : e.clientX > (w * 2) / 3 ? 1 : 0;
      const now = Date.now();
      clearTimeout(timers.tap);
      if (side !== 0 && lastTap?.side === side && now - lastTap.at < DOUBLE_TAP_MS) {
        // Each further quick tap on that side adds another 10 s, like another press of the button.
        lastTap = { at: now, side };
        jump(side * JUMP_S);
        return;
      }
      lastTap = { at: now, side };
      // Waits on a side, where a second tap may follow; in the middle, the tap is the whole gesture.
      timers.tap = window.setTimeout(
        () => {
          lastTap = null;
          if (body.classList.contains("idle")) showControls();
          else {
            clearTimeout(timers.idle);
            // Dismissed on purpose: the bands go faster than when they fade on their own.
            body.classList.add("idle", "hide-fast");
            applyCueLines();
          }
        },
        side ? DOUBLE_TAP_MS : 0,
      );
    },
    on,
  );

  // ───────────── controls ─────────────
  playBtn.addEventListener("click", togglePlay, on);
  $("back10").addEventListener("click", () => jump(-JUMP_S), on);
  $("fwd10").addEventListener("click", () => jump(JUMP_S), on);
  markBtn.addEventListener("click", mark, on);
  songBtn.addEventListener("click", lookupSong, on);

  // Dragging previews on this screen only; the room moves when the thumb is let go.
  seekEl.addEventListener(
    "input",
    () => {
      dragging = true;
      cancelJump(); // the thumb decides now
      const t = Number(seekEl.value);
      if (canShow(t)) player.rawSeek(t);
      renderTime(t);
      showControls();
    },
    on,
  );
  seekEl.addEventListener(
    "change",
    () => {
      dragging = false;
      seekTo(Number(seekEl.value));
    },
    on,
  );
  // A drag the browser took back (or focus left mid-drag) never sends `change`: stop previewing, or sync stays off.
  for (const ev of ["pointercancel", "blur"]) {
    seekEl.addEventListener(
      ev,
      () => {
        dragging = false;
      },
      on,
    );
  }

  /**
   * Mute through the volume, not `muted`: on Android Chrome toggling `muted` re-plumbs the audio output (Bluetooth
   * first), and the picture jumped a few frames each time. iOS Safari ignores `volume` (read-only), so there it falls
   * back to `muted`. Unmuting clears both, the autoplay fallback's `muted` included.
   */
  function toggleMute() {
    lastMuteAt = Date.now();
    if (isMuted()) {
      video.muted = false;
      video.volume = savedVolume > 0 ? savedVolume : 0.5;
    } else {
      savedVolume = video.volume;
      video.volume = 0;
      if (video.volume !== 0) video.muted = true;
    }
    // volumechange renders too; this keeps the button right where the event is late or missing.
    wasMuted = isMuted();
    renderMute();
  }
  muteBtn.addEventListener("click", toggleMute, on);
  volumeEl.addEventListener(
    "input",
    () => {
      video.volume = Number(volumeEl.value);
      video.muted = video.volume === 0;
      if (video.volume > 0) savedVolume = video.volume;
      try {
        localStorage.setItem(VOLUME_KEY, String(video.volume));
      } catch {
        // Storage blocked (private mode): the volume just is not remembered.
      }
    },
    on,
  );
  // A mute from anywhere (the slider at 0, the autoplay fallback) also starts the drift grace (MUTE_GRACE_MS).
  let wasMuted = isMuted();
  video.addEventListener(
    "volumechange",
    () => {
      if (isMuted() !== wasMuted) lastMuteAt = Date.now();
      wasMuted = isMuted();
      renderMute();
    },
    on,
  );
  try {
    const saved = localStorage.getItem(VOLUME_KEY);
    const v = saved === null ? Number.NaN : Number(saved);
    if (v >= 0 && v <= 1) video.volume = v;
    if (v > 0 && v <= 1) savedVolume = v;
  } catch {
    // Storage blocked: full volume.
  }
  wasMuted = isMuted();
  renderMute();

  // Fullscreen on the page, not the <video>, so the room's captions and controls stay on top of the film.
  const docFs = () => document.documentElement.requestFullscreen !== undefined;
  const videoFs = () => (video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen;
  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else if (docFs()) void document.documentElement.requestFullscreen().catch(() => {});
    else videoFs()?.call(video); // iPhone: only the video itself can go full screen
  }
  if (!docFs() && !videoFs()) {
    fsBtn.disabled = true;
    fsBtn.title = "This browser has no full screen mode";
  }
  fsBtn.addEventListener("click", toggleFullscreen, on);
  document.addEventListener(
    "fullscreenchange",
    () => {
      const full = !!document.fullscreenElement;
      fsBtn.classList.toggle("is-full", full);
      fsBtn.setAttribute("aria-pressed", String(full));
      // A phone held upright shows the film as a strip: full screen turns it sideways (Android only allows the lock
      // in full screen), and leaving full screen gives the phone its rotation back.
      if (full && isPhone()) lockLandscape();
      else if (!full) unlockOrientation();
      renderRotate();
    },
    on,
  );

  // ───────────── landscape on a phone ─────────────
  // Every call here is best effort: a desktop, iOS Safari or a refused request just keeps the page as it is, and
  // nothing waits on these promises (play() runs in the Join click on its own).
  const media = (q: string) => window.matchMedia?.(q) ?? null;
  const coarseQ = media("(pointer: coarse)");
  const portraitQ = media("(orientation: portrait)");
  const shortQ = media("(max-height: 500px)");
  const stackedQ = media(STACKED);
  const isPhone = () => !!coarseQ?.matches && (!!portraitQ?.matches || !!shortQ?.matches);
  type Lockable = { lock?: (o: string) => Promise<void>; unlock?: () => void };
  const orientation = () => (screen as Screen & { orientation?: Lockable }).orientation;
  function lockLandscape() {
    try {
      void Promise.resolve(orientation()?.lock?.("landscape")).catch(() => {});
    } catch {
      // No orientation lock here.
    }
  }
  function unlockOrientation() {
    try {
      orientation()?.unlock?.();
    } catch {
      // Nothing was locked.
    }
  }
  /** Full screen on the page (the room's controls stay), then the landscape lock Android grants only in it. */
  function goLandscape() {
    if (document.fullscreenElement || !docFs()) {
      lockLandscape();
      return;
    }
    try {
      void Promise.resolve(document.documentElement.requestFullscreen()).then(lockLandscape, () => {});
    } catch {
      // Refused synchronously: the page stays as it is.
    }
  }
  /** The fallback while the phone is still upright: a tap does what Join tried (iPhone: the video's own full screen). */
  function renderRotate() {
    const upright = !!coarseQ?.matches && !!portraitQ?.matches;
    rotateBtn.hidden = !(joined && !ended && upright && (docFs() || !!videoFs()));
  }
  rotateBtn.addEventListener(
    "click",
    () => {
      if (docFs()) goLandscape();
      else videoFs()?.call(video);
    },
    on,
  );
  for (const q of [coarseQ, portraitQ]) q?.addEventListener?.("change", renderRotate, on);
  window.addEventListener("orientationchange", renderRotate, on);
  window.addEventListener("resize", renderRotate, on);

  // ───────────── audio, subtitles and quality ─────────────
  /** The three buttons say what is on: "Audio French", "Subtitles English", "Quality 1080p". */
  function renderPicks() {
    if (!info) return;
    const subsKey = $("subList").querySelector<HTMLInputElement>("input:checked")?.value;
    const audio = info.audio.find((a) => String(a.index) === $("audioList").querySelector<HTMLInputElement>("input:checked")?.value);
    const sub = info.subtitles.find((s) => s.key === subsKey);
    $("audioNow").textContent = audio ? languageName(audio.lang) : "";
    $("subsNow").textContent = sub ? languageName(sub.lang) : "Off";
    $("qualityNow").textContent = info.qualities.find((q) => q.id === quality)?.label ?? "Original";
    for (const b of menuParts) b.title = (b.textContent ?? "").replace(/\s+/g, " ").trim();
  }
  function fillMenu(m: RoomInfo) {
    const choice = (name: string, value: string, label: string, checked: boolean) => {
      const row = document.createElement("label");
      row.className = "choice";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = name;
      input.value = value;
      input.checked = checked;
      const text = document.createElement("span");
      text.textContent = label;
      row.title = label; // long track names are cut with an ellipsis: the full name on hover
      row.append(input, text);
      return row;
    };
    // Nothing to choose from: no button (one audio track plays anyway).
    $("qualityBtn").hidden = m.qualities.length === 0;
    $("audioBtn").hidden = m.audio.length < 2;
    quality = savedQuality(m);
    qualityList.replaceChildren(
      choice("quality", ORIGINAL, "Original", quality === null),
      ...m.qualities.map((q) => choice("quality", q.id, q.label, q.id === quality)),
    );
    renderOriginal();
    const def = m.audio.find((a) => a.default) ?? m.audio[0];
    audioIdx = def?.index ?? null;
    $("audioList").replaceChildren(...m.audio.map((a) => choice("audio", String(a.index), audioChoice(a), a.index === audioIdx)));
    const subsOn = subsPicked ? undefined : defaultSubtitle(m);
    $("subList").replaceChildren(
      choice("subs", "", "Off", !subsOn),
      ...m.subtitles.map((s) => choice("subs", s.key, subtitleChoice(s), s.key === subsOn)),
    );
    if (subsOn) void showSubtitles(subsUrl(subsOn));
    renderPicks();
  }

  /** The server's default (English for a film in neither English nor French), if this film's list has it. */
  const defaultSubtitle = (m: RoomInfo) => m.subtitles.find((s) => s.key === m.defaultSubtitle)?.key;
  const subsUrl = (key: string) => `${base}/media/subs/${encodeURIComponent(key)}`;

  /** This browser plays the film's own picture (not COMPAT): false up front from the codec, or once it failed. */
  const originalPlays = (m: RoomInfo) => !compatWanted && player.decodes(m);

  /**
   * The quality this viewer picked last time, if this film offers it; else the original, or, when the original does
   * not play here, the highest lower quality (checked in the menu before joining, not an Original that join drops).
   */
  function savedQuality(m: RoomInfo): QualityId | null {
    const fallback = originalPlays(m) ? null : (m.qualities[0]?.id ?? null);
    try {
      const saved = localStorage.getItem(QUALITY_KEY);
      return m.qualities.find((q) => q.id === saved)?.id ?? fallback;
    } catch {
      return fallback; // storage blocked
    }
  }

  /**
   * Original cannot be picked when this browser cannot play it and a lower quality can: it would only start COMPAT
   * from the film's beginning (a spinner until that encode reached the room), while a lower quality starts at the
   * room's position. It stays checked when toOriginal() had to fall back to COMPAT: that is what plays.
   */
  function renderOriginal() {
    const input = qualityList.querySelector<HTMLInputElement>(`input[value="${ORIGINAL}"]`);
    const row = input?.closest("label");
    const text = row?.querySelector("span");
    if (!info || !input || !row || !text) return;
    const out = info.qualities.length > 0 && !originalPlays(info);
    const label = out ? ORIGINAL_UNPLAYABLE : "Original";
    input.disabled = out;
    row.classList.toggle("off", out);
    text.textContent = label;
    row.title = label;
  }

  function rememberQuality(q: QualityId | null) {
    try {
      localStorage.setItem(QUALITY_KEY, q ?? ORIGINAL);
    } catch {
      // Storage blocked (private mode): the choice just is not remembered.
    }
  }

  /** The menu shows the stream actually playing (or about to). */
  function renderQuality() {
    for (const r of qualityList.querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === (quality ?? ORIGINAL);
    renderPicks();
  }

  /** Plays track `index` (a reload at the room position, as any audio switch) and shows it selected. */
  function setAudio(index: number) {
    if (index === audioIdx) return;
    audioIdx = index;
    for (const r of $("audioList").querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === String(index);
    renderPicks();
    if (joined) void loadPlayer();
  }

  menuEl.addEventListener(
    "change",
    (e) => {
      const input = e.target as HTMLInputElement;
      if (input === ownAudio) {
        audioHint.hidden = ownAudio.checked;
        // Back to following: take the room's track if it moved on while this viewer had their own.
        if (!ownAudio.checked && room?.audio != null) setAudio(room.audio);
      } else if (input.name === "audio") {
        const index = Number(input.value);
        // Following: the pick is the room's (the echo is a no-op here). Own pick: nobody else hears about it.
        if (!ownAudio.checked) send({ type: "audio", index });
        setAudio(index);
      } else if (input.name === "quality") {
        const q = input.value === ORIGINAL ? null : (info?.qualities.find((o) => o.id === input.value)?.id ?? null);
        clearTimeout(timers.quality); // the viewer's own choice wins over a pending retry
        if (joined) void loadPlayer(q, { pick: true });
        else {
          quality = q;
          rememberQuality(q);
        }
      } else if (input.name === "subs") {
        subsPicked = true;
        void showSubtitles(input.value ? subsUrl(input.value) : null);
      }
      renderPicks();
    },
    on,
  );

  /** The button whose panel is open, else null. */
  let menuFrom: HTMLButtonElement | null = null;
  /** One panel, showing the part its button is for, right above it. */
  function setMenu(from: HTMLButtonElement | null) {
    if (from === menuFrom) return;
    menuFrom = from;
    menuEl.hidden = !from;
    for (const b of menuParts) b.setAttribute("aria-expanded", String(b === from));
    for (const box of menuEl.querySelectorAll<HTMLElement>("fieldset")) box.hidden = box.dataset.part !== from?.dataset.part;
    showControls();
    if (!from) return;
    menuEl.setAttribute("aria-label", from.querySelector(".word")?.textContent ?? "");
    menuEl.style.setProperty("--menu-right", `${Math.max(16, window.innerWidth - from.getBoundingClientRect().right)}px`);
    menuEl.querySelector<HTMLInputElement>("fieldset:not([hidden]) input:checked")?.focus();
  }
  for (const b of menuParts) b.addEventListener("click", () => setMenu(menuFrom === b ? null : b), on);
  document.addEventListener(
    "pointerdown",
    (e) => {
      const t = e.target as Node;
      if (menuFrom && !menuEl.contains(t) && !menuFrom.contains(t)) setMenu(null);
    },
    on,
  );

  // ───────────── help (?) ─────────────
  // The dialog takes focus when it opens and gives it back when it closes; Tab stays on its one button.
  function setHelp(open: boolean) {
    if (open === !helpEl.hidden) return;
    helpEl.hidden = !open;
    if (open) {
      helpReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      helpCard?.focus();
    } else {
      helpReturnFocus?.focus();
      helpReturnFocus = null;
      showControls();
    }
  }
  $("helpBtn").addEventListener("click", () => setHelp(true), on);
  $("helpClose").addEventListener("click", () => setHelp(false), on);
  helpEl.addEventListener(
    "click",
    (e) => {
      if (e.target === helpEl) setHelp(false);
    },
    on,
  );
  helpEl.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Tab") return;
      e.preventDefault();
      $("helpClose").focus();
    },
    on,
  );

  // ───────────── diagnostics (Shift+D) ─────────────
  function renderDiag() {
    const mode = player.mode();
    const session = player.session();
    const q = (video as HTMLVideoElement & { getVideoPlaybackQuality?: () => VideoPlaybackQuality }).getVideoPlaybackQuality?.();
    const frames = q ? { total: q.totalVideoFrames, dropped: q.droppedVideoFrames } : null;
    const recentDropped = frames && lastDropped !== null ? frames.dropped - lastDropped : null;
    lastDropped = frames?.dropped ?? null;
    const buffered = bufferedRanges();
    const lines = diagnosticsLines({
      mode,
      sessionId: session?.id ?? null,
      transcode: mode === "transcode" && session ? { quality: quality ?? "lower quality", start: session.start } : null,
      // The measured offset: player.offset() also takes off the stream's start, which the mode line shows.
      offset: mode === "direct" ? 0 : (session?.offset ?? 0),
      currentTime: video.currentTime || 0,
      playbackRate: video.playbackRate,
      paused: video.paused,
      seeking: video.seeking,
      readyState: video.readyState,
      buffered,
      ready: mode === "direct" || !session || session.done ? null : session.remuxed,
      duration: info?.duration ?? 0,
      quality: frames,
      recentDropped,
      events: diagEvents,
      now: Date.now(),
    });
    diagEl.textContent = [...lines, syncLine(drift, video.playbackRate)].join("\n");
  }

  function toggleDiag() {
    diagEl.hidden = !diagEl.hidden;
    clearInterval(timers.diag);
    lastDropped = null;
    if (diagEl.hidden) return;
    renderDiag();
    timers.diag = window.setInterval(renderDiag, 1000);
  }

  // ───────────── keyboard ─────────────
  window.addEventListener(
    "keydown",
    (e) => {
      body.classList.remove("no-keys");
      if (ended) return;
      // Any key means someone is at the keyboard: the light comes up first, so the focus ring is never left in the
      // dark (WCAG 2.4.7) and Tab lands on a visible control (faded controls are out of the tab order).
      if (joined) showControls();
      if (e.key === "Escape") {
        if (!helpEl.hidden) setHelp(false);
        else if (menuFrom) {
          const back = menuFrom;
          setMenu(null);
          back.focus();
        }
        return;
      }
      // The menu's radios keep their keys, the sliders their arrows; a focused button keeps Space and Enter.
      if (ownsKey(e.target, e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
      if (e.key === "?") {
        e.preventDefault();
        setHelp(helpEl.hidden);
        return;
      }
      if (!helpEl.hidden) return;
      const key = e.key.toLowerCase();
      if (key === "d" && e.shiftKey) {
        toggleDiag();
        return;
      }
      if (!joined) return;
      let handled = true;
      if (e.key === " ") {
        if (!e.repeat) togglePlay();
      } else if (e.key === "ArrowLeft") jump(-JUMP_S);
      else if (e.key === "ArrowRight") jump(JUMP_S);
      else if (key === "b") {
        if (!e.repeat) mark();
      } else if (key === "s") {
        if (!e.repeat) lookupSong();
      } else if (key === "m") toggleMute();
      else if (key === "f") toggleFullscreen();
      else handled = false;
      if (handled) {
        e.preventDefault();
        showControls();
      }
    },
    on,
  );

  // ───────────── join, end, stop ─────────────
  function join() {
    if (!info || joined || ended) return;
    joined = true;
    send({ type: "joined" }); // starts the visit; before this the server only knows a page is open
    body.classList.remove("lobby");
    clearInterval(timers.still);
    controlsEl.removeAttribute("inert");
    joinEl.hidden = true;
    playBtn.focus();
    showControls();
    // A browser that cannot decode the film gets the highest lower quality (made on the iGPU, sharper than COMPAT);
    // without one, the player falls back to COMPAT itself and onFallback says so.
    const highest = info.qualities[0]?.id;
    if (highest && !player.decodes(info)) {
      quality ??= highest; // savedQuality() already chose it: Original cannot be picked here
      compatNoted = true;
      showNote(COMPAT_NOTE, false, 8000);
    }
    // load() sets a DIRECT source before its first await, so the play() below already has the film to start.
    void loadPlayer();
    unlockSound();
    // After play(): full screen uses up the click's user activation, play() does not.
    if (isPhone()) goLandscape();
    renderRotate();
  }
  joinBtn.addEventListener("click", join, on);

  function showEnded() {
    if (ended) return;
    ended = true;
    clearTimers();
    socket?.close();
    socket = null;
    player.teardown();
    subs.clear();
    dropStill();
    body.classList.remove("idle");
    body.classList.add("is-ended");
    // Nothing behind the ended view stays reachable: it has nothing to click.
    for (const el of Array.from(body.children)) if (el !== endedEl) el.setAttribute("inert", "");
    reconnectingEl.hidden = true;
    joinEl.hidden = true;
    menuEl.hidden = true;
    helpEl.hidden = true;
    hideSongBar();
    rotateBtn.hidden = true;
    unlockOrientation();
    endedEl.hidden = false;
    document.title = "This room has ended · limb-rum";
  }

  function stop() {
    stopped = true;
    life.abort();
    unlockOrientation();
    clearTimers();
    socket?.close();
    socket = null;
    player.teardown();
    subs.clear();
    dropStill();
  }

  // ───────────── boot ─────────────
  let res: Response | null = null;
  try {
    res = await fetch(`${base}/info`);
  } catch {
    // handled below
  }
  if (res && (res.status === 401 || res.status === 404)) {
    showEnded();
    return { stop };
  }
  if (!res?.ok) {
    $("joinStatus").textContent = "Cannot reach the room. Check your connection, then reload the page.";
    return { stop };
  }
  const m = (await res.json()) as RoomInfo;
  info = m;
  selfId = m.you.id;
  document.title = `${m.title} · Watch room`;
  $("title").textContent = m.title;
  const bandTitle = document.createElement("b");
  bandTitle.textContent = m.title;
  $("bandTitle").replaceChildren(bandTitle, m.year ? ` ${m.year}` : "");
  setShape(m.video.width, m.video.height);
  seekEl.max = String(m.duration);
  fillMenu(m);
  renderSeek();
  renderPlay();
  renderSong();
  joinBtn.disabled = false;
  joinBtn.focus();
  connect();
  void loadStill();
  timers.still = window.setInterval(() => {
    if (meantToPlay(room)) void loadStill();
  }, STILL_EVERY_MS);
  timers.tick = window.setInterval(tick, TICK_MS);
  tick();
  return { stop };
}
