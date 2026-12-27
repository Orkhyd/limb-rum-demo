import { startRoom } from "../public/room.ts";
import type { RoomServerMsg } from "../src/types.ts";
import { DEFAULT_ROOM_ID, getRoomRow, viewerFromQuery } from "./backend.ts";
import { FILM_BY_ID } from "./catalog.ts";
import { clearClocks } from "./clock.ts";
import { boot, link } from "./runtime.ts";
import { MATCH_MS } from "./subtitles.ts";
import { installRoomWebSocketBridge } from "./ws-bridge.ts";

const roomId = /^\/w\/([a-z0-9]+)\/?$/.exec(location.pathname)?.[1] ?? DEFAULT_ROOM_ID;
history.replaceState(null, "", `/w/${roomId}${location.search}${location.hash}`);

let deliver: ((msg: RoomServerMsg) => void) | undefined;
const match = document.createElement("p");
match.className = "demo-match";
match.setAttribute("role", "status");
document.getElementById("subsTiming")?.before(match);
let progress = 0;
function subtitle(key: string, headers: Headers) {
  clearInterval(progress);
  match.textContent = "";
  match.style.removeProperty("--progress");
  const ready = Number(headers.get("x-demo-match-at"));
  const offset = Number(headers.get("x-subtitles-timed"));
  if (offset) match.textContent = `Voice match · ${offset > 0 ? "+" : "−"}${Math.abs(offset).toFixed(3)} s`;
  if (!ready) return;
  const tick = () => {
    const left = ready - Date.now();
    const stage = left > MATCH_MS / 2 ? "Finding voices…" : "Aligning dialogue…";
    if (match.textContent !== stage) match.textContent = stage;
    match.style.setProperty("--progress", `${Math.min(100, 100 - (100 * left) / MATCH_MS)}%`);
    if (left <= 0) {
      clearInterval(progress);
      deliver?.({ type: "subtitleTimed", key });
    }
  };
  progress = window.setInterval(tick, 150);
  tick();
}
const { db, access } = await boot({ roomId, notice: (msg) => deliver?.(msg), subtitle });
const film = FILM_BY_ID.get(getRoomRow(db, roomId)?.movie_id ?? "");
const banner = document.querySelector<HTMLElement>("[data-demo-banner]");
link("Host lobby", "/host.html");
if (banner) {
  banner.classList.add("demo-room-banner");
  const fit = () =>
    document.documentElement.style.setProperty(
      "--demo-h",
      document.fullscreenElement || banner.dataset.dkCollapsed === "true" ? "0px" : `${banner.offsetHeight}px`,
    );
  fit();
  document.addEventListener("fullscreenchange", fit);
  new ResizeObserver(fit).observe(banner);
  banner.querySelector("[data-demo-reset]")?.addEventListener("click", () => clearClocks(), true);
  // The ended page makes all siblings inert. Keep the demo exit and reset available.
  new MutationObserver(() => {
    if (document.body.classList.contains("is-ended")) {
      banner.inert = false;
      banner.querySelector(".second-viewer")?.remove();
    }
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}

if (film) {
  deliver = installRoomWebSocketBridge(roomId, film, access);
  const guest = viewerFromQuery(location.search).id === "demo-guest" ? "Alex" : "Guest";
  const second = link("Open 2nd viewer", `/w/${roomId}?as=${guest}`, true);
  second.className = "second-viewer";
  second.title = `Join in a second tab as ${guest}. Playback is shared, marks are private.`;
  const find = document.querySelector("#subsFind .menu-hint:last-child");
  if (find) find.textContent = "OpenSubtitles demo · EN, FR, ES, DE, IT, JA · Simulated voice matching";
  const title = document.querySelector("#join");
  if (title) title.setAttribute("data-reel", `Reel 0${[...FILM_BY_ID.keys()].indexOf(film.info.id) + 1}   /   24 fps`);
}
await startRoom({ rawUrl: film?.mediaPath });
const facts = document.getElementById("facts");
if (film && facts) facts.textContent = `${film.info.year}   ·   ${film.info.duration} seconds`;
