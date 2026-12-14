// Host lobby page: search the library, start a watch room, copy invite or test links, and end rooms.
// Exported as startHost() so tests can boot it in happy-dom against a fake fetch server.
import type { RoomSummary } from "../src/types.ts";
import { libraryCountLabel, roomCardHtml } from "./host-text.ts";
import { initSearch, type SearchHit } from "./search.ts";
import { initThemeToggle } from "./theme.ts";
import { $, api, copyText, postJson, toast } from "./ui.ts";

const POLL_MS = 5000;

type HealthResponse = {
  ok: boolean;
  rooms?: boolean;
  gpu?: boolean;
  songs?: boolean;
  library?: { count: number };
};

export type HostHandle = {
  refresh(): Promise<void>;
  stop(): void;
};

export function startHost(opts: { pollMs?: number } = {}): HostHandle {
  const startBtn = $<HTMLButtonElement>("startBtn");
  const pickedEl = $("picked");
  const statusNote = $("statusNote");
  const roomList = $("roomList");
  const emptyRooms = $("emptyRooms");
  const rescanBtn = $<HTMLButtonElement>("rescanBtn");
  const libCount = $("libCount");
  const themeBtn = $<HTMLButtonElement>("themeBtn");

  let roomsEnabled = false;
  let selected: SearchHit | null = null;
  let starting = false;
  let openRooms: RoomSummary[] = [];
  let seq = 0;
  let stopped = false;
  const testNames = new Map<string, string>();

  const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), { error: true });

  initThemeToggle(themeBtn, document.documentElement, localStorage, () => {});

  function renderStartControls() {
    const existing = selected ? openRooms.find((r) => r.movieId === selected?.id) : null;
    startBtn.disabled = !roomsEnabled || !selected || starting;
    if (!roomsEnabled) {
      startBtn.textContent = "Start room";
      startBtn.title = "Watch rooms need ROOM_TICKET_SECRET";
    } else if (!selected) {
      startBtn.textContent = "Start room";
      startBtn.title = "Search and pick a movie first";
    } else if (existing) {
      startBtn.textContent = "Room already open";
      startBtn.title = "A watch room for this film is already open below";
    } else {
      startBtn.textContent = "Start room";
      startBtn.title = "Open a watch room for this film";
    }
    if (selected) {
      pickedEl.hidden = false;
      pickedEl.textContent = selected.year ? `${selected.title} (${selected.year})` : selected.title;
    } else {
      pickedEl.hidden = true;
      pickedEl.textContent = "";
    }
  }

  function renderRooms() {
    emptyRooms.hidden = openRooms.length > 0;
    if (!openRooms.length) {
      roomList.innerHTML = "";
      renderStartControls();
      return;
    }
    // Preserve focus on a test-name input across periodic refreshes so typing is never interrupted.
    const active = document.activeElement as HTMLInputElement | null;
    const focusedRoomId =
      active?.dataset.role === "test-name" ? (active.closest<HTMLElement>("[data-room-id]")?.dataset.roomId ?? null) : null;
    const caret = focusedRoomId && active ? [active.selectionStart, active.selectionEnd] : null;

    const now = Date.now();
    roomList.innerHTML = openRooms.map((r) => roomCardHtml(r, now, testNames.get(r.id) ?? "")).join("");

    if (focusedRoomId) {
      const input = roomList.querySelector<HTMLInputElement>(`[data-room-id="${CSS.escape(focusedRoomId)}"] [data-role="test-name"]`);
      if (input) {
        input.focus();
        if (caret && caret[0] !== null && caret[1] !== null) input.setSelectionRange(caret[0], caret[1]);
      }
    }
    renderStartControls();
  }

  async function refreshHealth() {
    try {
      const h = await api<HealthResponse>("/api/health");
      if (stopped) return;
      roomsEnabled = h.rooms === true;
      if (h.library) libCount.textContent = libraryCountLabel(h.library.count);
      statusNote.hidden = roomsEnabled;
      renderStartControls();
      if (roomsEnabled) await refreshRooms();
    } catch (e) {
      if (!stopped) fail(e);
    }
  }

  async function refreshRooms() {
    if (!roomsEnabled || stopped) return;
    const token = ++seq;
    try {
      const list = await api<RoomSummary[]>("/api/rooms");
      if (stopped || token !== seq) return;
      openRooms = list;
      const alive = new Set(list.map((r) => r.id));
      for (const id of testNames.keys()) if (!alive.has(id)) testNames.delete(id);
      renderRooms();
    } catch (e) {
      if (!stopped && token === seq) fail(e);
    }
  }

  const search = initSearch(
    (hit) => {
      selected = hit;
      renderStartControls();
      if (!startBtn.disabled) startBtn.focus();
    },
    () => {
      void refreshHealth();
    },
  );

  startBtn.addEventListener("click", async () => {
    const movie = selected;
    if (!movie || !roomsEnabled || starting) return;
    starting = true;
    renderStartControls();
    try {
      const room = await postJson<RoomSummary>("/api/rooms", { movieId: movie.id });
      if (stopped) return;
      selected = null;
      search.clear();
      seq++;
      openRooms = [room, ...openRooms.filter((r) => r.id !== room.id)];
      renderRooms();
      toast(`Watch room started for ${room.title}`);
      const invite = roomList.querySelector<HTMLInputElement>(`[data-room-id="${CSS.escape(room.id)}"] [data-role="invite"]`);
      invite?.focus();
      invite?.select();
    } catch (e) {
      fail(e);
    } finally {
      starting = false;
      renderStartControls();
    }
  });

  rescanBtn.addEventListener("click", async () => {
    rescanBtn.disabled = true;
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
    }
  });

  roomList.addEventListener("input", (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('[data-role="test-name"]');
    const card = input?.closest<HTMLElement>("[data-room-id]");
    const id = card?.dataset.roomId;
    if (!input || !card || !id) return;
    testNames.set(id, input.value);
    const empty = input.value.trim() === "";
    for (const btn of card.querySelectorAll<HTMLButtonElement>('[data-action="copy-test"], [data-action="open-test"]')) {
      btn.disabled = empty;
    }
  });

  roomList.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('[data-role="test-name"]');
    const card = input?.closest<HTMLElement>("[data-room-id]");
    const copyBtn = card?.querySelector<HTMLButtonElement>('[data-action="copy-test"]');
    if (input && copyBtn && !copyBtn.disabled) {
      e.preventDefault();
      copyBtn.click();
    }
  });

  roomList.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-action]");
    const card = btn?.closest<HTMLElement>("[data-room-id]");
    const id = card?.dataset.roomId;
    const room = openRooms.find((r) => r.id === id);
    if (!btn || !card || !id || !room) return;

    const action = btn.dataset.action;
    if (action === "copy-invite") {
      await copyText(room.inviteUrl);
      return;
    }
    if (action === "copy-test" || action === "open-test") {
      const name = (testNames.get(id) ?? "").trim();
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
        btn.disabled = (testNames.get(id) ?? "").trim() === "";
      }
      return;
    }
    if (action === "end") {
      if (!confirm("End the room? Everyone in it is disconnected and the link stops working.")) return;
      btn.disabled = true;
      try {
        await api(`/api/rooms/${id}`, { method: "DELETE" });
        if (stopped) return;
        seq++;
        openRooms = openRooms.filter((r) => r.id !== id);
        testNames.delete(id);
        renderRooms();
        toast("Room ended");
      } catch (err) {
        btn.disabled = false;
        fail(err);
      }
    }
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      search.focus();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  renderStartControls();
  void refreshHealth();
  const timer = window.setInterval(() => {
    void refreshRooms();
  }, opts.pollMs ?? POLL_MS);

  return {
    refresh: refreshRooms,
    stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("keydown", onKeyDown);
    },
  };
}
