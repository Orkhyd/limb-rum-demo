# limb-rum

Synchronized watch-party cinema rooms: stream the original film in frame-locked sync over WebSockets, switch subtitles or audio, mark moments (`B`) for clipping later in `c-limb`, and identify soundtrack cues (`S`). Live demo: https://limb-rum-demo.orkhyd.com

## What it does

- **Watch room**: full-bleed player with WebSocket sync, clock-offset measurement, gentle ±1% catch-up, audio & WebVTT subtitle picker, keyboard shortcuts (`?`), and live playback diagnostics (`Shift+D`).
- **Moment markers (`B`)**: record timestamps for clipping later without interrupting playback.
- **Song lookup (`S`)**: identify what is playing at the current timestamp and share matches with the room.
- **Host lobby (`/host.html`)**: search the library, open rooms, issue viewer invite links, or end active rooms.

## How the demo works

The demo runs entirely in your browser. Both the real watch room and host lobby run against an in-browser SQLite WASM (`sql.js`) store and a browser WebSocket bridge backed by `BroadcastChannel`, with three bundled 24 fps H.264 short reels and WebVTT subtitles. Click **Open 2nd viewer** in the banner to open a second tab and watch both players stay in sync live.

Server-side FFmpeg remuxing, Intel Quick Sync adaptive transcoding and Shazam audio fingerprinting require the self-hosted server, so the static demo plays the bundled H.264 reels directly and looks up cues from the bundled soundtrack table.

## Run locally

```
bun install
bun run demo:build     # static demo in dist-demo/
```

Serve `dist-demo/` with any static server.

## License

MIT, see `LICENSE`. The bundled fonts keep their SIL Open Font License in `public/fonts/`.
