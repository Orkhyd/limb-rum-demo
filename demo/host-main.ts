import { startHost } from "../public/host.ts";
import { createDemoBackend, DEFAULT_ROOM_ID, prepareDemoDb } from "./backend.ts";
import { startDemo } from "./kit/index.ts";

const STORAGE_KEY = "limb-rum-demo:db:v1";

await startDemo({
  storageKey: STORAGE_KEY,
  wasmUrl: "/sql-wasm.wasm",
  prepare: prepareDemoDb,
  createHandler: (db) => createDemoBackend(db),
});

const banner = document.querySelector<HTMLElement>("[data-demo-banner]");
if (banner) {
  const roomLink = document.createElement("a");
  roomLink.href = `/w/${DEFAULT_ROOM_ID}`;
  roomLink.className = "demo-banner-btn";
  roomLink.textContent = "Watch room";
  const resetBtn = banner.querySelector("[data-demo-reset]");
  if (resetBtn) banner.insertBefore(roomLink, resetBtn);
  else banner.append(roomLink);
}

startHost();
