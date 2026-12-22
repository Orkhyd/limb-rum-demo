// What was marked tonight: a pin per mark on the film's line, the list under it (a phone held upright shows it, a screen
// reader always has it), and the confirmation beside the newest pin.
import type { RoomMark, RoomPerson } from "../src/types.ts";
import { fmtClock, shortName } from "./room-text.ts";

/** Pins closer than this share of the film overlap: each one's face steps aside a little. */
const NEAR = 0.012;
const MAX_STEPS = 3;

/** For marks in film order, how many steps aside each pin's face goes so the ones before it stay visible. */
export function pinSteps(positions: readonly number[], duration: number): number[] {
  const steps: number[] = [];
  positions.forEach((p, i) => {
    const near = i > 0 && p - (positions[i - 1] ?? 0) < duration * NEAR;
    steps.push(near ? ((steps[i - 1] ?? 0) + 1) % (MAX_STEPS + 1) : 0);
  });
  return steps;
}

export type MarkBoardEls = {
  controls: HTMLElement;
  pins: HTMLElement;
  tip: HTMLElement;
  say: HTMLElement;
  list: HTMLElement;
  none: HTMLElement;
};

export type MarkBoardDeps = {
  selfId(): string;
  duration(): number;
  face(p: RoomPerson): HTMLElement;
  colour(id: string): string;
  /** The subtitle line at a movie time, null when nothing is said or no subtitles are on. */
  said(t: number): string | null;
};

export function createMarkBoard(els: MarkBoardEls, deps: MarkBoardDeps) {
  let marks: RoomMark[] = [];
  let latest: RoomMark | null = null;

  const share = (t: number) => Math.min(1, Math.max(0, t / (deps.duration() || 1)));
  const place = (el: HTMLElement, t: number) => el.style.setProperty("--at", share(t).toFixed(5));

  function pin(m: RoomMark, step: number) {
    const el = document.createElement("span");
    el.className = m === latest ? "pin is-new" : "pin";
    el.style.setProperty("--who", deps.colour(m.by.id));
    el.style.setProperty("--step", String(step));
    place(el, m.position);
    el.append(deps.face(m.by));
    return el;
  }

  function row(m: RoomMark) {
    const li = document.createElement("li");
    const time = document.createElement("time");
    time.textContent = fmtClock(m.position);
    const words = document.createElement("span");
    words.className = "moment-words";
    const who = document.createElement("span");
    who.className = "moment-who";
    who.textContent = m.by.id === deps.selfId() ? "You" : shortName(m.by.name);
    words.append(who);
    const line = deps.said(m.position);
    if (line) {
      const said = document.createElement("span");
      said.className = "moment-said";
      said.textContent = line;
      words.append(said);
    }
    li.append(deps.face(m.by), time, words);
    return li;
  }

  /** Also after the subtitles changed: the list quotes them. */
  function render() {
    const steps = pinSteps(
      marks.map((m) => m.position),
      deps.duration(),
    );
    els.controls.classList.toggle("has-marks", marks.length > 0);
    els.pins.replaceChildren(...marks.map((m, i) => pin(m, steps[i] ?? 0)));
    els.list.replaceChildren(...marks.map(row));
    els.none.hidden = marks.length > 0;
  }

  const inFilmOrder = (list: readonly RoomMark[]) => [...list].sort((a, b) => a.position - b.position);

  /** What the server remembers of this room, on every connection. */
  function set(list: readonly RoomMark[]) {
    marks = inFilmOrder(list);
    latest = null;
    render();
  }

  /** One more, just now: its pin drops in, with `text` beside it. */
  function add(m: RoomMark, text: string) {
    latest = m;
    marks = inFilmOrder([...marks, m]);
    render();
    const { tip, say } = els;
    place(tip, m.position);
    // Beside the pin, on the side that has room.
    tip.classList.toggle("on-left", share(m.position) > 0.6);
    tip.textContent = text;
    say.textContent = text;
    tip.classList.remove("is-on");
    void tip.offsetWidth;
    tip.classList.add("is-on");
  }

  function hideTip() {
    els.tip.classList.remove("is-on");
    els.say.textContent = "";
  }

  return { set, add, hideTip, render };
}
