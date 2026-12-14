// Pure text and markup helpers for the host lobby page. Tested in test/host.test.ts.
import type { RoomSummary } from "../src/types.ts";
import { esc } from "./html.ts";

export const viewerCountLabel = (n: number) => (n === 1 ? "1 viewer" : `${n} viewers`);

export const libraryCountLabel = (count: number) => (count === 1 ? "1 film" : `${count} films`);

export function startedAgo(startedMs: number, nowMs: number): string {
  const mins = Math.max(0, Math.floor((nowMs - startedMs) / 60_000));
  if (mins < 1) return "Started just now";
  if (mins < 60) return `Started ${mins} min ago`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `Started ${h} h ${m} min ago` : `Started ${h} h ago`;
}

export function roomCardHtml(room: RoomSummary, nowMs: number, testName = ""): string {
  const id = esc(room.id);
  const title = esc(room.title);
  const invite = esc(room.inviteUrl);
  const safeName = esc(testName);
  const disabled = testName.trim() === "" ? " disabled" : "";
  return `
    <li class="room-card" data-room-id="${id}">
      <div class="room-head">
        <div class="room-meta">
          <h3 class="room-title">${title}</h3>
          <p class="room-sub">
            <span class="pill">${esc(viewerCountLabel(room.viewers))}</span>
            <span class="dim">${esc(startedAgo(room.started, nowMs))}</span>
          </p>
        </div>
        <button type="button" class="ghost small danger" data-action="end" title="Disconnects everyone and ends the room">End room</button>
      </div>
      <div class="room-row">
        <label class="field">
          <span>Invite link</span>
          <input type="text" readonly spellcheck="false" value="${invite}" data-role="invite" />
        </label>
        <button type="button" class="ghost small" data-action="copy-invite">Copy</button>
      </div>
      <div class="room-row">
        <label class="field">
          <span>Test viewer</span>
          <input type="text" maxlength="32" placeholder="Léa" spellcheck="false" value="${safeName}" data-role="test-name" />
        </label>
        <button type="button" class="ghost small" data-action="copy-test"${disabled} title="Type a name first: copies a link that joins the room as that viewer">Copy test link</button>
        <button type="button" class="ghost small" data-action="open-test"${disabled} title="Type a name first: opens the room in a new tab as that viewer">Open</button>
      </div>
    </li>`;
}
