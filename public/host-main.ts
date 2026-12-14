import { startHost } from "./host.ts";

startHost();

if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/api/sw.js", { scope: "/" }).catch(() => {});
}
