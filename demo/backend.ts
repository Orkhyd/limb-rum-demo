import { shiftVtt } from "../public/subtitle-track.ts";
import type { RoomInfo, RoomMark, RoomPerson, RoomServerMsg, RoomSummary, SessionInfo } from "../src/types.ts";
import { DEMO_FILMS, type DemoFilm, FILM_BY_ID } from "./catalog.ts";
import type { DemoHandler } from "./kit/fetch-bridge.ts";
import type { Database } from "./kit/sqlite.ts";
import { downloads, editions, MATCH_MS } from "./subtitles.ts";

export const DEFAULT_ROOM_ID = "nocturne01";
/** Where the seeded room is when you arrive: its two people are already in. */
export const DEFAULT_ROOM_POSITION = 6;

export const CAMILLE: RoomPerson = { id: "companion-camille", name: "Camille", avatarUrl: null };
export const SACHA: RoomPerson = { id: "companion-sacha", name: "Sacha", avatarUrl: null };

export type RoomRow = {
  id: string;
  movie_id: string;
  started_at: number;
};

/** The seeded room has its two people in it, the film paused where you find it; a new one is empty. */
function toSummary(r: RoomRow, film: DemoFilm, origin: string): RoomSummary {
  const seeded = r.id === DEFAULT_ROOM_ID;
  return {
    id: r.id,
    movieId: r.movie_id,
    title: film.info.title,
    duration: film.info.duration,
    inviteUrl: `${origin}/w/${r.id}`,
    started: r.started_at,
    playing: false,
    position: seeded ? DEFAULT_ROOM_POSITION : 0,
    viewers: seeded ? [CAMILLE, SACHA].map(({ name }) => ({ name, status: "ready" })) : [],
  };
}

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function error(status: number, message: string): Response {
  return json({ error: message }, status);
}

function makeRoomId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length];
  return out;
}

export function viewerFromQuery(search: string): RoomPerson {
  const raw = new URLSearchParams(search).get("as")?.trim().slice(0, 32) || "Alex";
  const slug = raw.normalize().toLowerCase();
  return {
    id: `demo-${slug}`,
    name: raw,
    avatarUrl: null,
  };
}

export function prepareDemoDb(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      movie_id TEXT NOT NULL,
      started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS marks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id TEXT NOT NULL,
      movie_id TEXT NOT NULL,
      position REAL NOT NULL,
      by_id TEXT NOT NULL,
      by_name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS downloads (
      movie_id TEXT NOT NULL,
      file_id INTEGER PRIMARY KEY,
      ready INTEGER NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const seeded = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get("seeded");
  if (seeded) return;

  const now = Date.now();
  db.prepare("INSERT INTO rooms (id, movie_id, started_at) VALUES (?, ?, ?)").run(
    DEFAULT_ROOM_ID,
    "nocturne-station-9",
    now - 1000 * 60 * 6,
  );
  // The visitor's own: nobody sees anyone else's marks.
  const visitor = viewerFromQuery("");
  recordMark(db, DEFAULT_ROOM_ID, "nocturne-station-9", 9.4, visitor);
  recordMark(db, DEFAULT_ROOM_ID, "nocturne-station-9", 24.2, visitor);
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("seeded", "1");
}

export function getRoomRow(db: Database, id: string): RoomRow | null {
  return db.query<RoomRow, [string]>("SELECT id, movie_id, started_at FROM rooms WHERE id = ?").get(id);
}

export function recordMark(db: Database, roomId: string, movieId: string, position: number, by: RoomPerson): void {
  db.prepare("INSERT INTO marks (room_id, movie_id, position, by_id, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    roomId,
    movieId,
    position,
    by.id,
    by.name,
    Date.now(),
  );
}

/** Takes this person's last mark back; where it was, or null when they have none. */
export function forgetLastMark(db: Database, roomId: string, by: string): number | null {
  const last = db
    .query<{ id: number; position: number }, [string, string, number]>(
      "SELECT id, position FROM marks WHERE room_id = ? AND by_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1",
    )
    .get(roomId, by, Date.now() - 10_000);
  if (!last) return null;
  db.prepare("DELETE FROM marks WHERE id = ?").run(last.id);
  return last.position;
}

/** What this person marked in the room, oldest first. */
export function roomMarks(db: Database, roomId: string, by: string): RoomMark[] {
  return db.query<RoomMark, [string, string]>("SELECT position FROM marks WHERE room_id = ? AND by_id = ? ORDER BY id").all(roomId, by);
}

export function createDemoBackend(
  db: Database,
  opts: {
    now?: () => number;
    currentSearch?: () => string;
    summary?: (room: RoomSummary) => RoomSummary;
    notify?: (roomId: string, msg: Extract<RoomServerMsg, { type: "subtitle" | "subtitleRemoved" | "ended" }>) => void;
    still?: (film: DemoFilm) => Promise<Blob | null>;
  } = {},
): DemoHandler {
  const nowFn = opts.now ?? (() => Date.now());
  const currentSearch = opts.currentSearch ?? (() => (typeof location !== "undefined" ? location.search : ""));

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();
    const origin = url.origin;

    if (method === "GET" && path === "/api/health") {
      return json({
        ok: true,
        rooms: true,
        gpu: false,
        songs: true,
        library: { count: DEMO_FILMS.length },
      });
    }

    if (method === "GET" && path === "/api/search") {
      const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const hits = DEMO_FILMS.filter((f) => {
        if (!q) return true;
        return `${f.info.title} ${f.info.year ?? ""}`.toLowerCase().includes(q);
      }).map((f) => ({
        id: f.info.id,
        title: f.info.title,
        year: f.info.year,
        ext: f.ext,
        size: f.info.size,
      }));
      return json(hits);
    }

    if (method === "POST" && path === "/api/rescan") {
      return json({ count: DEMO_FILMS.length });
    }

    if (path === "/api/rooms" && method === "GET") {
      const rows = db.query<RoomRow, []>("SELECT id, movie_id, started_at FROM rooms ORDER BY started_at DESC").all();
      const list: RoomSummary[] = rows
        .map((r) => {
          const film = FILM_BY_ID.get(r.movie_id);
          return film ? toSummary(r, film, origin) : null;
        })
        .filter((x): x is RoomSummary => x !== null);
      return json(opts.summary ? list.map(opts.summary) : list);
    }

    if (path === "/api/rooms" && method === "POST") {
      const body = (await req.json().catch(() => null)) as { movieId?: unknown } | null;
      if (!body || typeof body.movieId !== "string") return error(400, "movieId is required");
      const film = FILM_BY_ID.get(body.movieId);
      if (!film) return error(404, "movie not found");
      const existing = db.query<RoomRow, [string]>("SELECT id, movie_id, started_at FROM rooms WHERE movie_id = ?").get(film.info.id);
      if (existing) return json(toSummary(existing, film, origin));
      const id = makeRoomId();
      const started = nowFn();
      db.prepare("INSERT INTO rooms (id, movie_id, started_at) VALUES (?, ?, ?)").run(id, film.info.id, started);
      return json(toSummary({ id, movie_id: film.info.id, started_at: started }, film, origin), 201);
    }

    const roomDelete = /^\/api\/rooms\/([^/]+)$/.exec(path);
    if (roomDelete && method === "DELETE") {
      const id = decodeURIComponent(roomDelete[1]);
      const res = db.prepare("DELETE FROM rooms WHERE id = ?").run(id);
      if (res.changes) opts.notify?.(id, { type: "ended" });
      return res.changes > 0 ? json({ ok: true }) : error(404, "room not found");
    }

    const testAction = /^\/api\/rooms\/([^/]+)\/(test-ticket|test-viewer)$/.exec(path);
    if (testAction && method === "POST") {
      const id = decodeURIComponent(testAction[1]);
      const row = getRoomRow(db, id);
      if (!row) return error(404, "room not found");
      const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
      const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim().slice(0, 32) : "Guest";
      return json({ url: `${origin}/w/${id}?as=${encodeURIComponent(name)}` });
    }

    const roomInfoMatch = /^\/w\/([^/]+)\/info$/.exec(path);
    if (roomInfoMatch && method === "GET") {
      const id = decodeURIComponent(roomInfoMatch[1]);
      const row = getRoomRow(db, id);
      if (!row) return error(404, "room not found");
      const film = FILM_BY_ID.get(row.movie_id);
      if (!film) return error(404, "movie not found");
      const info: RoomInfo = {
        id: row.id,
        film: row.movie_id,
        findSubtitles: true,
        title: film.info.title,
        year: film.info.year,
        duration: film.info.duration,
        video: film.info.video,
        audio: film.info.audio,
        subtitles: [...film.info.subtitles, ...downloads(db, film).map((d) => d.track)],
        direct: true,
        qualities: [],
        you: viewerFromQuery(currentSearch()),
        songs: true,
        originalLang: film.info.originalLang,
        defaultSubtitle: film.info.defaultSubtitle,
      };
      return json(info);
    }

    const movieStillMatch = /^\/api\/movies\/([^/]+)\/still$/.exec(path);
    if (movieStillMatch && method === "GET") {
      const film = FILM_BY_ID.get(decodeURIComponent(movieStillMatch[1]));
      const picture = film ? await opts.still?.(film).catch(() => null) : null;
      return picture ? new Response(picture, { headers: { "content-type": "image/jpeg" } }) : error(404, "No picture");
    }

    const roomStillMatch = /^\/w\/([^/]+)\/still$/.exec(path);
    if (roomStillMatch && method === "GET") {
      const id = decodeURIComponent(roomStillMatch[1]);
      const film = FILM_BY_ID.get(getRoomRow(db, id)?.movie_id ?? "");
      const picture = film ? await opts.still?.(film).catch(() => null) : null;
      return picture ? new Response(picture, { headers: { "content-type": "image/jpeg" } }) : error(404, "No picture");
    }

    const media = /^\/w\/([^/]+)\/(subtitles|media\/subs|media\/session)(?:\/([^/]+))?$/.exec(path);
    if (media) {
      const [, id, route, key] = media;
      const row = getRoomRow(db, id);
      const film = row && FILM_BY_ID.get(row.movie_id);
      if (!film) return error(404, "room not found");
      const movie = film.info.id;

      if (route === "subtitles") {
        if (!key && method === "GET") {
          const lang = url.searchParams.get("lang");
          return json(
            editions(film)
              .map((e) => e.result)
              .filter((f) => f.lang === lang),
          );
        }
        if (!key && method === "POST") {
          const body = (await req.json().catch(() => null)) as { fileId?: unknown } | null;
          const file = editions(film).find((e) => e.result.fileId === body?.fileId);
          if (!file) return error(400, "Choose a file offered for this film");
          const change = db
            .prepare(
              "INSERT INTO downloads(movie_id, file_id, ready) VALUES (?, ?, ?) ON CONFLICT(file_id) DO UPDATE SET removed = 0 WHERE removed = 1",
            )
            .run(movie, file.result.fileId, nowFn() + MATCH_MS);
          if (change.changes) opts.notify?.(id, { type: "subtitle", track: file.track, by: viewerFromQuery(currentSearch()) });
          return json(file.track);
        }
        if (key && method === "DELETE") {
          const file = downloads(db, film).find((d) => d.track.key === key);
          if (!file) return error(404, "subtitle not found");
          db.prepare("UPDATE downloads SET removed = 1 WHERE file_id = ?").run(file.result.fileId);
          opts.notify?.(id, { type: "subtitleRemoved", key });
          return json({ ok: true });
        }
      }

      if (route === "media/subs" && method === "GET" && key) {
        const headers = new Headers({ "content-type": "text/vtt; charset=utf-8" });
        if (Object.hasOwn(film.subtitlesVtt, key)) return new Response(film.subtitlesVtt[key], { headers });
        const file = downloads(db, film, true).find((d) => d.track.key === key);
        if (!file) return error(404, "subtitle not found");
        const timed = file.ready <= nowFn();
        if (timed) headers.set("x-subtitles-timed", String(file.correction));
        else headers.set("x-demo-match-at", String(file.ready));
        return new Response(timed ? shiftVtt(file.source, file.correction) : file.source, { headers });
      }

      if (route === "media/session") {
        if (method === "POST") {
          const body = (await req.json().catch(() => null)) as { audio?: unknown } | null;
          if (body?.audio !== 2) return error(409, "This browser needs H.264 playback for the demo");
        } else if (method !== "GET" || key !== movie) return error(404, "session not found");
        return json({
          id: movie,
          url: `/media/${movie}.m3u8`,
          mode: "remux",
          start: 0,
          remuxed: film.info.duration,
          offset: 0,
          done: true,
          error: null,
        } satisfies SessionInfo);
      }
    }

    return error(404, "not found");
  };
}
