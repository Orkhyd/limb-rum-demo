// "Find more subtitles", inside the Subtitles menu: pick a language, see what OpenSubtitles has for the room's film,
// add one. The server does the searching (it knows the film) and tells the whole room about what was added.
import type { FoundSubtitle, SubtitleTrack } from "../src/types.ts";
import { foundFacts } from "./room-text.ts";
import { languageName, SEARCH_LANGUAGES } from "./tracks.ts";

const NO_ANSWER = "OpenSubtitles did not answer, try again in a moment";

export function createSubtitleFinder(
  els: { lang: HTMLSelectElement; list: HTMLElement; say: HTMLElement },
  /** `added`: this viewer's pick is on the server, ready to be shown. */
  opts: { url: string; added: (t: SubtitleTrack) => void },
) {
  const { lang, list, say } = els;
  /** Latest wins: an answer for the language before, or after the panel closed, changes nothing. */
  let seq = 0;
  let adding = false;

  lang.replaceChildren(
    ...SEARCH_LANGUAGES.map((code) => ({ code, name: languageName(code) }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ code, name }) => {
        const o = document.createElement("option");
        o.value = code;
        o.textContent = name;
        return o;
      }),
  );

  /** The server's answer, or the sentence for why there is none. */
  async function ask<T>(url: string, init?: RequestInit): Promise<{ ok: true; body: T } | { ok: false; why: string }> {
    try {
      const res = await fetch(url, init);
      const body = (await res.json()) as T & { error?: string };
      return res.ok ? { ok: true, body } : { ok: false, why: body.error ?? NO_ANSWER };
    } catch {
      return { ok: false, why: NO_ANSWER }; // no connection, or the proxy's own page
    }
  }

  function row(f: FoundSubtitle) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "found";
    const name = document.createElement("span");
    name.className = "found-name";
    name.textContent = f.release;
    const facts = document.createElement("span");
    facts.className = "found-facts";
    facts.textContent = foundFacts(f);
    b.append(name, facts);
    b.addEventListener("click", () => void add(f, b));
    const li = document.createElement("li");
    li.append(b);
    return li;
  }

  async function search() {
    const mine = ++seq;
    adding = false;
    list.replaceChildren();
    const name = languageName(lang.value);
    say.textContent = "Searching…";
    const got = await ask<FoundSubtitle[]>(`${opts.url}?lang=${encodeURIComponent(lang.value)}`);
    if (mine !== seq) return;
    if (!got.ok) say.textContent = got.why;
    else if (!got.body.length) say.textContent = `No ${name} subtitles for this film`;
    else {
      list.replaceChildren(...got.body.map(row));
      say.textContent = "Your pick is added for everyone in the room.";
    }
  }

  async function add(f: FoundSubtitle, from: HTMLElement) {
    if (adding) return; // one at a time: each download counts
    adding = true;
    const mine = seq;
    from.setAttribute("aria-busy", "true");
    say.textContent = "Adding the subtitles…";
    const got = await ask<SubtitleTrack>(opts.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileId: f.fileId }),
    });
    from.removeAttribute("aria-busy");
    // Closed meanwhile, or another language asked for: the room's message puts the track in the menu, unpicked.
    if (mine !== seq) return;
    adding = false;
    if (got.ok) opts.added(got.body);
    else say.textContent = got.why;
  }

  lang.addEventListener("change", () => void search());

  return {
    /** Shows what there is in `code`, asking again only for another language or after a failure. */
    open(code: string) {
      if (list.childElementCount && lang.value === code) {
        say.textContent = "Your pick is added for everyone in the room.";
        return;
      }
      lang.value = code;
      void search();
    },
    close() {
      seq++;
      adding = false;
    },
  };
}
