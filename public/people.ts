// The people in the room: a face and one colour each, the same on every screen. Everything a guest typed (names) reaches the DOM as text.
import type { RoomPerson } from "../src/types.ts";

/** How many `--who-*` colours tokens.css has. */
export const WHO_COLOURS = 6;

/** A colour number for someone the room gave none (the static demo's server): from their id, moved on while it is taken. */
export function pickColour(id: string, taken: ReadonlySet<number>): number {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  const first = hash % WHO_COLOURS;
  for (let i = 0; i < WHO_COLOURS; i++) {
    const n = ((first + i) % WHO_COLOURS) + 1;
    if (!taken.has(n)) return n;
  }
  return first + 1;
}

/** First letter as a reader sees it (an emoji is one), upper case. */
const initialOf = (name: string) =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)][0]?.segment.toUpperCase() ?? "?";

export function createPeople(selfId: () => string) {
  const colours = new Map<string, number>();

  /** The room's colour for them, the same on every screen; yours is the accent. */
  function colour({ id, colour: given }: Pick<RoomPerson, "id" | "colour">): string {
    if (id === selfId()) return "var(--accent)";
    let n = given && given <= WHO_COLOURS ? given : colours.get(id);
    if (n === undefined) {
      n = pickColour(id, new Set(colours.values()));
      colours.set(id, n);
    }
    return `var(--who-${n})`;
  }

  /** The round face: the Discord picture, else the initial on the person's colour. */
  function face(p: RoomPerson): HTMLElement {
    const el = document.createElement("span");
    el.className = "face";
    el.style.setProperty("--who", colour(p));
    if (p.avatarUrl && /^https:\/\//.test(p.avatarUrl)) {
      const img = document.createElement("img");
      img.src = p.avatarUrl;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      el.append(img);
    } else {
      const initial = document.createElement("span");
      initial.className = "initial";
      initial.setAttribute("aria-hidden", "true");
      initial.textContent = initialOf(p.name);
      el.append(initial);
    }
    return el;
  }

  return { face };
}
