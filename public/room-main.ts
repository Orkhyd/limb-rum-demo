// Entry of the watch room bundle (public/room.html). The page itself is `startRoom` in room.ts, which tests boot
// on their own copy of the page.
import { startRoom } from "./room.ts";

void startRoom();

if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/w/sw.js", { scope: "/w/" }).catch(() => {});
}
