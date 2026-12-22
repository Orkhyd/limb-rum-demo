import type { RoomInfo, RoomMark, RoomPerson, RoomSummary } from "../src/types.ts";
import { DEMO_FILMS, type DemoFilm, FILM_BY_ID } from "./catalog.ts";
import type { DemoHandler } from "./kit/fetch-bridge.ts";
import type { Database } from "./kit/sqlite.ts";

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
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "alex";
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
  recordMark(db, DEFAULT_ROOM_ID, "nocturne-station-9", 9.4, CAMILLE);
  recordMark(db, DEFAULT_ROOM_ID, "nocturne-station-9", 24.2, SACHA);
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

export function roomMarks(db: Database, roomId: string): RoomMark[] {
  return db
    .query<{ position: number; by_id: string; by_name: string }, [string]>(
      "SELECT position, by_id, by_name FROM marks WHERE room_id = ? ORDER BY id",
    )
    .all(roomId)
    .map((m) => ({ position: m.position, by: { id: m.by_id, name: m.by_name, avatarUrl: null } }));
}

export function createDemoBackend(
  db: Database,
  opts: {
    now?: () => number;
    viewerCount?: (roomId: string) => number;
    currentSearch?: () => string;
    still?: (film: DemoFilm, at: number) => Promise<Blob | null>;
  } = {},
): DemoHandler {
  const nowFn = opts.now ?? (() => Date.now());
  const viewerCount = opts.viewerCount ?? (() => 2);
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
        gpu: true,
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
          if (!film) return null;
          return {
            id: r.id,
            movieId: r.movie_id,
            title: film.info.title,
            viewers: viewerCount(r.id),
            inviteUrl: `${origin}/w/${r.id}`,
            started: r.started_at,
          };
        })
        .filter((x): x is RoomSummary => x !== null);
      return json(list);
    }

    if (path === "/api/rooms" && method === "POST") {
      const body = (await req.json().catch(() => null)) as { movieId?: unknown } | null;
      if (!body || typeof body.movieId !== "string") return error(400, "movieId is required");
      const film = FILM_BY_ID.get(body.movieId);
      if (!film) return error(404, "movie not found");
      const existing = db.query<RoomRow, [string]>("SELECT id, movie_id, started_at FROM rooms WHERE movie_id = ?").get(film.info.id);
      if (existing) {
        return json({
          id: existing.id,
          movieId: existing.movie_id,
          title: film.info.title,
          viewers: viewerCount(existing.id),
          inviteUrl: `${origin}/w/${existing.id}`,
          started: existing.started_at,
        } satisfies RoomSummary);
      }
      const id = makeRoomId();
      const started = nowFn();
      db.prepare("INSERT INTO rooms (id, movie_id, started_at) VALUES (?, ?, ?)").run(id, film.info.id, started);
      return json(
        {
          id,
          movieId: film.info.id,
          title: film.info.title,
          viewers: viewerCount(id),
          inviteUrl: `${origin}/w/${id}`,
          started,
        } satisfies RoomSummary,
        201,
      );
    }

    const roomDelete = /^\/api\/rooms\/([^/]+)$/.exec(path);
    if (roomDelete && method === "DELETE") {
      const id = decodeURIComponent(roomDelete[1]);
      const res = db.prepare("DELETE FROM rooms WHERE id = ?").run(id);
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
        title: film.info.title,
        year: film.info.year,
        duration: film.info.duration,
        video: film.info.video,
        audio: film.info.audio,
        subtitles: film.info.subtitles,
        direct: true,
        qualities: [],
        you: viewerFromQuery(currentSearch()),
        songs: true,
        originalLang: film.info.originalLang,
        defaultSubtitle: film.info.defaultSubtitle,
      };
      return json(info);
    }

    const roomStillMatch = /^\/w\/([^/]+)\/still$/.exec(path);
    if (roomStillMatch && method === "GET") {
      const id = decodeURIComponent(roomStillMatch[1]);
      const film = FILM_BY_ID.get(getRoomRow(db, id)?.movie_id ?? "");
      const at = id === DEFAULT_ROOM_ID ? DEFAULT_ROOM_POSITION : 2;
      const picture = film ? await opts.still?.(film, at).catch(() => null) : null;
      return picture ? new Response(picture, { headers: { "content-type": "image/jpeg" } }) : error(404, "No picture");
    }

    const roomSubsMatch = /^\/w\/([^/]+)\/media\/subs\/([^/]+)$/.exec(path);
    if (roomSubsMatch && method === "GET") {
      const id = decodeURIComponent(roomSubsMatch[1]);
      const row = getRoomRow(db, id);
      if (!row) return error(404, "room not found");
      const film = FILM_BY_ID.get(row.movie_id);
      if (!film) return error(404, "movie not found");
      const vtt = film.subtitlesVtt[decodeURIComponent(roomSubsMatch[2])];
      if (!vtt) return error(404, "subtitle not found");
      return new Response(vtt, { headers: { "content-type": "text/vtt; charset=utf-8" } });
    }

    const roomSessionMatch = /^\/w\/([^/]+)\/media\/session$/.exec(path);
    if (roomSessionMatch && method === "POST") {
      return error(409, "Static demo plays the bundled H.264 reels directly without server transcoding");
    }

    return error(404, "not found");
  };
}
