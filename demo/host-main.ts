import { startHost } from "../public/host.ts";
import { DEMO_FILMS } from "./catalog.ts";
import { clearClocks, summary } from "./clock.ts";
import { boot, link } from "./runtime.ts";
import { poster } from "./stills.ts";

await boot({ summary });
const watch = link("Watch room", "/");
document.querySelector("[data-demo-reset]")?.addEventListener("click", () => clearClocks(), true);
const lead = document.querySelector(".lead");
if (lead) lead.textContent = "Choose a short reel. Invite links work in other tabs of this browser.";

const strip = document.createElement("div");
strip.className = "reels";
strip.setAttribute("role", "group");
strip.setAttribute("aria-label", "Pick a film");
const q = document.querySelector<HTMLInputElement>("#q");
for (const film of DEMO_FILMS) {
  const button = document.createElement("button");
  button.type = "button";
  const art = new Image();
  art.alt = "";
  art.src = poster(film);
  const title = document.createElement("strong");
  title.textContent = film.info.title;
  const meta = document.createElement("span");
  meta.textContent = `${film.info.year}  ·  00:${film.info.duration}`;
  button.append(art, title, meta);
  button.onclick = () => {
    host.pick({ ...film.info, ext: film.ext });
    refresh();
  };
  strip.append(button);
}
document.querySelector("#start")?.after(strip);

function refresh() {
  const cards = document.querySelectorAll<HTMLLIElement>(".room-card");
  const join = cards[0]?.querySelector<HTMLAnchorElement>("a.ghost");
  watch.hidden = !join;
  if (join) watch.href = join.href;
  for (const card of cards) {
    const link = card.querySelector<HTMLAnchorElement>("a.ghost");
    if (link) link.title = "Open this room in another tab";
  }
  for (const [i, button] of [...strip.children].entries()) {
    const film = DEMO_FILMS[i].info;
    button.setAttribute("aria-pressed", String(q?.value === `${film.title} (${film.year})`));
  }
}
const host = startHost();
q?.addEventListener("input", refresh);
new MutationObserver(refresh).observe(document.querySelector(".shell") ?? document.body, { childList: true, subtree: true });
refresh();
