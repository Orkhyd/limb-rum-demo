// The watch room page (/w/<id>): the film fills the window, the server's clock decides where everyone is, and the
// interface only steps forward to explain something. Glue only: the sync maths is in sync.ts, the words in
// room-text.ts, the player in player.ts. Everything a guest typed (display names) reaches the DOM as text.
import type {
  QualityId,
  RoomClientMsg,
  RoomInfo,
  RoomPerson,
  RoomServerMsg,
  RoomStateMsg,
  RoomViewer,
  Song,
  SubtitleTrack,
} from "../src/types.ts";
import { bufferAhead, type DiagEvent, diagnosticsLines, pushEvent } from "./diagnostics.ts";
import { renderNight } from "./ended.ts";
import { createSubtitleFinder } from "./find-subtitles.ts";
import { createMarkBoard } from "./marks.ts";
import { createPeople } from "./people.ts";
import { audioRenditionFor, createPlayer, type LoadOpts, type PlayerUrls } from "./player.ts";
import {
  addedCaption,
  arrivedLine,
  audioChoice,
  caption,
  catchingUp,
  filmFacts,
  fmtClock,
  hereLine,
  holdLine,
  joinLabel,
  joinStatus,
  leftLine,
  nameList,
  pausedLine,
  qualityChoice,
  SERVER_BUSY,
  SERVER_BUSY_RETRYING,
  SONG_UNAVAILABLE,
  shortName,
  songCaption,
  statusLabel,
  subtitleChoices,
  syncLine,
  timingText,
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
import { languageName, searchLanguage, subtitleIn } from "./tracks.ts";
import { isTransient } from "./ui.ts";

export type RoomOptions = {
  /** Bundled direct source for a static screening. */
  rawUrl?: string;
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
  /** How long "Go back" is offered after a jump (tests shorten it). */
  goBackMs?: number;
  /** How long someone must be gone before the room says so (tests shorten it). */
  leftMs?: number;
  /** Between two tries of a room that does not answer, and how long one try may take (tests shorten them). */
  bootRetryMs?: number;
  bootTimeoutMs?: number;
  /** Between two tries for the film or its subtitles while the connection is gone (tests shorten it). */
  offlineRetryMs?: number;
  /** The server's gap between two marks of one person (tests shorten it). */
  markGapMs?: number;
  /** How long a ping may stay without an answer (tests shorten it). */
  pongMs?: number;
};

const TICK_MS = 250;
const PINGS_AT_CONNECT = 5;
const PING_EVERY_MS = 10_000;
/** A ping without an answer for this long: the connection is dead, whatever the browser says (a phone that changed
 *  network keeps a socket that looks open and hears nothing, for minutes). */
const PONG_MS = 8_000;
const JUMP_S = 10;
/** Presses of ±10 s within this of each other add up into one seek (+10, +20, +30…), sent once they stop: one seek
 *  each loaded a different half-buffered frame on the way, over a slow link. */
const JUMP_DEBOUNCE_MS = 380;
const DOUBLE_TAP_MS = 300;
/** The server closes with this code when the room is over (src/rooms.ts). */
const CLOSE_ENDED = 4000;
const VOLUME_KEY = "room.volume";
/** -80 dB, which nobody hears. Mute goes here, not to 0 nor to `muted`: for both the browser swaps its audio output, the
 *  film's clock with it, and the picture freezes for a frame or jumps. */
const SILENT = 0.0001;
const QUALITY_KEY = "room.quality";
/** The language of the subtitles this viewer last put on; nothing once they turned them off. */
const SUBS_KEY = "room.subs";
/** How far this viewer moved each downloaded track, by its key (a file's number, the same in every room). */
const SUBS_DELAY_KEY = "room.subs-delay";
const SUBS_DELAY_STEP = 0.5;
/** How long removed subtitles can be brought back from the caption. */
const UNDO_REMOVE_MS = 8000;
/** How large this viewer reads them. */
const CUE_SIZE_KEY = "room.subs-size";
/** Against the browser's own size; room.css (`data-cues`) has the same numbers. */
const CUE_SIZES: Record<string, number> = { small: 0.8, medium: 1, large: 1.35 };
/** The touch gestures were shown once on this device. */
const HINTED_KEY = "room.hinted";
/** The menu's value for the film itself. */
const ORIGINAL = "original";
const COMPAT_NOTE = "Your browser can't play this film's format: playing a converted version";
/** The Original row when this browser cannot play the film's own picture and lower qualities exist: picking it would
 *  only start a converted stream from the film's beginning, so it is shown disabled with the reason. */
const ORIGINAL_UNPLAYABLE = "Original (your browser can't play it)";
const MARK_WAIT = "You can mark once your stream has caught up";
const MARK_UNSTARTED = "You can mark once the film has started";
/** The room only hears what is sent: without a connection nothing here may look done. */
const OFFLINE_WAIT = "You are not connected: this works again in a moment";
const GESTURES = "Tap the film for the controls. Double-tap a side to jump 10 seconds.";
const GESTURES_STACKED = "Double-tap a side of the film to jump 10 seconds.";
const TURN_IT = "Turn your phone sideways";
const UNREACHABLE = "Cannot reach the room. Trying again…";
/** src/rooms.ts keeps a person's marks 2 s apart and drops one in between silently: a little more here, for the way there. */
const MARK_GAP_MS = 2_200;
/** A mark this old and never confirmed was refused, not lost with the connection. */
const MARK_LOST_MS = 15_000;
/** A jump at least this long can be undone by anyone ("Go back"); one's own only from a slip of the seek bar this long. */
const GO_BACK_S = 15;
const OWN_GO_BACK_S = 60;
const GO_BACK_MS = 8_000;
/** Someone who only reloads the page is back well before this: they never left. */
const LEFT_MS = 5_000;
/** The room has waited for this viewer this long: offer the lighter stream. */
const OFFER_LOWER_MS = 4_000;
const NOT_STARTED = "The film has not started yet";
const OVER = "The film is over. Go back to see a moment again";
const MARK_LOST = "Your mark did not go through: mark it again";
const UNDO_LATE = "Only a mark from the last few seconds can be taken back";
const VOLUME_STEP = 0.05;
const SONG_WAIT = "You can look up a song once your stream has caught up";
const SONG_UNSTARTED = "You can look up a song once the film has started";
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
const SUBS_TIMED = "Subtitles matched to the film's voices";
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
const HAVE_ENOUGH_DATA = 4;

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
  const captionDoEl = $<HTMLButtonElement>("captionDo");
  const beforeEl = $("before");
  const overEl = $("over");
  const startBtn = $<HTMLButtonElement>("startBtn");
  const hereEl = $("here");
  const hereBtn = $<HTMLButtonElement>("hereBtn");
  const back10 = $<HTMLButtonElement>("back10");
  const fwd10 = $<HTMLButtonElement>("fwd10");
  const seekTip = $("seekTip");
  const undoBtn = $<HTMLButtonElement>("undoBtn");
  const markedChip = $("markedChip");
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
  const retryBtn = $<HTMLButtonElement>("retryBtn");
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
  /** Where the film was when the drag of the seek bar began. */
  let dragFrom = 0;
  /** ±10 s presses adding up: where they started, the sum so far (kept inside the film) and its target, else null. */
  let pendingJump: { from: number; by: number; target: number } | null = null;
  /** A caption that goes by itself is up; what the line rests on comes back after it (restingCaption). */
  let passing = false;
  let captionDo: (() => void) | null = null;
  /** Who paused the film, while it is paused. */
  let pausedBy: RoomPerson | null = null;
  /** Where the film was before the jump on the caption line. */
  let jumpedFrom: number | null = null;
  /** Since when the room has been waiting for this viewer. */
  let holdingSince: number | null = null;
  /** Everyone who was in the film with this viewer, in order of arrival: the end screen names them. */
  const met = new Map<string, RoomPerson>();
  /** People who just dropped out of the list: said once they stay away (leftMs). */
  const leaving = new Map<string, string>();
  /** Those the room was told left: they come back, they do not join. */
  const gone = new Set<string>();
  /** Who left or arrived, for its moment. */
  let newsText: string | null = null;
  /** When this viewer last marked: the server drops another one within MARK_GAP_MS. */
  let markedAt = Number.NEGATIVE_INFINITY;
  /** Until when your own last mark can be taken back; null before your first one. */
  let undoUntil: number | null = null;
  /** The focus was moved with Tab: then Space presses the focused button. After a click it plays and pauses, as it does
   *  anywhere else on the page. */
  let focusByKey = false;
  /** A ping waits for its answer. */
  let pongDue = false;
  /** A mark was sent and the room has not confirmed it yet. */
  let markPending = false;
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
  /** The volume a mute goes back to. */
  let savedVolume = 1;
  /** When this viewer last went silent or loud again: drift is left alone for MUTE_GRACE_MS after. */
  let lastMuteAt = Number.NEGATIVE_INFINITY;
  /** The viewer picked a subtitle track (or Off) themselves: the film's default no longer applies. */
  let subsPicked = false;
  /** The track the C key turns back on. */
  let lastSubs: string | null = null;
  let stillUrl = "";

  const timers = {
    tick: 0,
    ping: 0,
    pong: 0,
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
    stillSoon: 0,
    left: 0,
    news: 0,
    boot: 0,
    reload: 0,
    marking: 0,
    pins: 0,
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
  const urls: PlayerUrls = {
    raw: opts.rawUrl ?? `${base}/media/raw`,
    session: `${base}/media/session`,
    poll: (sid) => `${base}/media/session/${sid}`,
  };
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
          if (info) fillQualities(info);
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
      // Nobody is left without a picture: ask again, rather than leave a black screen until they reload.
      onNoStream: () => {
        clearTimeout(timers.reload);
        timers.reload = window.setTimeout(() => {
          if (joined && !ended && !playerReady) void loadPlayer();
        }, 5000);
      },
    },
    { startTimeoutMs: opts.streamStartMs, retryDelaysMs: opts.streamRetryMs, offlineRetryMs: opts.offlineRetryMs },
  );
  /** Seconds this viewer moved the subtitles by: later when positive. */
  let subsDelay = 0;
  /** What the subtitles last said of themselves: over once they are there. */
  let subsNote = "";
  let subsAsked = 0;
  /** The tracks the server serves matched to the film's voices, as far as this page knows. */
  const timedSubs = new Set<string>();
  // Cues are in movie time; the player's offset puts them on a mid-film stream's clock (retimed in tick()).
  const subs = createSubtitleTrack(
    video,
    (msg, error) => {
      showNote(msg, error);
      subsNote = msg;
    },
    () => player.offset() + subsDelay,
    opts.offlineRetryMs,
  );
  const faces = createPeople(() => selfId);
  const board = createMarkBoard(
    {
      controls: controlsEl,
      line: $("line"),
      pins: $("pins"),
      pinTip: $("pinTip"),
      tip: markedChip,
      tipText: $("markedText"),
      say: $("markedSay"),
      lists: [$("momentList"), $("momentMenu")],
      none: $("momentsNone"),
      count: $("marksCount"),
    },
    {
      duration: () => info?.duration ?? 0,
      said: (t) => subs.said(t - subsDelay),
      go: (t) => {
        setMenu(null);
        const from = roomPosition();
        seekTo(t);
        if (online()) sayJump(`You jumped to ${fmtClock(t)}`, from);
      },
    },
  );
  async function showSubtitles(key: string | null) {
    const mine = ++subsAsked;
    subsDelay = key ? (delays()[delayKey(key)] ?? 0) : 0;
    renderTiming();
    if (!(await subs.show(key && subsUrl(key)))) {
      // The server has none to give: the menu must not name a track that is not there.
      const off = $("subList").querySelector<HTMLInputElement>('input[value=""]');
      if (off) off.checked = true;
      renderPicks();
    } else if (noteEl.textContent === subsNote) noteEl.hidden = true;
    if (mine !== subsAsked) return;
    if (key && subs.timed()) timedSubs.add(key);
    subsDelay = key ? (delays()[delayKey(key)] ?? 0) : 0;
    subs.retime();
    renderTiming();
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
  /**
   * Or the browser has loaded all it wants for now. A file played directly is loaded at the browser's own pace, and
   * paused it stops at 2 or 3 s: waiting there for RESUME_AHEAD_S froze the room at its first second, for good
   * (2026-12-23, every directly played MP4 in Chromium). Its own "enough to play through" is the word then: over a
   * connection slower than the film it comes late, once it has fetched well ahead, and the film then plays on. Never
   * while a seek is in flight: until it lands, readyState still speaks of the old place.
   */
  const enoughAt = (t: number) =>
    bufferedAt(t) ||
    (player.mode() === "direct" && !video.seeking && video.readyState >= HAVE_ENOUGH_DATA && Math.abs(t - player.pos()) < 1);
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
        want.session = await player.requestSession(info, urls, want, () => mine === loadSeq && !ended && !stopped).finally(() => asking--);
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
      body.classList.toggle("is-underway", meantToPlay(room) || expected >= 1);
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
    const out = ranOut();
    if (waitingSince !== null && (out || (framed && enoughAt(at)))) {
      waitingSince = null;
      waitingAt = null;
    }
    // Not while preparing: that never holds the room, and the stream is not at the room's position yet anyway.
    if (!out && canShow(expected) && meantToPlay(room) && !framed && !enoughAt(at)) waitingSince ??= now;
    let status: ReturnType<typeof viewerStatus> = "preparing";
    if (playerReady) status = out ? "ready" : viewerStatus({ available: coverage(expected), expected, waitingSince, now });
    // Seeks keep landing behind a playing room: let it wait (and say so) rather than chase it unseen.
    if (status === "ready" && missedSeeks >= CHASE_LIMIT) status = "stalled";
    reachRoom(status, expected, now);
    if (status !== lastStatus && send({ type: "status", status })) lastStatus = status;
    following = playerReady && status !== "preparing";
    const early = unstarted();
    spinnerEl.hidden = early || (status !== "preparing" && waitingSince === null);
    if (room && playerReady && !dragging) follow(room, status, expected);
    renderBefore(early);
    renderOver();
    renderPlay();
    renderMark();
    renderSong();
    renderTime();
    applyCueLines();
    subs.retime();
    renderResting();
    // Joined with the picture from the lobby still up: it goes once the film shows the room's moment. Its own frame is
    // enough, whatever else the browser says it has: the picture must never stay over a film that plays.
    // Not before the film has started: its own first frame is black.
    if (!stillEl.hidden && !early && following && !video.seeking && video.readyState >= HAVE_CURRENT_DATA) dropStill();
  }

  /** A stream starts mid-film and runs ahead at its own speed: when the room jumps where it will not reach soon, ask
   *  for one at the room's position (the server reuses another viewer's when it covers it). COMPAT alone always runs
   *  from the film's beginning: asking again would give the same one. */
  function reachRoom(status: string, expected: number, now: number) {
    const s = player.session();
    if (asking > 0 || !playerReady || !s || player.mode() === "compat" || status !== "preparing" || !outsideStream(s, expected)) {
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

  /** The picture has run out, and the room is not before it. Its last frame stays: play() would start the film again. */
  const ranOut = () => video.ended && roomPosition() >= player.pos() - 1;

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
    if (ranOut()) {
      setRate(1);
      drift = null;
      missedSeeks = 0;
      return;
    }
    drift = player.pos() - expected;
    const sinceMute = Date.now() - lastMuteAt;
    const a = driftAction(drift, r.playing, sinceMute, video.playbackRate);
    // On the held (paused) room's frame: the chase is over, so this viewer is ready again and the room can go on.
    if (!r.playing && a.kind === "none" && sinceMute >= MUTE_GRACE_MS) missedSeeks = 0;
    if (a.kind === "seek") {
      syncSeekAt = Date.now();
      player.rawSeek(seekTarget(expected, seekLatency, r.playing, info?.duration ?? expected));
      setRate(1);
    } else if (a.kind === "rate") setRate(a.rate);
    else if (sinceMute >= MUTE_GRACE_MS) setRate(1); // right after a mute the speed stays as it is: a change can be seen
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
    if (!joined || !room || !info || offline()) return;
    send(m);
    room = { ...room, ...local, updatedAt: serverNow(), by: info.you, waitingFor: [] };
    if (m.type === "pause") pausedBy = info.you;
    else if (m.type === "play") pausedBy = null;
    tick();
  }

  const online = () => socket?.readyState === WebSocket.OPEN;
  /** Says why nothing happens while the connection is gone. A pause that only stopped this screen undid itself on the
   *  way back, and a mark was lost without a word. */
  function offline() {
    if (online()) return false;
    showNote(OFFLINE_WAIT, false, 4000);
    return true;
  }
  function renderOnline() {
    for (const el of [startBtn, seekEl]) setOff(el, !online());
    renderPlay();
    renderMark();
    renderSong();
  }

  /** Said to be unavailable, never disabled: a press says why, and the focus stays. */
  function setOff(el: HTMLElement, off: boolean) {
    if (off) el.setAttribute("aria-disabled", "true");
    else el.removeAttribute("aria-disabled");
  }

  /** Joined, and the film waits at its first second for somebody to press Play. */
  const unstarted = () => joined && !ended && room !== null && !meantToPlay(room) && roomPosition() < 1;
  function renderBefore(early: boolean) {
    if (beforeEl.hidden !== early) return;
    beforeEl.hidden = !early;
    body.classList.toggle("is-early", early);
    if (!early && document.activeElement === startBtn) playBtn.focus();
  }

  /** Joined, and the film ran to its end (the server stops the room there). */
  const over = () => joined && !ended && info !== null && room !== null && !meantToPlay(room) && roomPosition() >= info.duration - 0.01;
  /** The film's end, on its last frame: who was there, until somebody goes back into the film. */
  function renderOver() {
    const show = over() && !dragging && !pendingJump;
    if (show) $("overWho").textContent = met.size ? `Watched with ${nameList([...met.values()])}` : "";
    if (overEl.hidden !== show) return;
    const focused = overEl.contains(document.activeElement);
    overEl.hidden = !show;
    $("overSay").textContent = show ? "The film is over" : "";
    if (focused && !show) playBtn.focus();
  }

  function togglePlay() {
    if (!room || (joined && offline())) return;
    flushJump(); // the jump pressed just before goes first, so Pause stops where the viewer asked
    if (over()) return showNote(OVER, false, 4000);
    const position = here();
    // On the intent, not the frozen picture: during a hold the room is meant to play, so Space pauses it.
    if (meantToPlay(room)) act({ type: "pause", position }, { playing: false, held: false, position, action: "pause" });
    else act({ type: "play" }, { playing: true, position, action: "play" });
    showControls();
  }

  function seekTo(t: number) {
    if (!info || offline()) return;
    const position = Math.min(Math.max(t, 0), info.duration);
    if (canShow(position)) player.rawSeek(position);
    holdUnlessBuffered(position);
    act({ type: "seek", position }, { position, action: "seek" });
  }

  /** ±10 s: presses in quick succession add up (the seek bar and the chip show the sum at once) and go out as one seek
   *  once they stop for jumpDebounceMs; nothing loads on the way. */
  function jump(by: number) {
    if (!info || !joined || ended || offline()) return;
    // A slip on an arrow, or a double-tap to try it, took everyone past the opening. The seek bar still starts further in.
    if (unstarted()) return showNote(NOT_STARTED, false, 4000);
    if (over() && by > 0 && !pendingJump) return showNote(OVER, false, 4000);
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
   *  stalled), and says so once it has. The page goes by the status it sent, so it never marks into silence. */
  const canMark = () => joined && !ended && lastStatus === "ready" && online() && !unstarted() && !over();
  const markCooling = () => Date.now() < markedAt + (opts.markGapMs ?? MARK_GAP_MS);
  const whyNoMark = () => (unstarted() ? MARK_UNSTARTED : over() ? OVER : MARK_WAIT);
  function mark() {
    if (!joined || ended || offline()) return;
    if (!canMark()) showNote(whyNoMark(), false, 4000);
    else if (!markCooling() && send({ type: "mark", position: player.pos() })) {
      markedAt = Date.now();
      markPending = true;
      ping(); // so a dead connection is found out now, not in ten seconds
      renderMark();
      clearTimeout(timers.marking);
      timers.marking = window.setTimeout(renderMark, opts.markGapMs ?? MARK_GAP_MS);
    }
  }
  /** Only said to be unavailable (aria-disabled, mark() says why): a real `disabled` threw a keyboard user's focus to
   *  the page each time their stream caught its breath. */
  function renderMark() {
    const can = canMark();
    setOff(markBtn, !can || markCooling());
    markBtn.classList.toggle("is-marked", can && markCooling());
    // It answered a press; the button works again.
    if (can && (noteEl.textContent === MARK_WAIT || noteEl.textContent === MARK_UNSTARTED)) noteEl.hidden = true;
    markBtn.title = !online() ? OFFLINE_WAIT : !can ? whyNoMark() : markCooling() ? "Marked" : "Mark this moment (B)";
  }
  /** Takes your last mark back, for as long as its confirmation stays up. */
  function undoMark() {
    if (undoUntil === null) return;
    if (Date.now() >= undoUntil) return showNote(UNDO_LATE, false, 4000);
    if (offline()) return;
    const focused = document.activeElement === undoBtn;
    if (!send({ type: "unmark" })) return;
    undoUntil = Number.NEGATIVE_INFINITY;
    markedAt = Number.NEGATIVE_INFINITY;
    board.hideTip();
    if (focused) markBtn.focus();
    renderMark();
  }

  /** What's this song: gated like Mark by the server, which also drops a second press within 10 s silently. The page
   *  keeps the button disabled until then, so a press never goes unanswered. */
  const songCooling = () => songPressedAt !== null && Date.now() < songPressedAt + (opts.songGapMs ?? SONG_GAP_MS);
  function lookupSong() {
    if (!joined || ended || !info || offline()) return;
    if (!info.songs) showNote(SONG_UNAVAILABLE, false, 4000);
    else if (songPending === null && !songCooling()) {
      // Listening or cooling down: the button's title already says so.
      if (canMark())
        startSong(Math.min(Math.max(player.pos(), 0), info.duration)); // clamped like the server, so its echo matches
      else showNote(unstarted() ? SONG_UNSTARTED : over() ? OVER : SONG_WAIT, false, 4000);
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
    // Only someone else's find is room news for the caption line ("Léa found …"): the card does not say who. The caption
    // reads it out, so the card then keeps quiet, and nobody's controls come up for a friend's question.
    if (m.result === "hit" && !own) showCaption(text);
    songBarEl.setAttribute("aria-live", own ? "polite" : "off");
    if (m.result === "hit" && m.song) {
      showSongBar(m.song);
      if (answersOurs) showControls();
    } else {
      showSongStatus(text, { error: m.result === "unavailable" });
      showControls();
    }
    renderSong();
  }
  /** The button only says it is unavailable (aria-disabled, lookupSong says why): a real disabled would throw a keyboard
   *  user's focus to the page. */
  function renderSong() {
    const waiting = songPending !== null || songCooling();
    const off = !info?.songs || (!waiting && !canMark());
    if (waiting || off) songBtn.setAttribute("aria-disabled", "true");
    else songBtn.removeAttribute("aria-disabled");
    songBtn.title = !info?.songs
      ? SONG_UNAVAILABLE
      : songPending !== null
        ? SONG_LISTENING
        : waiting
          ? SONG_COOLING
          : off
            ? unstarted()
              ? SONG_UNSTARTED
              : over()
                ? OVER
                : SONG_WAIT
            : "What's this song? (S)";
  }

  // ───────────── WebSocket ─────────────
  function send(m: RoomClientMsg) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(m));
    return true;
  }

  function ping() {
    const s = socket;
    if (!send({ type: "ping", t: Date.now() }) || !s || pongDue) return;
    pongDue = true;
    timers.pong = window.setTimeout(() => {
      s.close(); // its own close event may take minutes, and is ignored by then
      lost(s, true);
    }, opts.pongMs ?? PONG_MS);
  }
  function heard() {
    pongDue = false;
    clearTimeout(timers.pong);
  }

  /** The connection is gone: the page says so and keeps trying, unless the room is over. */
  function lost(s: WebSocket, opened: boolean, code?: number) {
    if (socket !== s || ended || stopped) return;
    socket = null;
    lastStatus = null; // nothing sent from here arrives: no mark can count
    clearInterval(timers.ping);
    heard();
    if (code === CLOSE_ENDED) return showEnded();
    reconnectingEl.hidden = false;
    retryBtn.textContent = "Try now";
    if (markPending && Date.now() - markedAt < MARK_LOST_MS) {
      markedAt = Number.NEGATIVE_INFINITY;
      showNote(MARK_LOST, false, 8000);
    }
    markPending = false;
    renderOnline();
    // A refused upgrade looks like any failure from here: info says whether the room is still there.
    if (opened) retry();
    else void askInfo().then((got) => (got === "gone" || got === "expired" ? showEnded(got) : retry()));
  }

  let connectedOnce = false;
  function connect() {
    if (ended || stopped) return;
    const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${base}/ws`);
    socket = s;
    retryBtn.textContent = "Trying…";
    let opened = false;
    s.onopen = () => {
      if (socket !== s) return;
      opened = true;
      // What was added while this page was away was said to nobody here.
      if (connectedOnce) void askInfo().then((got) => typeof got === "object" && got?.subtitles.forEach(addTrack));
      connectedOnce = true;
      attempt = 0;
      if (document.activeElement === retryBtn) (joined ? playBtn : joinBtn).focus();
      reconnectingEl.hidden = true;
      snapshotNext = true;
      lastStatus = null; // the server forgets a status with the connection
      samples = [];
      burst = 1;
      if (joined) send({ type: "joined" }); // a new connection is back in the lobby until it says so
      renderOnline();
      ping();
      clearInterval(timers.ping);
      timers.ping = window.setInterval(ping, PING_EVERY_MS);
    };
    s.onmessage = (e: MessageEvent) => {
      if (socket !== s) return;
      heard();
      onMessage(String(e.data));
    };
    s.onclose = (e: CloseEvent) => lost(s, opened, e.code);
  }

  function retry() {
    if (ended || stopped || socket) return;
    clearTimeout(timers.retry);
    timers.retry = window.setTimeout(connect, opts.retryMs ?? reconnectDelay(attempt++));
  }
  /** The network is back, or somebody would rather not wait. */
  function retryNow() {
    if (socket || !info) return;
    clearTimeout(timers.retry);
    attempt = 0;
    connect();
  }
  retryBtn.addEventListener("click", retryNow, on);
  window.addEventListener("online", retryNow, on);

  /** The room's film; "gone" (404, the room is over) or "expired" (401, this browser's invite no longer opens it):
   *  nothing to reconnect to. null: no answer, or none in time; try again. */
  async function askInfo(): Promise<RoomInfo | "gone" | "expired" | null> {
    try {
      const res = await fetch(`${base}/info`, { signal: AbortSignal.timeout(opts.bootTimeoutMs ?? 8000) });
      if (res.status === 401) return "expired";
      if (res.status === 404) return "gone";
      return res.ok ? ((await res.json()) as RoomInfo) : null;
    } catch {
      return null;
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
    else if (m.type === "viewers") onViewers(m.viewers);
    else if (m.type === "pong") {
      samples = [...samples, { sent: m.t, received: Date.now(), serverNow: m.serverNow }].slice(-PINGS_AT_CONNECT);
      offsetMs = clockOffset(samples);
      if (burst > 0 && burst < PINGS_AT_CONNECT) {
        burst++;
        ping();
      }
    } else if (m.type === "marks") board.set(m.marks);
    else if (m.type === "marked") {
      markPending = false;
      if (noteEl.textContent === MARK_LOST) noteEl.hidden = true;
      showMarked(m.position);
      if (joined) showControls(); // the confirmation sits on the film's line
    } else if (m.type === "unmarked") board.remove(m.position);
    else if (m.type === "song") {
      onSong(m);
      if (controlsUp()) showControls();
    } else if (m.type === "subtitle") {
      addTrack(m.track);
      if (m.by.id !== selfId) sayNews(addedCaption(m.by, m.track.lang));
    } else if (m.type === "subtitleRemoved") dropTrack(m.key);
    else if (m.type === "subtitleTimed") void onTimed(m.key);
    else if (m.type === "ended") showEnded();
  }

  function onViewers(list: RoomViewer[]) {
    const watching = (l: RoomViewer[]) => new Set(l.filter((v) => v.status !== "lobby").map((v) => v.id));
    const inside = watching(list);
    const before = watching(people);
    // News only to someone who was there: on the way in, everybody would be.
    const arrived = before.has(selfId) ? list.filter((v) => inside.has(v.id) && !before.has(v.id) && !leaving.has(v.id)) : [];
    for (const v of people) if (v.status !== "lobby" && v.id !== selfId && !inside.has(v.id)) leaving.set(v.id, v.name);
    for (const id of inside) leaving.delete(id);
    people = list;
    for (const v of list) if (v.id !== selfId && inside.has(v.id)) met.set(v.id, v);
    clearTimeout(timers.left);
    if (leaving.size && joined) {
      timers.left = window.setTimeout(() => {
        for (const id of leaving.keys()) gone.add(id);
        sayNews(leftLine([...leaving.values()]));
        leaving.clear();
      }, opts.leftMs ?? LEFT_MS);
    }
    if (joined && arrived.length) {
      const names = (back: boolean) => arrived.filter((v) => gone.has(v.id) === back).map((v) => v.name);
      sayNews(arrivedLine(names(false), names(true)));
    }
    for (const v of arrived) gone.delete(v.id);
    renderPeople();
    renderResting();
  }

  function sayNews(text: string | null) {
    newsText = text;
    renderQuiet();
    clearTimeout(timers.news);
    timers.news = window.setTimeout(() => {
      newsText = null;
      renderQuiet();
    }, captionMs);
  }

  function onState(m: RoomStateMsg) {
    // The snapshot sent on (re)connect repeats the last action, which is old news; a hold is still going on.
    const fresh = !snapshotNext || m.action === "hold";
    snapshotNext = false;
    const before = room ? roomPosition() : null;
    room = m;
    if (meantToPlay(m)) pausedBy = null;
    else if (m.action === "pause") pausedBy = m.by;
    else if (m.action === "end") pausedBy = null;
    // The door shows the room's moment: a jump while it is paused moves that too.
    if (!joined && fresh && (m.action === "seek" || m.action === "pause")) {
      clearTimeout(timers.stillSoon);
      timers.stillSoon = window.setTimeout(() => void loadStill(), 500);
    }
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
    // Another action's caption shows for its moment; then what explains a still picture comes back (restingCaption).
    const text = fresh ? caption(m, selfId, audioLabel) : null;
    if (text && m.action === "seek") sayJump(text, before);
    else if (text) showCaption(text);
    // A hold, or one's own action, is what the line is about now. Not over a jump's way back: the wait it causes comes
    // at once, and so does the room's word on one's own; the reason for the wait then stands below (renderQuiet).
    else if ((m.action === "hold" || m.by?.id === selfId) && !(goingBack() && (m.action === "hold" || m.action === "seek")))
      passing = false;
    renderQuiet();
    // A pause brings the light back up; a resume while it is up starts the fade again (it stopped while paused).
    if (!m.playing || controlsUp()) showControls();
    tick();
  }

  // ───────────── rendering ─────────────
  type CaptionDo = { label: string; run: () => void };

  /** What the caption line rests on: why the picture stands still, for as long as it does. Look back at the film from
   *  Discord, and the reason is there. */
  function restingCaption(): { text: string; act?: CaptionDo } | null {
    if (!room || !info) return null;
    if (room.held) {
      const { mine } = holdLine(people, room.waitingFor, info.you);
      const now = Date.now();
      holdingSince = mine && joined ? (holdingSince ?? now) : null;
      const late = holdingSince !== null && now - holdingSince >= OFFER_LOWER_MS;
      const { text } = holdLine(people, room.waitingFor, info.you, late);
      const lower = info.qualities.at(-1);
      if (!late || !lower || quality === lower.id || asking > 0) return { text };
      return { text, act: { label: `Try ${lower.label}`, run: () => void loadPlayer(lower.id, { pick: true }) } };
    }
    holdingSince = null;
    return !meantToPlay(room) && pausedBy && pausedBy.id !== selfId ? { text: pausedLine(pausedBy) } : null;
  }

  /** Written only when it changed: the line is a live region. */
  function writeCaption(text: string, act?: CaptionDo) {
    if (captionEl.textContent !== text) captionEl.textContent = text;
    captionDo = act?.run ?? null;
    if (act && captionDoEl.textContent !== act.label) captionDoEl.textContent = act.label;
    if (!act && document.activeElement === captionDoEl) playBtn.focus();
    captionDoEl.hidden = !act;
  }
  function renderResting() {
    if (passing) return;
    jumpedFrom = null;
    const resting = restingCaption();
    writeCaption(resting?.text ?? "", resting?.act);
  }

  /** The caption offers the way back from a jump. */
  const goingBack = () => passing && jumpedFrom !== null;

  /** A caption that goes by itself. */
  function showCaption(text: string, act?: CaptionDo, ms = captionMs) {
    clearTimeout(timers.caption);
    passing = true;
    writeCaption(text, act);
    timers.caption = window.setTimeout(() => {
      passing = false;
      renderResting();
      renderQuiet();
    }, ms);
  }

  /** A jump moves everyone, and may be a slip: anyone can take the room back to where it was. Jumps in a row count as
   *  one, back to before the first. */
  function sayJump(text: string, before: number | null, least = GO_BACK_S) {
    const from = goingBack() ? jumpedFrom : before;
    if (from === null || Math.abs(roomPosition() - from) < least) {
      showCaption(text);
      return;
    }
    jumpedFrom = from;
    const back = () => {
      passing = false;
      jumpedFrom = null;
      seekTo(from);
      renderResting();
      renderQuiet();
    };
    showCaption(text, { label: "Go back", run: back }, opts.goBackMs ?? GO_BACK_MS);
  }
  captionDoEl.addEventListener("click", () => captionDo?.(), on);

  /** A mark drops its pin on the film's line, with the confirmation beside it for captionMs, rather than a pill over the
   *  picture (on a phone held sideways that landed on someone's face), and pops the button's flag. */
  function showMarked(position: number) {
    clearTimeout(timers.marked);
    board.add(position);
    const stays = captionMs * 2; // longer than other words: Undo is in it
    timers.marked = window.setTimeout(hideMarked, stays);
    undoUntil = Date.now() + stays;
    clearTimeout(timers.markPop);
    markBtn.classList.remove("is-marked");
    void markBtn.offsetWidth;
    markBtn.classList.add("is-marked");
    timers.markPop = window.setTimeout(() => markBtn.classList.remove("is-marked"), 700);
  }

  function hideMarked() {
    if (document.activeElement === undoBtn) markBtn.focus();
    board.hideTip();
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
    if (songBarEl.contains(document.activeElement)) songBtn.focus();
    songBarEl.hidden = true;
    songBarEl.classList.remove("is-status", "is-listening", "is-error");
    songBarEl.replaceChildren();
    controlsEl.classList.remove("has-song");
  }

  function scheduleSongBarHide(ms: number) {
    clearTimeout(timers.songBar);
    timers.songBar = window.setTimeout(() => {
      if (songBarEl.matches(":hover") || songBarEl.contains(document.activeElement)) {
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
        const comma = document.createElement("span");
        comma.className = "comma";
        comma.textContent = ", ";
        sr.append(comma, statusLabel(v.status));
        li.append(faces.face(v), name, sr);
        return li;
      }),
    );
    // Past a few people the names would push the title out: faces only, and the names on the button over them.
    avatarsEl.classList.toggle("is-many", people.length > 4);
    hereBtn.title = people.map((v) => (v.id === selfId ? "You" : shortName(v.name))).join(", ");
    hereBtn.setAttribute("aria-label", `Who is in the room (${people.length})`);
    renderQuiet();
    $("joinWho").textContent = hereLine(people, selfId);
    $("beforeWho").textContent = hereLine(people, selfId);
    if (info) joinBtn.textContent = joinLabel(people, selfId);
  }
  /** The small line under the caption: who came and went, what the room waits for while the caption still offers the way
   *  back from a jump, who is catching up. */
  function renderQuiet() {
    // Nobody ready yet: the hold caption already names every one of them.
    const named = room?.held && !people.some((v) => v.status === "stalled");
    const wait = room?.held && info && goingBack() ? holdLine(people, room.waitingFor, info.you).text : null;
    const slow = named ? null : catchingUp(people, selfId);
    const text = newsText ?? wait ?? slow ?? "";
    if (catchingEl.textContent !== text) catchingEl.textContent = text;
    // Goes with the controls: a friend still loading is no reason to keep words over the film.
    catchingEl.classList.toggle("is-slow", text !== "" && text === slow);
  }

  /** Where the names have no room, the faces open into a list of them. */
  function setHere(open: boolean) {
    hereEl.classList.toggle("is-open", open);
    hereBtn.setAttribute("aria-expanded", String(open));
    if (open) showControls();
  }
  hereBtn.addEventListener("click", () => setHere(!hereEl.classList.contains("is-open")), on);

  function renderPlay() {
    const playing = meantToPlay(room);
    playBtn.classList.toggle("is-playing", playing);
    playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
    playBtn.title = !online() ? OFFLINE_WAIT : over() ? OVER : playing ? "Pause, for everyone (Space)" : "Play, for everyone (Space)";
    setOff(playBtn, !online() || over());
    setOff(back10, !online() || unstarted());
    setOff(fwd10, !online() || unstarted() || over());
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

  /** Silent either way: muted (iOS, or the autoplay fallback), or too low to hear (the mute button elsewhere). */
  const isMuted = () => video.muted || video.volume <= SILENT;
  /** 0 is silence, by the volume where it can be set (see SILENT), else by `muted` (iOS Safari: `volume` is read-only). */
  function setVolume(v: number) {
    video.volume = Math.max(v, SILENT);
    video.muted = v === 0 && video.volume > SILENT;
  }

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
    // Keep them while the mouse rests on them, a mark can be taken back, or the list of people is open. Keyboard focus
    // does not hold them: it stays where it is under the faded controls (room.css), and any key brings them back.
    const undoable = markedChip.classList.contains("is-on");
    if (topEl.matches(":hover") || controlsEl.matches(":hover") || undoable || hereEl.classList.contains("is-open")) {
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
    // The pins stand on the line. Not counted on a phone held sideways: above them the lines would be in
    // the middle of the picture.
    const pinsTop = shortQ?.matches ? undefined : $("pins").firstElementChild?.getBoundingClientRect().top;
    const covered = film.bottom - Math.min($("line").getBoundingClientRect().top, pinsTop ?? film.bottom);
    const size = CUE_SIZES[video.dataset.cues ?? ""] ?? 1;
    for (const track of Array.from(video.textTracks ?? [])) {
      if (track.mode !== "showing") continue;
      let onScreen = false;
      for (const cue of Array.from(track.cues ?? [])) {
        if (cue.endTime < video.currentTime || cue.startTime > video.currentTime + CUE_AHEAD_S) continue;
        if (!("line" in cue)) continue;
        const c = cue as VTTCue;
        // Only on a change: this runs every tick, and each write makes the browser lay the cue out again.
        const line = up ? lineAbove(covered, film.height, c.text.split("\n").length, size) : "auto";
        if (c.line === line) continue;
        c.line = line;
        onScreen ||= cue.startTime <= video.currentTime;
      }
      // Chromium lays a cue out when it comes up and never again: without this, a line already on screen stayed behind
      // the controls that came up over it, for a whole pause.
      if (onScreen) {
        track.mode = "hidden";
        track.mode = "showing";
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
      if (e.pointerType === "mouse" || !joined || (e.target as HTMLElement).closest?.("button")) return;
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

  // With a mouse, a double-click does what it does in every player. A single one does nothing: it would pause everyone.
  let lastPointer = "";
  stage.addEventListener(
    "pointerdown",
    (e) => {
      lastPointer = e.pointerType;
    },
    on,
  );
  stage.addEventListener(
    "dblclick",
    (e) => {
      if (joined && !ended && lastPointer === "mouse" && !(e.target as HTMLElement).closest?.("button")) toggleFullscreen();
    },
    on,
  );

  // ───────────── controls ─────────────
  playBtn.addEventListener("click", togglePlay, on);
  startBtn.addEventListener("click", togglePlay, on);
  back10.addEventListener("click", () => jump(-JUMP_S), on);
  fwd10.addEventListener("click", () => jump(JUMP_S), on);
  markBtn.addEventListener("click", mark, on);
  undoBtn.addEventListener("click", undoMark, on);
  songBtn.addEventListener("click", lookupSong, on);

  // Dragging previews on this screen only; the room moves when the thumb is let go.
  seekEl.addEventListener(
    "input",
    () => {
      const t = Number(seekEl.value);
      if (offline()) {
        renderTime(); // the thumb goes back: the room would not hear of it
        return;
      }
      if (!dragging) dragFrom = roomPosition();
      dragging = true;
      cancelJump(); // the thumb decides now
      if (canShow(t)) player.rawSeek(t);
      renderTime(t);
      showSeekTip(t);
      showControls();
    },
    on,
  );
  seekEl.addEventListener(
    "change",
    () => {
      hideSeekTip();
      if (!dragging) return;
      dragging = false;
      const t = Number(seekEl.value);
      seekTo(t);
      // The one action that can throw everybody far off with a slip of the thumb.
      if (online()) sayOwnJump(t);
    },
    on,
  );
  function sayOwnJump(t: number) {
    if (Math.abs(t - dragFrom) >= OWN_GO_BACK_S) sayJump(`You jumped to ${fmtClock(t)}`, dragFrom, OWN_GO_BACK_S);
  }
  /** The moment under the pointer, before a press moves everyone there. */
  function showSeekTip(t: number) {
    seekTip.style.setProperty("--at", (t / (info?.duration || 1)).toFixed(5));
    seekTip.textContent = fmtClock(t);
    seekTip.classList.add("is-on");
  }
  function hideSeekTip() {
    seekTip.classList.remove("is-on");
  }
  seekEl.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType !== "mouse" || !info || dragging) return;
      const box = seekEl.getBoundingClientRect();
      const knob = Number.parseFloat(getComputedStyle(seekEl).getPropertyValue("--knob")) || 0;
      const share = (e.clientX - box.left - knob / 2) / (box.width - knob || 1);
      showSeekTip(Math.min(1, Math.max(0, share)) * info.duration);
    },
    on,
  );
  // Used with the mouse or a finger, a slider lets go of the keys: the arrows mean what the help says again. Reached with
  // Tab, it keeps them. A moment later, once the slider has said where it stopped (`change`).
  for (const el of [seekEl, volumeEl]) {
    el.addEventListener(
      "pointerdown",
      () => window.addEventListener("pointerup", () => setTimeout(() => el.blur()), { once: true, signal: life.signal }),
      on,
    );
  }
  for (const ev of ["pointerleave", "pointercancel", "blur"]) seekEl.addEventListener(ev, hideSeekTip, on);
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

  /** Unmuting also clears the autoplay fallback's `muted`. */
  function toggleMute() {
    lastMuteAt = Date.now();
    if (isMuted()) {
      setVolume(savedVolume > 0 ? savedVolume : 0.5);
    } else {
      savedVolume = video.volume;
      setVolume(0);
    }
    // volumechange renders too; this keeps the button right where the event is late or missing.
    wasMuted = isMuted();
    renderMute();
  }
  muteBtn.addEventListener("click", toggleMute, on);
  /** ↑ and ↓. Where the slider has no room, the note says how loud it is. */
  function nudgeVolume(by: number) {
    const from = isMuted() ? 0 : video.volume;
    volumeEl.value = String(Math.min(1, Math.max(0, Math.round((from + by) * 20) / 20)));
    volumeEl.dispatchEvent(new Event("input"));
    if (getComputedStyle(volumeEl).display === "none") showNote(`Volume ${Math.round(Number(volumeEl.value) * 100)} %`, false, 1200);
  }
  volumeEl.addEventListener(
    "input",
    () => {
      const v = Number(volumeEl.value);
      setVolume(v);
      if (v > 0) savedVolume = v;
      try {
        localStorage.setItem(VOLUME_KEY, String(v));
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
    if (v >= 0 && v <= 1) setVolume(v);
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
  function lockLandscape(refused = () => {}) {
    const o = orientation();
    if (!o?.lock) return refused();
    try {
      void Promise.resolve(o.lock("landscape")).catch(refused);
    } catch {
      refused(); // no orientation lock here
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
  function goLandscape(refused = () => {}) {
    if (document.fullscreenElement || !docFs()) {
      lockLandscape(refused);
      return;
    }
    try {
      void Promise.resolve(document.documentElement.requestFullscreen()).then(() => lockLandscape(refused), refused);
    } catch {
      refused(); // refused synchronously: the page stays as it is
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
      // The phone will not turn the page by itself: its owner can.
      if (docFs()) goLandscape(() => portraitQ?.matches && showNote(TURN_IT, false, 5000));
      else videoFs()?.call(video);
    },
    on,
  );
  for (const q of [coarseQ, portraitQ]) q?.addEventListener?.("change", renderRotate, on);
  window.addEventListener("orientationchange", renderRotate, on);
  window.addEventListener(
    "resize",
    () => {
      renderRotate();
      setHere(false);
      // How many pins fit beside each other depends on the line's width.
      clearTimeout(timers.pins);
      timers.pins = window.setTimeout(board.render, 200);
    },
    on,
  );

  /** What a finger can do here is written nowhere on the page: said once, on this device. */
  function sayGestures() {
    if (!coarseQ?.matches) return;
    try {
      if (localStorage.getItem(HINTED_KEY)) return;
      localStorage.setItem(HINTED_KEY, "1");
    } catch {
      return; // storage blocked: every visit would say it again
    }
    if (noteEl.hidden) showNote(stackedQ?.matches ? GESTURES_STACKED : GESTURES, false, 9000);
  }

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
    $("subsBtn").classList.toggle("is-on", !!sub);
    $("cueSizes").hidden = !sub;
    $("subsTiming").hidden = !sub;
    $("qualityBtn").classList.toggle("is-on", quality !== null);
    // Where there is no room for the words, the name still has them.
    for (const b of menuParts) {
      const now = b.querySelector("b")?.textContent;
      b.setAttribute("aria-label", `${b.querySelector(".word")?.textContent}${now ? ` ${now}` : ""}`);
    }
  }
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
  /** The Quality list. A film without lower qualities gets its stand-in where the original does not play. */
  function fillQualities(m: RoomInfo) {
    if (m.standIn && m.qualities.length === 0 && !originalPlays(m)) m.qualities = [m.standIn];
    $("qualityBtn").hidden = m.qualities.length === 0;
    $("stutter").hidden = m.qualities.length === 0;
    qualityList.replaceChildren(
      choice("quality", ORIGINAL, qualityChoice("Original", m.mbps), quality === null),
      ...m.qualities.map((q) => choice("quality", q.id, qualityChoice(q.label, q.mbps), q.id === quality)),
    );
    renderOriginal();
  }
  function fillMenu(m: RoomInfo) {
    // Nothing to choose from: no button (one audio track plays anyway).
    $("audioBtn").hidden = m.audio.length < 2;
    fillQualities(m);
    quality = savedQuality(m);
    renderQuality();
    const def = m.audio.find((a) => a.default) ?? m.audio[0];
    audioIdx = def?.index ?? null;
    $("audioList").replaceChildren(...m.audio.map((a) => choice("audio", String(a.index), audioChoice(a), a.index === audioIdx)));
    const subsOn = subsPicked ? undefined : (subtitleIn(m.subtitles, savedSubs())?.key ?? defaultSubtitle(m));
    fillSubs(m, subsOn);
    $("findSubs").hidden = !m.findSubtitles;
    if (subsOn) {
      lastSubs = subsOn;
      void showSubtitles(subsOn);
    }
    setCueSize(savedCueSize());
    renderPicks();
  }

  function fillSubs(m: RoomInfo, on: string | undefined) {
    const names = subtitleChoices(m.subtitles);
    $("subList").replaceChildren(
      choice("subs", "", "Off", !on),
      ...m.subtitles.map((s, i) => {
        const row = choice("subs", s.key, names[i] ?? "", s.key === on);
        return s.kind === "download" ? withRemove(row, s, names[i] ?? "") : row;
      }),
    );
  }
  /** A downloaded track can be taken out again: the first try is not always in time with the film. */
  function withRemove(row: HTMLElement, s: SubtitleTrack, name: string) {
    const line = document.createElement("div");
    line.className = "choice-line";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "choice-remove";
    b.setAttribute("aria-label", `Remove ${name}`);
    b.title = "Remove for everyone";
    const x = svgEl("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
    x.append(svgEl("path", { d: "M7 7l10 10M17 7L7 17" }));
    b.append(x);
    b.addEventListener("click", () => void removeSubs(s));
    line.append(row, b);
    return line;
  }

  // ── subtitles from OpenSubtitles ──
  const finder = createSubtitleFinder(
    { lang: $<HTMLSelectElement>("findLang"), list: $("foundList"), say: $("findSay") },
    {
      url: `${base}/subtitles`,
      added: (t) => {
        addTrack(t);
        turnOn(t.key);
        pickSubs(t.key);
        renderPicks();
        setFinding(false);
        $("subList").querySelector<HTMLInputElement>("input:checked")?.focus();
      },
    },
  );
  /** The Subtitles menu shows its list, or the search. */
  function setFinding(finding: boolean) {
    $("subsMain").hidden = finding;
    $("subsFind").hidden = !finding;
    if (finding) finder.open(searchLanguage([savedSubs(), ...navigator.languages]));
    else finder.close();
  }
  $("findSubs").addEventListener(
    "click",
    () => {
      setFinding(true);
      $("findLang").focus();
    },
    on,
  );
  $("findBack").addEventListener(
    "click",
    () => {
      setFinding(false);
      $("findSubs").focus();
    },
    on,
  );
  /** A track that was not there when the page opened: in the menu, and what is on stays on. */
  function addTrack(t: SubtitleTrack) {
    if (!info || info.subtitles.some((s) => s.key === t.key)) return;
    info.subtitles = [...info.subtitles, t];
    const list = $("subList");
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLInputElement).value : null;
    fillSubs(info, list.querySelector<HTMLInputElement>("input:checked")?.value);
    if (focused !== null) [...list.querySelectorAll<HTMLInputElement>("input")].find((r) => r.value === focused)?.focus();
  }

  const subsOnNow = () => $("subList").querySelector<HTMLInputElement>("input:checked")?.value ?? "";
  /** Out of the menu, unless this viewer is reading it: theirs stays until they change. */
  function dropTrack(key: string) {
    if (!info || subsOnNow() === key) return;
    info.subtitles = info.subtitles.filter((s) => s.key !== key);
    if (lastSubs === key) lastSubs = null;
    const inside = $("subList").contains(document.activeElement);
    fillSubs(info, subsOnNow());
    // The focused row may be the one that went.
    if (inside) $("subList").querySelector<HTMLInputElement>("input:checked")?.focus();
  }
  async function removeSubs(t: SubtitleTrack) {
    const wasOn = subsOnNow() === t.key;
    const res = await fetch(`${base}/subtitles/${encodeURIComponent(t.key)}`, { method: "DELETE" }).catch(() => null);
    // 404: someone was faster, it is gone all the same.
    if (!res?.ok && res?.status !== 404) return showNote("The subtitles could not be removed, try again", true);
    if (wasOn) {
      turnOn("");
      void showSubtitles(null);
    }
    dropTrack(t.key);
    renderPicks();
    showCaption(`${languageName(t.lang)} subtitles removed`, { label: "Undo", run: () => void bringBack(t, wasOn) }, UNDO_REMOVE_MS);
  }
  async function bringBack(t: SubtitleTrack, on: boolean) {
    const res = await fetch(`${base}/subtitles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileId: Number(t.key.slice(1)) }),
    }).catch(() => null);
    if (!res?.ok) return showNote("The subtitles could not be brought back, find them again in the Subtitles menu", true);
    addTrack(t);
    if (on) {
      turnOn(t.key);
      pickSubs(t.key);
    }
    renderPicks();
    showCaption(`${languageName(t.lang)} subtitles are back`);
  }
  /** Checks that row of the menu. */
  function turnOn(key: string) {
    for (const r of $("subList").querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === key;
  }

  function delays(): Record<string, number> {
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(SUBS_DELAY_KEY) ?? "{}");
      return Object.fromEntries(Object.entries(kept ?? {}).filter(([, v]) => Number.isFinite(v)));
    } catch {
      return {}; // storage blocked, or not ours
    }
  }
  function renderTiming() {
    $("timingNow").textContent = timingText(subsDelay, subs.timed());
  }
  /** A file matched to the film since has other times: what this viewer moved it by before no longer holds. */
  const delayKey = (key: string) => (timedSubs.has(key) ? `${key} timed` : key);
  /** The server matched a track to the film's voices: whoever reads it gets its lines at their new times. */
  async function onTimed(key: string) {
    if (subsOnNow() !== key) return;
    await showSubtitles(key);
    if (subs.timed()) sayNews(SUBS_TIMED);
  }
  /** The line on screen moves at once (tick() retimes the track). */
  function moveSubs(by: number) {
    const key = $("subList").querySelector<HTMLInputElement>("input:checked")?.value;
    if (!key) return;
    subsDelay += by;
    renderTiming();
    subs.retime();
    board.render();
    if (!key.startsWith("d")) return; // the film's own tracks share their names with other films'
    const { [delayKey(key)]: _, ...rest } = delays();
    try {
      // The last 50 are plenty.
      localStorage.setItem(
        SUBS_DELAY_KEY,
        JSON.stringify(Object.fromEntries([...Object.entries(rest), [delayKey(key), subsDelay]].slice(-50))),
      );
    } catch {
      // Storage blocked (private mode): the timing just is not remembered.
    }
  }
  $("subsEarlier").addEventListener("click", () => moveSubs(-SUBS_DELAY_STEP), on);
  $("subsLater").addEventListener("click", () => moveSubs(SUBS_DELAY_STEP), on);

  function savedCueSize(): string {
    try {
      return localStorage.getItem(CUE_SIZE_KEY) ?? "medium";
    } catch {
      return "medium"; // storage blocked
    }
  }
  function setCueSize(size: string) {
    const known = size in CUE_SIZES ? size : "medium";
    video.dataset.cues = known;
    for (const r of $("cueSizes").querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === known;
    applyCueLines();
  }

  /** The server's default (English for a film in neither English nor French), if this film's list has it. */
  const defaultSubtitle = (m: RoomInfo) => m.subtitles.find((s) => s.key === m.defaultSubtitle)?.key;
  /** The language this viewer read last time. */
  function savedSubs(): string | null {
    try {
      return localStorage.getItem(SUBS_KEY);
    } catch {
      return null; // storage blocked
    }
  }
  /** This viewer's own choice of track (null: Off), remembered by its language for the next film. Off is not: the
   *  film's own default must still come on for a film in a language they do not speak. */
  function pickSubs(key: string | null) {
    subsPicked = true;
    if (key) lastSubs = key;
    const lang = info?.subtitles.find((s) => s.key === key)?.lang ?? null;
    try {
      if (lang) localStorage.setItem(SUBS_KEY, lang);
      else localStorage.removeItem(SUBS_KEY);
    } catch {
      // Storage blocked (private mode): the choice just is not remembered.
    }
    void showSubtitles(key);
  }
  /** C: off, or back to the track they had, their language, or the first there is. */
  function toggleSubs() {
    if (!info) return;
    if (!info.subtitles.length) {
      const more = info.findSubtitles ? ": look for some in the Subtitles menu" : "";
      return showNote(`This film has no subtitles${more}`, false, 3000);
    }
    const radios = [...$("subList").querySelectorAll<HTMLInputElement>("input")];
    const isOn = radios.some((r) => r.checked && r.value);
    const next = isOn ? "" : (lastSubs ?? subtitleIn(info.subtitles, savedSubs())?.key ?? info.subtitles[0]?.key ?? "");
    for (const r of radios) r.checked = r.value === next;
    pickSubs(next || null);
    renderPicks();
    showNote(`Subtitles: ${$("subsNow").textContent}`, false, 1500);
  }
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
    const label = out ? ORIGINAL_UNPLAYABLE : qualityChoice("Original", info.mbps);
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
        if (!ownAudio.checked && offline()) {
          for (const r of $("audioList").querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === String(audioIdx);
          return;
        }
        // Following: the pick is the room's (the echo is a no-op here). Own pick: nobody else hears about it.
        if (!ownAudio.checked) send({ type: "audio", index });
        setAudio(index);
      } else if (input.name === "quality") {
        const q = input.value === ORIGINAL ? null : (info?.qualities.find((o) => o.id === input.value)?.id ?? null);
        clearTimeout(timers.quality); // the viewer's own choice wins over a pending retry
        noteEl.hidden = true; // what the last one was answered is over
        if (joined) void loadPlayer(q, { pick: true });
        else {
          quality = q;
          rememberQuality(q);
        }
      } else if (input.name === "subs") pickSubs(input.value || null);
      else if (input.name === "cue-size") {
        setCueSize(input.value);
        try {
          localStorage.setItem(CUE_SIZE_KEY, input.value);
        } catch {
          // Storage blocked (private mode): the size just is not remembered.
        }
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
    setFinding(false);
    for (const b of menuParts) b.setAttribute("aria-expanded", String(b === from));
    for (const box of menuEl.querySelectorAll<HTMLElement>("fieldset")) box.hidden = box.dataset.part !== from?.dataset.part;
    showControls();
    if (!from) return;
    menuEl.setAttribute("aria-label", from.querySelector(".word")?.textContent ?? "");
    menuEl.style.setProperty("--menu-right", `${Math.max(16, window.innerWidth - from.getBoundingClientRect().right)}px`);
    menuEl.querySelector<HTMLElement>("fieldset:not([hidden]) :is(input:checked, button)")?.focus();
  }
  // Tab past either end of the panel closes it and goes back to its button: the controls it covers must not take the
  // focus unseen. (The radios of one list are a single stop, as in any form.)
  menuEl.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Tab" || !menuFrom) return;
      const all = [...menuEl.querySelectorAll<HTMLElement>(":is(input, button, select)")].filter((el) => !el.closest("[hidden]"));
      const stops = all.filter((el) => !(el instanceof HTMLInputElement && el.type === "radio") || el.checked);
      const at = stops.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey ? at > 0 : at < stops.length - 1) return;
      e.preventDefault();
      const back = menuFrom;
      setMenu(null);
      back.focus();
    },
    on,
  );
  for (const b of menuParts) b.addEventListener("click", () => setMenu(menuFrom === b ? null : b), on);
  document.addEventListener(
    "pointerdown",
    (e) => {
      const t = e.target as Node;
      focusByKey = false;
      if (menuFrom && !menuEl.contains(t) && !menuFrom.contains(t)) setMenu(null);
      if (!hereEl.contains(t)) setHere(false);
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
  for (const id of ["helpBtn", "howBtn"]) $(id).addEventListener("click", () => setHelp(true), on);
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
      // Tab only: a shortcut lit a lasting ring on a button nobody had gone to.
      if (e.key === "Tab") {
        body.classList.remove("no-keys");
        focusByKey = true;
      }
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
        } else setHere(false);
        return;
      }
      // The menu's radios keep their keys, the sliders their arrows; a button reached with Tab keeps Space and Enter.
      if (ownsKey(e.target, e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) {
        const onFilm = joined && helpEl.hidden && !menuEl.contains(e.target);
        if (e.key === "Enter" || focusByKey || !onFilm) return;
        // Left on a button by a click: Space is still Play / Pause. It pressed the button again (out of full screen, a
        // second mark) while the film played on. Blurred, so the key's release presses nothing either (Firefox).
        e.target.blur();
      }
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
      } else if (key === "z") undoMark();
      else if (key === "c") {
        if (!e.repeat) toggleSubs();
      } else if (e.key === "ArrowUp") nudgeVolume(VOLUME_STEP);
      else if (e.key === "ArrowDown") nudgeVolume(-VOLUME_STEP);
      else if (key === "s") {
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
    renderBefore(unstarted());
    (beforeEl.hidden ? playBtn : startBtn).focus();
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
    sayGestures();
  }
  joinBtn.addEventListener(
    "click",
    () => {
      if (info) join();
      else void enter(); // the room did not answer: "Try again"
    },
    on,
  );

  /** The film's last picture, small and dimmed, behind the end screen. */
  function keepLastFrame() {
    const canvas = $<HTMLCanvasElement>("endedFrame");
    if (!video.videoWidth || video.readyState < HAVE_CURRENT_DATA) return;
    try {
      canvas.width = 960;
      canvas.height = Math.round((960 * video.videoHeight) / video.videoWidth);
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.hidden = false;
    } catch {
      // No picture to keep (a protected or foreign source): the end screen stands on black.
    }
  }

  /** "gone": the room is over. "expired": it may not be, but this browser's invite no longer opens it. */
  function showEnded(why: "gone" | "expired" = "gone") {
    if (ended) return;
    ended = true;
    if (joined && info) {
      keepLastFrame();
      renderNight(
        { film: $("endedFilm"), others: $("endedWith") },
        { title: info.title, year: info.year, others: [...met.values()] },
        faces.face,
      );
    }
    if (why === "expired") {
      $("endedTitle").textContent = "Your invite has expired";
      // Only here: a room that is over leads nowhere, so its end screen has nothing to click.
      const back = document.createElement("a");
      back.id = "endedBack";
      back.className = "primary";
      back.href = base; // without a valid cookie the server sends the guest to effectbot, which lets them back in
      back.textContent = "Get back in";
      endedEl.append(back);
    }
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
    beforeEl.hidden = true;
    hideSongBar();
    rotateBtn.hidden = true;
    unlockOrientation();
    endedEl.hidden = false;
    document.title = `${$("endedTitle").textContent} · limb-rum`;
    // Where the focus was is gone with the page: the reason takes it, and is read out.
    $(why === "expired" ? "endedBack" : "endedTitle").focus();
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
  /** Asks for the room, and again until it answers: a phone waking up, a box restarting. */
  async function enter() {
    clearTimeout(timers.boot);
    const got = await askInfo();
    if (stopped || ended || info) return;
    if (got === "gone" || got === "expired") return showEnded(got);
    if (got) return open(got);
    const say = $("joinStatus");
    say.setAttribute("role", "alert");
    if (say.textContent !== UNREACHABLE) say.textContent = UNREACHABLE;
    joinBtn.textContent = "Try again";
    joinBtn.disabled = false;
    timers.boot = window.setTimeout(() => void enter(), opts.bootRetryMs ?? 5000);
  }

  function open(m: RoomInfo) {
    info = m;
    selfId = m.you.id;
    $("joinStatus").removeAttribute("role");
    document.title = `${m.title} · Watch room`;
    $("title").textContent = m.title;
    $("facts").textContent = filmFacts(m.year, m.duration);
    const bandTitle = document.createElement("b");
    bandTitle.textContent = m.title;
    $("bandTitle").replaceChildren(bandTitle, m.year ? ` ${m.year}` : "");
    setShape(m.video.width, m.video.height);
    seekEl.max = String(m.duration);
    fillMenu(m);
    renderSeek();
    renderOnline();
    joinBtn.textContent = "Join";
    joinBtn.disabled = false;
    joinBtn.focus();
    connect();
    void loadStill();
    timers.still = window.setInterval(() => {
      if (meantToPlay(room)) void loadStill();
    }, STILL_EVERY_MS);
    timers.tick = window.setInterval(tick, TICK_MS);
    tick();
  }

  await enter();
  return { stop };
}
