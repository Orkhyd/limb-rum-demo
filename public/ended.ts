// The room page's last view. After a film together it is what stays of the night: the film and who was there. Everything a
// guest typed (names) reaches the DOM as text.
import type { RoomPerson } from "../src/types.ts";
import { nameList } from "./room-text.ts";

export type Night = {
  title: string;
  year: number | null;
  /** The others who watched, in order of arrival. */
  others: readonly RoomPerson[];
};

export function renderNight(els: { film: HTMLElement; others: HTMLElement }, night: Night, face: (p: RoomPerson) => HTMLElement) {
  const title = document.createElement("b");
  title.textContent = night.title;
  els.film.replaceChildren(title, night.year ? ` ${night.year}` : "");
  els.film.hidden = false;

  const faces = document.createElement("span");
  faces.className = "ended-faces";
  faces.append(...night.others.slice(0, 8).map(face));
  const names = document.createElement("span");
  names.textContent = `Watched with ${nameList(night.others)}`;
  els.others.replaceChildren(faces, names);
  els.others.hidden = night.others.length === 0;
}
