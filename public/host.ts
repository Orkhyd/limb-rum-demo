// Host lobby page: search the library, start a watch room, copy invite or test links, and end rooms.
// Exported as startHost() so tests can boot it in happy-dom against a fake fetch server.
import type { RoomSummary } from "../src/types.ts";
import { endWarning, libraryCountLabel, roomCardHtml, roomSubLabel, whoLine } from "./host-text.ts";
import { initSearch, type SearchHit } from "./search.ts";
import { initThemeToggle } from "./theme.ts";
import { $, api, copyText, HttpError, postJson, toast } from "./ui.ts";

const POLL_MS = 5000;

type HealthResponse = {
  ok: boolean;
  rooms?: boolean;
  gpu?: boolean;
  songs?: boolean;
  library?: { count: number };
};

export type HostHandle = {
  pick(film: SearchHit): void;
  refresh(): Promise<void>;
  stop(): void;
};

export function startHost(opts: { pollMs?: number } = {}): HostHandle {
  const startEl = $("start");
  const stillEl = $<HTMLImageElement>("still");
  const startBtn = $<HTMLButtonElement>("startBtn");
  const pickedEl = $("picked");
  const statusNote = $("statusNote");
  const lostNote = $("lostNote");
  const roomList = $("roomList");
  const emptyRooms = $("emptyRooms");
  const rescanBtn = $<HTMLButtonElement>("rescanBtn");
  const libCount = $("libCount");
  const themeBtn = $<HTMLButtonElement>("themeBtn");
  const endDialog = $<HTMLDialogElement>("endDialog");

  /** null until limb-rum has answered. */
  let roomsEnabled: boolean | null = null;
  let selected: SearchHit | null = null;
  let starting = false;
  let openRooms: RoomSummary[] = [];
  let seq = 0;
  let stopped = false;
  /** One card per room, made once and kept: a refresh never takes the focus or a half-typed name away. */
  const cards = new Map<string, HTMLElement>();

  const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), { error: true });

  initThemeToggle(themeBtn, document.documentElement, localStorage, () => {});

  const roomOf = (film: SearchHit | null) => (film ? openRooms.find((r) => r.movieId === film.id) : undefined);

  function renderStartControls() {
    const existing = roomOf(selected);
    startBtn.disabled = !roomsEnabled || !selected || starting;
    startBtn.textContent = starting ? "Starting…" : existing ? "Go to its room" : "Start room";
    startBtn.title =
      roomsEnabled === null
        ? "Waiting for limb-rum to answer"
        : !roomsEnabled
          ? "Watch rooms need ROOM_TICKET_SECRET"
          : !selected
            ? "Search and pick a movie first"
            : existing
              ? "Shows the room of this film, below"
              : "Open a watch room for this film";
    pickedEl.textContent = existing ? "This film already has an open room." : "";
  }

  let pictureOf: string | null = null;
  /** The picked film's own picture in the logo's corners, as at its room's door. None (a file that cannot be read):
   *  the corners stay empty. */
  async function showPicture(id: string | null) {
    if (id === pictureOf) return;
    pictureOf = id;
    startEl.classList.remove("has-still");
    if (!id) return;
    const picture = await fetch(`/api/movies/${encodeURIComponent(id)}/still`)
      .then((res) => (res.ok ? res.blob() : null))
      .catch(() => null);
    if (!picture || stopped || pictureOf !== id) return;
    URL.revokeObjectURL(stillEl.src);
    stillEl.src = URL.createObjectURL(picture);
    startEl.classList.add("has-still");
  }

  function select(hit: SearchHit | null) {
    selected = hit;
    renderStartControls();
    void showPicture(hit?.id ?? null);
  }

  function cardOf(room: RoomSummary, now: number): HTMLElement {
    const made = cards.get(room.id);
    if (made) return made;
    const box = document.createElement("template");
    box.innerHTML = roomCardHtml(room, now).trim();
    const card = box.content.firstElementChild as HTMLElement;
    cards.set(room.id, card);
    return card;
  }

  function renderRooms() {
    emptyRooms.hidden = openRooms.length > 0;
    const now = Date.now();
    for (const [id, card] of cards) {
      if (openRooms.some((r) => r.id === id)) continue;
      const focused = card.contains(document.activeElement);
      card.remove();
      cards.delete(id);
      if (focused) $("roomsTitle").focus();
    }
    openRooms.forEach((room, i) => {
      const card = cardOf(room, now);
      // The only parts of a card that change.
      for (const [line, text] of [
        [".room-who", whoLine(room.viewers)],
        [".room-sub", roomSubLabel(room, now)],
      ] as const) {
        const el = card.querySelector(line);
        if (el && el.textContent !== text) el.textContent = text;
      }
      if (roomList.children[i] !== card) roomList.insertBefore(card, roomList.children[i] ?? null);
    });
    renderStartControls();
  }

  /** What comes next once a room is open: its invite, one press away. */
  function goToRoom(id: string) {
    const copy = cards.get(id)?.querySelector<HTMLButtonElement>('[data-action="copy-invite"]');
    copy?.focus();
    copy?.scrollIntoView?.({ block: "nearest" });
  }

  /** limb-rum does not answer: said once, on the page, until it does (a toast every 5 seconds said nothing more). */
  function setLost(lost: boolean) {
    if (lostNote.hidden === lost) lostNote.hidden = !lost;
  }

  async function refreshHealth() {
    try {
      const h = await api<HealthResponse>("/api/health");
      if (stopped) return;
      setLost(false);
      roomsEnabled = h.rooms === true;
      if (h.library) libCount.textContent = libraryCountLabel(h.library.count);
      statusNote.hidden = roomsEnabled;
      renderStartControls();
      if (roomsEnabled) await refreshRooms();
    } catch {
      if (!stopped) setLost(true);
    }
  }

  async function refreshRooms() {
    if (!roomsEnabled || stopped) return;
    const token = ++seq;
    try {
      const list = await api<RoomSummary[]>("/api/rooms");
      if (stopped || token !== seq) return;
      setLost(false);
      openRooms = list;
      renderRooms();
    } catch {
      if (!stopped && token === seq) setLost(true);
    }
  }

  const search = initSearch({
    onPick(hit) {
      select(hit);
      if (!startBtn.disabled) startBtn.focus();
    },
    // Another title is being typed: the film picked before is no longer what the field says.
    onEdit() {
      if (selected) select(null);
    },
    onRescanned() {
      void refreshHealth();
    },
  });

  startBtn.addEventListener("click", async () => {
    const movie = selected;
    if (!movie || !roomsEnabled || starting) return;
    const existing = roomOf(movie);
    if (existing) {
      goToRoom(existing.id);
      return;
    }
    starting = true;
    renderStartControls();
    try {
      const room = await postJson<RoomSummary>("/api/rooms", { movieId: movie.id });
      if (stopped) return;
      select(null);
      search.clear();
      seq++;
      openRooms = [room, ...openRooms.filter((r) => r.id !== room.id)];
      renderRooms();
      toast(`Room open for ${room.title}: send its invite`);
      goToRoom(room.id);
    } catch (e) {
      fail(e);
    } finally {
      starting = false;
      renderStartControls();
    }
  });

  rescanBtn.addEventListener("click", async () => {
    rescanBtn.disabled = true;
    rescanBtn.textContent = "Scanning…";
    try {
      const stats = await api<{ count: number }>("/api/rescan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (stopped) return;
      libCount.textContent = libraryCountLabel(stats.count);
      toast(`Library scanned: ${libraryCountLabel(stats.count)}`);
    } catch (e) {
      fail(e);
    } finally {
      rescanBtn.disabled = false;
      rescanBtn.textContent = "Rescan library";
    }
  });

  const cardAt = (target: EventTarget | null) => (target as HTMLElement).closest<HTMLElement>("[data-room-id]");
  const testName = (card: HTMLElement) => card.querySelector<HTMLInputElement>('[data-role="test-name"]')?.value.trim() ?? "";

  roomList.addEventListener("input", (e) => {
    const card = cardAt(e.target);
    if (!card) return;
    const empty = testName(card) === "";
    for (const btn of card.querySelectorAll<HTMLButtonElement>('[data-action="copy-test"], [data-action="open-test"]')) {
      btn.disabled = empty;
    }
  });

  roomList.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('[data-role="test-name"]');
    const copyBtn = cardAt(e.target)?.querySelector<HTMLButtonElement>('[data-action="copy-test"]');
    if (input && copyBtn && !copyBtn.disabled) {
      e.preventDefault();
      copyBtn.click();
    }
  });

  /** Our own question rather than the browser's box; Escape and a click beside it are a no. */
  function askEnd(room: RoomSummary): Promise<boolean> {
    $("endTitle").textContent = `End the room for ${room.title}?`;
    $("endText").textContent = endWarning(room.viewers.length);
    endDialog.returnValue = "";
    endDialog.showModal();
    return new Promise((resolve) => {
      endDialog.addEventListener("close", () => resolve(endDialog.returnValue === "end"), { once: true });
    });
  }
  $("endNo").addEventListener("click", () => endDialog.close(""));
  $("endYes").addEventListener("click", () => endDialog.close("end"));
  endDialog.addEventListener("click", (e) => {
    if (e.target === endDialog) endDialog.close("");
  });

  roomList.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-action]");
    const card = cardAt(e.target);
    const id = card?.dataset.roomId;
    const room = openRooms.find((r) => r.id === id);
    if (!btn || !card || !id || !room) return;

    const action = btn.dataset.action;
    if (action === "copy-invite") {
      await copyText(room.inviteUrl);
      return;
    }
    if (action === "copy-test" || action === "open-test") {
      const name = testName(card);
      if (!name) return;
      btn.disabled = true;
      try {
        if (action === "copy-test") {
          // A link for another browser or person: it carries a single-use ticket and leaves this browser's cookies alone.
          const { url } = await postJson<{ url: string }>(`/api/rooms/${id}/test-ticket`, { name });
          await copyText(url);
        } else {
          // This browser joins directly: the server sets the room cookie and the bare /w/<id> opens. No ticket in the
          // URL, so a mobile browser handing it to the installed room app (or fetching it twice) cannot spend it.
          const { url } = await postJson<{ url: string }>(`/api/rooms/${id}/test-viewer`, { name });
          // Not "noopener": it makes window.open return null, and a blocked tab must not fail silently.
          const tab = window.open(url, "_blank");
          if (tab) tab.opener = null;
          else toast("The browser blocked the new tab: allow pop-ups for this site", { error: true });
        }
      } catch (err) {
        fail(err);
      } finally {
        btn.disabled = testName(card) === "";
        // Disabled, it lost the focus to the page.
        if (document.activeElement === document.body && !btn.disabled) btn.focus();
      }
      return;
    }
    if (action === "end") {
      if (!(await askEnd(room)) || stopped) return;
      btn.disabled = true;
      try {
        await api(`/api/rooms/${id}`, { method: "DELETE" }).catch((err) => {
          if (!(err instanceof HttpError && err.status === 404)) throw err; // gone already: what was asked for
        });
        if (stopped) return;
        seq++;
        openRooms = openRooms.filter((r) => r.id !== id);
        renderRooms();
        if (document.activeElement === document.body) $("roomsTitle").focus();
        toast("Room ended");
      } catch (err) {
        btn.disabled = false;
        fail(err);
      }
    }
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !endDialog.open) {
      e.preventDefault();
      search.focus();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  renderStartControls();
  void refreshHealth();
  const timer = window.setInterval(() => {
    void (roomsEnabled && lostNote.hidden ? refreshRooms() : refreshHealth());
  }, opts.pollMs ?? POLL_MS);

  return {
    refresh: refreshRooms,
    pick: search.pick,
    stop() {
      stopped = true;
      clearInterval(timer);
      search.stop();
      document.removeEventListener("keydown", onKeyDown);
    },
  };
}
