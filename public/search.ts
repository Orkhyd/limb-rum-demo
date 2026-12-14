// Movie library search combobox: debounced queries, keyboard navigation, rescan when nothing matches.
import { esc } from "./html.ts";
import { $, api, toast } from "./ui.ts";

export type SearchHit = { id: string; title: string; year: number | null; ext: string; size: number };

export function initSearch(onPick: (hit: SearchHit) => void, onRescanned?: () => void) {
  const qInput = $<HTMLInputElement>("q");
  const resultsEl = $("results");
  let hits: SearchHit[] = [];
  let activeHit = 0;
  let searchSeq = 0;
  let searchTimer = 0;

  async function doSearch() {
    const seq = ++searchSeq;
    const q = qInput.value;
    const list = await api<SearchHit[]>(`/api/search?q=${encodeURIComponent(q)}`).catch(() => []);
    if (seq !== searchSeq) return;
    hits = list;
    activeHit = 0;
    renderHits(q);
  }

  /** Show or hide the list, keeping the combobox's ARIA state in step. */
  function setOpen(open: boolean) {
    resultsEl.hidden = !open;
    qInput.setAttribute("aria-expanded", String(open));
    if (!open) qInput.removeAttribute("aria-activedescendant");
  }

  function renderHits(q: string) {
    setOpen(true);
    if (!hits.length) {
      qInput.removeAttribute("aria-activedescendant");
      resultsEl.innerHTML = `<div class="none">No match for “${esc(q)}”. <button type="button" class="ghost small" id="rescan">Rescan library</button></div>`;
      $("rescan")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        toast("Rescanning…");
        await api("/api/rescan", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
        onRescanned?.();
        doSearch();
      });
      return;
    }
    resultsEl.innerHTML = hits
      .map(
        (h, i) =>
          `<div data-i="${i}" id="hit-${i}" role="option" aria-selected="${i === activeHit}" class="${i === activeHit ? "active" : ""}"><span class="t">${esc(h.title)}</span>` +
          `<span class="y">${h.year ?? ""}</span><span class="m">${esc(h.ext)} · ${(h.size / 1e9).toFixed(1)} GB</span></div>`,
      )
      .join("");
    qInput.setAttribute("aria-activedescendant", `hit-${activeHit}`);
  }

  function pickHit(h: SearchHit) {
    setOpen(false);
    qInput.value = h.year ? `${h.title} (${h.year})` : h.title;
    qInput.blur();
    onPick(h);
  }

  qInput.addEventListener("input", () => {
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
      const h = hits[activeHit];
      if (h) pickHit(h);
    } else if (e.key === "Escape") {
      setOpen(false);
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
  document.addEventListener("mousedown", (e) => {
    if (!(e.target as HTMLElement).closest("#search")) setOpen(false);
  });

  return {
    focus() {
      qInput.focus();
      qInput.select();
    },
    clear() {
      qInput.value = "";
      setOpen(false);
    },
  };
}
