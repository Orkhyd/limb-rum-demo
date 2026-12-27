// Pure text and markup helpers for the host lobby page. Tested in test/host.test.ts.
import type { RoomSummary } from "../src/types.ts";
import { esc } from "./html.ts";
import { allNames, fmtClock, shortName } from "./room-text.ts";

export const libraryCountLabel = (count: number) => (count === 1 ? "1 film" : `${count} films`);

export function openedAgo(startedMs: number, nowMs: number): string {
  const mins = Math.max(0, Math.floor((nowMs - startedMs) / 60_000));
  if (mins < 1) return "opened just now";
  if (mins < 60) return `opened ${mins} min ago`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `opened ${h} h ${m} min ago` : `opened ${h} h ago`;
}

/** Everybody in the room by name, the people still on the Join card apart. */
export function whoLine(viewers: RoomSummary["viewers"]): string {
  const say = (inside: boolean, what: string) => {
    const names = viewers.filter((v) => (v.status !== "lobby") === inside).map((v) => shortName(v.name));
    return names.length ? `${allNames(names)} ${names.length === 1 ? "is" : "are"} ${what}` : "";
  };
  return [say(true, "in"), say(false, "not in yet")].filter(Boolean).join(". ") || "Nobody is in it";
}

/** Where the film is, in the room's own words. */
export function filmLine({ playing, position, duration }: RoomSummary): string {
  if (!playing && position >= duration) return "The film is over";
  if (!playing && position < 1) return "Not started yet";
  return `${playing ? "Playing" : "Paused"} · ${fmtClock(position)} of ${fmtClock(duration)}`;
}

export const roomSubLabel = (room: RoomSummary, nowMs: number) => `${filmLine(room)}, ${openedAgo(room.started, nowMs)}`;

/** What ending a room does, with who it happens to. */
export function endWarning(viewers: number): string {
  if (viewers === 0) return "Nobody is in it. The link stops working.";
  return `${viewers === 1 ? "1 person is" : `${viewers} people are`} in it now. They will be disconnected, and the link stops working.`;
}

/** A room's card. The invite comes first, since a room without friends is no use; the test viewer is a tool, folded away. */
export function roomCardHtml(room: RoomSummary, nowMs: number): string {
  const id = esc(room.id);
  const title = esc(room.title);
  const invite = esc(room.inviteUrl);
  return `
    <li class="room-card" data-room-id="${id}">
      <div class="room-head">
        <div class="room-meta">
          <h3 class="room-title">${title}</h3>
          <p class="room-who">${esc(whoLine(room.viewers))}</p>
          <p class="room-sub">${esc(roomSubLabel(room, nowMs))}</p>
        </div>
        <button type="button" class="ghost danger" data-action="end" aria-label="End room: ${title}" title="Disconnects everyone and ends the room">End room</button>
      </div>
      <div class="room-row invite">
        <label class="field">
          <span>Invite link</span>
          <input type="text" readonly spellcheck="false" value="${invite}" data-role="invite" />
        </label>
        <button type="button" class="primary small" data-action="copy-invite">Copy invite</button>
        <a class="ghost" href="${invite}" target="_blank" rel="noopener" title="Opens the room in a new tab, with your own Discord login">Join</a>
      </div>
      <details class="test">
        <summary>Try the room as a test viewer</summary>
        <div class="room-row">
          <label class="field">
            <span>Name</span>
            <input type="text" maxlength="32" placeholder="Léa" spellcheck="false" data-role="test-name" />
          </label>
          <button type="button" class="ghost" data-action="copy-test" disabled title="Type a name first: copies a link that joins the room as that viewer">Copy test link</button>
          <button type="button" class="ghost" data-action="open-test" disabled title="Type a name first: opens the room in a new tab as that viewer">Open</button>
        </div>
      </details>
    </li>`;
}
