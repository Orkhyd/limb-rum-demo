// Your marks (the room tells nobody else's): a pin per mark on the film's line, the list of them (under the film on a
// phone held upright, behind the Marks button elsewhere), and the confirmation beside the newest pin.
import type { RoomMark } from "../src/types.ts";
import { fmtClock, markedCaption, pinLine } from "./room-text.ts";

/** The share of the film a pin covers when the line's width is not known yet. */
const PIN_SHARE = 0.012;
/** The width a pin needs to be pointed at (room.css `.pin`), and a little air, in pixels. */
const PIN_PX = 26;
/** As many as the room itself remembers (MARKS_KEPT in src/rooms.ts): the same marks before and after a reload. */
export const MARKS_SHOWN = 300;

/** Marks in film order, as the pins that show them: one that would cover the pin before it joins that pin
 *  (indexes into `positions`; `gap` in seconds). */
export function pinGroups(positions: readonly number[], gap: number): number[][] {
  const groups: number[][] = [];
  positions.forEach((p, i) => {
    const last = groups.at(-1);
    if (last?.[0] !== undefined && p - (positions[last[0]] ?? 0) < gap) last.push(i);
    else groups.push([i]);
  });
  return groups;
}

export type MarkBoardEls = {
  controls: HTMLElement;
  line: HTMLElement;
  pins: HTMLElement;
  /** The words over the pin under the mouse. */
  pinTip: HTMLElement;
  tip: HTMLElement;
  tipText: HTMLElement;
  say: HTMLElement;
  /** Every list of your marks on the page (only one shows at a time). */
  lists: HTMLElement[];
  none: HTMLElement;
  count: HTMLElement;
};

export type MarkBoardDeps = {
  duration(): number;
  /** The subtitle line at a movie time, null when nothing is said or no subtitles are on. */
  said(t: number): string | null;
  /** Take the whole room to a mark. */
  go(t: number): void;
};

type Row = { li: HTMLElement; quote: HTMLElement };

export function createMarkBoard(els: MarkBoardEls, deps: MarkBoardDeps) {
  /** Oldest first, like the room's own list. */
  let marks: RoomMark[] = [];
  let latest: RoomMark | null = null;
  /** A row is made once per mark and list, and moved rather than remade: a button in it keeps the focus. */
  const rows = els.lists.map(() => new Map<RoomMark, Row>());

  const share = (t: number) => Math.min(1, Math.max(0, t / (deps.duration() || 1)));
  const place = (el: HTMLElement, t: number) => el.style.setProperty("--at", share(t).toFixed(5));
  const inFilmOrder = () => [...marks].sort((a, b) => a.position - b.position);

  function pin(group: RoomMark[]) {
    const [first] = group;
    const shown = latest && group.includes(latest) ? latest : first;
    const el = document.createElement("span");
    if (!first || !shown) return el;
    el.className = shown === latest ? "pin is-new" : "pin";
    place(el, shown.position);
    if (group.length > 1) {
      const count = document.createElement("span");
      count.className = "pin-count";
      count.textContent = String(group.length);
      el.append(count);
    }
    // The mouse only: the list has the same marks, with a button each, for everybody else.
    el.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") showPinTip(group, shown.position);
    });
    el.addEventListener("pointerleave", hidePinTip);
    el.addEventListener("click", () => {
      hidePinTip();
      deps.go(shown.position);
    });
    return el;
  }

  function showPinTip(group: RoomMark[], at: number) {
    const lines = group.slice(0, 4).map((m) => {
      const p = document.createElement("span");
      p.textContent = pinLine(m.position, deps.said(m.position));
      return p;
    });
    if (group.length > 4) {
      const more = document.createElement("span");
      more.textContent = `and ${group.length - 4} more`;
      lines.push(more);
    }
    els.pinTip.replaceChildren(...lines);
    place(els.pinTip, at);
    els.pinTip.classList.toggle("on-left", share(at) > 0.6);
    els.pinTip.classList.add("is-on");
  }
  function hidePinTip() {
    els.pinTip.classList.remove("is-on");
  }

  function row(m: RoomMark): Row {
    const li = document.createElement("li");
    const time = document.createElement("time");
    time.textContent = fmtClock(m.position);
    const quote = document.createElement("span");
    quote.className = "moment-said";
    const go = document.createElement("button");
    go.type = "button";
    go.className = "moment-go";
    go.textContent = "Go there";
    go.title = `Take everyone to ${fmtClock(m.position)}`;
    go.addEventListener("click", () => deps.go(m.position));
    li.append(time, quote, go);
    return { li, quote };
  }

  /** Also after the subtitles changed: the list quotes them. And after the line changed width: the pins share it. */
  function render() {
    const sorted = inFilmOrder();
    const width = els.line.clientWidth;
    const gap = deps.duration() * (width > 0 ? PIN_PX / width : PIN_SHARE);
    const groups = pinGroups(
      sorted.map((m) => m.position),
      gap,
    );
    els.controls.classList.toggle("has-marks", marks.length > 0);
    els.count.textContent = String(marks.length);
    els.pins.replaceChildren(...groups.map((g) => pin(g.flatMap((i) => sorted[i] ?? []))));
    els.none.hidden = marks.length > 0;
    els.lists.forEach((list, n) => {
      const made = rows[n];
      if (!made) return;
      for (const [m, r] of made) {
        if (marks.includes(m)) continue;
        r.li.remove();
        made.delete(m);
      }
      sorted.forEach((m, i) => {
        let r = made.get(m);
        if (!r) {
          r = row(m);
          made.set(m, r);
        }
        const said = deps.said(m.position) ?? "";
        if (r.quote.textContent !== said) r.quote.textContent = said;
        if (list.children[i] !== r.li) list.insertBefore(r.li, list.children[i] ?? null);
      });
    });
  }

  /** What the room remembers of yours, on every connection. */
  function set(list: readonly RoomMark[]) {
    marks = list.slice(-MARKS_SHOWN);
    latest = null;
    render();
  }

  /** One more, just now: its pin drops in, with the confirmation and Undo beside it. */
  function add(position: number) {
    const m = { position };
    const text = markedCaption(position);
    latest = m;
    marks = [...marks, m].slice(-MARKS_SHOWN);
    render();
    const { tip, say } = els;
    hidePinTip();
    place(tip, position);
    // Beside the pin, on the side that has room.
    tip.classList.toggle("on-left", share(position) > 0.6);
    els.tipText.textContent = text;
    say.textContent = text;
    tip.classList.remove("is-on");
    void tip.offsetWidth;
    tip.classList.add("is-on");
  }

  /** You took your last mark back. */
  function remove(position: number) {
    const gone = marks.findLast((m) => Math.abs(m.position - position) < 1e-6);
    if (!gone) return;
    marks = marks.filter((m) => m !== gone);
    if (latest === gone) {
      latest = null;
      hideTip();
    }
    render();
  }

  function hideTip() {
    els.tip.classList.remove("is-on");
    els.say.textContent = "";
  }

  return { set, add, remove, hideTip, render };
}
