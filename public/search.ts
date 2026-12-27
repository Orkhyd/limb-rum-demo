// Movie library search combobox: debounced queries, keyboard navigation, rescan when nothing matches.
import { esc } from "./html.ts";
import { $, api, toast } from "./ui.ts";

export type SearchHit = { id: string; title: string; year: number | null; ext: string; size: number };

export type SearchEvents = {
  onPick(hit: SearchHit): void;
  /** The text changed under the last pick. */
  onEdit(): void;
  onRescanned(): void;
};

const filmLabel = (h: SearchHit) => (h.year ? `${h.title} (${h.year})` : h.title);

/** One row per film: its title and year. The size only tells two files of the same film apart. */
export function hitsHtml(hits: readonly SearchHit[], active: number): string {
  const files = new Map<string, number>();
  for (const h of hits) files.set(filmLabel(h), (files.get(filmLabel(h)) ?? 0) + 1);
  return hits
    .map((h, i) => {
      const size = (files.get(filmLabel(h)) ?? 0) > 1 ? `<span class="m">${(h.size / 1e9).toFixed(1)} GB</span>` : "";
      return (
        `<div data-i="${i}" id="hit-${i}" role="option" aria-selected="${i === active}" class="${i === active ? "active" : ""}">` +
        `<span class="t">${esc(h.title)}</span><span class="y">${h.year ?? ""}</span>${size}</div>`
      );
    })
    .join("");
}

export function initSearch(events: SearchEvents) {
  const box = $("search");
  const qInput = $<HTMLInputElement>("q");
  const resultsEl = $("results");
  const life = new AbortController();
  let hits: SearchHit[] = [];
  let activeHit = 0;
  let searchSeq = 0;
  let searchTimer = 0;

  async function doSearch() {
    const seq = ++searchSeq;
    const q = qInput.value;
    const list = await api<SearchHit[]>(`/api/search?q=${encodeURIComponent(q)}`).catch(() => null);
    // The answer to an older question, or one nobody waits for any more (Tab moved on): it must not cover the page.
    if (seq !== searchSeq || !box.contains(document.activeElement)) return;
    hits = list ?? [];
    activeHit = 0;
    if (list) renderHits(q);
    else showNone("The library does not answer. Type again in a moment.");
  }

  /** Show or hide the list, keeping the combobox's ARIA state in step. */
  function setOpen(open: boolean) {
    resultsEl.hidden = !open;
    qInput.setAttribute("aria-expanded", String(open));
    if (!open) qInput.removeAttribute("aria-activedescendant");
  }
  /** Nothing still on its way opens the list again. */
  function close() {
    clearTimeout(searchTimer);
    searchSeq++;
    setOpen(false);
  }

  function showNone(text: string) {
    setOpen(true);
    qInput.removeAttribute("aria-activedescendant");
    const none = document.createElement("div");
    none.className = "none";
    none.append(text);
    resultsEl.replaceChildren(none);
    return none;
  }

  function renderHits(q: string) {
    if (!hits.length) {
      const rescan = document.createElement("button");
      rescan.type = "button";
      rescan.className = "ghost small";
      rescan.id = "rescan";
      rescan.textContent = "Rescan library";
      rescan.addEventListener("click", async (e) => {
        e.stopPropagation();
        toast("Rescanning…");
        try {
          await api("/api/rescan", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), { error: true });
          return;
        }
        events.onRescanned();
        qInput.focus();
        void doSearch();
      });
      showNone(`No match for “${q}”.`).append(rescan);
      return;
    }
    setOpen(true);
    resultsEl.innerHTML = hitsHtml(hits, activeHit);
    qInput.setAttribute("aria-activedescendant", `hit-${activeHit}`);
  }

  function pickHit(h: SearchHit) {
    close();
    qInput.value = filmLabel(h);
    qInput.blur();
    events.onPick(h);
  }

  qInput.addEventListener("input", () => {
    events.onEdit();
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(doSearch, 120);
  });
  qInput.addEventListener("focus", () => doSearch());
  qInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!hits.length) return;
      activeHit = (activeHit + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
      renderHits(qInput.value);
      resultsEl.querySelector(".active")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const h = resultsEl.hidden ? undefined : hits[activeHit];
      if (h) pickHit(h);
    } else if (e.key === "Escape") {
      close();
      qInput.blur();
    }
  });
  resultsEl.addEventListener("mousedown", (e) => {
    const li = (e.target as HTMLElement).closest("[data-i]") as HTMLElement | null;
    const h = li ? hits[Number(li.dataset.i)] : undefined;
    if (!h) return;
    e.preventDefault();
    pickHit(h);
  });
  // Tab moved on: the list no longer covers what it moved to.
  box.addEventListener("focusout", (e) => {
    const to = e.relatedTarget as Node | null;
    if (to && !box.contains(to)) close();
  });
  document.addEventListener(
    "mousedown",
    (e) => {
      if (!box.contains(e.target as Node)) close();
    },
    { signal: life.signal },
  );

  return {
    pick: pickHit,
    focus() {
      qInput.focus();
      qInput.select();
    },
    clear() {
      qInput.value = "";
      close();
    },
    stop() {
      clearTimeout(searchTimer);
      life.abort();
    },
  };
}
