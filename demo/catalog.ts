import type { MovieInfo, Song } from "../src/types.ts";

export type DemoFilm = {
  info: MovieInfo;
  ext: string;
  mediaPath: string;
  subtitlesVtt: Record<string, string>;
  songs: Song[];
};

function coverSvg(bg: string, fg: string, glyph: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="12" fill="${bg}"/><circle cx="48" cy="48" r="30" fill="none" stroke="${fg}" stroke-width="2" opacity="0.55"/><circle cx="48" cy="48" r="8" fill="${fg}" opacity="0.85"/><text x="48" y="84" text-anchor="middle" font-family="monospace" font-size="11" fill="${fg}">${glyph}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const NOCTURNE_EN_VTT = `WEBVTT

00:00:01.200 --> 00:00:05.800
Platform nine stays empty after midnight.

00:00:06.500 --> 00:00:11.800
Only the sodium lamps keep counting the seconds.

00:00:14.800 --> 00:00:20.400
The last express always arrives three frames late.

00:00:21.500 --> 00:00:27.200
If you miss the green signal, you wait until morning.

00:00:29.000 --> 00:00:35.000
Signal cleared. Doors closing along the corridor.

00:00:36.200 --> 00:00:40.800
Nocturne at Station 9 — Reel 01.
`;

const NOCTURNE_FR_VTT = `WEBVTT

00:00:01.200 --> 00:00:05.800
Le quai numéro neuf reste vide après minuit.

00:00:06.500 --> 00:00:11.800
Seules les lampes au sodium comptent encore les secondes.

00:00:14.800 --> 00:00:20.400
Le dernier express arrive toujours trois images en retard.

00:00:21.500 --> 00:00:27.200
Si tu rates le feu vert, tu attends jusqu'au matin.

00:00:29.000 --> 00:00:35.000
Voie libre. Fermeture des portes le long du couloir.

00:00:36.200 --> 00:00:40.800
Nocturne at Station 9 — Bobine 01.
`;

const SOLEIL_FR_VTT = `WEBVTT

00:00:01.000 --> 00:00:05.500
Le phare balaye la baie toutes les quatre secondes.

00:00:06.200 --> 00:00:11.000
À cette heure-ci, l'horizon garde encore la couleur du cuivre.

00:00:13.000 --> 00:00:18.200
La marée haute efface les repères sur la digue.

00:00:19.000 --> 00:00:23.500
On entend les cloches du port bien avant de voir les voiles.

00:00:25.200 --> 00:00:30.500
Avant l'aube, toute la côte bascule dans le bleu.

00:00:31.500 --> 00:00:35.000
Soleil de Minuit — Bobine 02.
`;

const SOLEIL_EN_VTT = `WEBVTT

00:00:01.000 --> 00:00:05.500
The lighthouse sweeps the bay every four seconds.

00:00:06.200 --> 00:00:11.000
At this hour, the horizon still holds the colour of copper.

00:00:13.000 --> 00:00:18.200
High tide erases every mark along the seawall.

00:00:19.000 --> 00:00:23.500
You hear the harbour bells long before the sails appear.

00:00:25.200 --> 00:00:30.500
Before dawn, the whole coastline turns to slate blue.

00:00:31.500 --> 00:00:35.000
Soleil de Minuit — Reel 02.
`;

const KINETOSCOPE_EN_VTT = `WEBVTT

00:00:01.000 --> 00:00:05.500
Aperture open. Twenty-four frames per second.

00:00:06.200 --> 00:00:09.600
Every shutter blade divides light into stillness.

00:00:11.000 --> 00:00:15.800
Motion is only memory stitched across dark intervals.

00:00:16.500 --> 00:00:19.600
Step one frame back to see the seam.

00:00:21.200 --> 00:00:26.000
Final reel. End of study four.
`;

const KINETOSCOPE_FR_VTT = `WEBVTT

00:00:01.000 --> 00:00:05.500
Ouverture complète. Vingt-quatre images par seconde.

00:00:06.200 --> 00:00:09.600
Chaque pale d'obturateur découpe la lumière en silence.

00:00:11.000 --> 00:00:15.800
Le mouvement n'est qu'un souvenir cousu entre deux noirs.

00:00:16.500 --> 00:00:19.600
Recule d'une image pour voir la couture.

00:00:21.200 --> 00:00:26.000
Dernière bobine. Fin de l'étude numéro quatre.
`;

export const DEMO_FILMS: readonly DemoFilm[] = [
  {
    info: {
      id: "nocturne-station-9",
      title: "Nocturne at Station 9",
      year: 2024,
      rel: "Nocturne at Station 9 (2024)/Nocturne.at.Station.9.2024.mp4",
      size: 1_480_000_000,
      duration: 42,
      bitrate: 1850,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      video: {
        index: 0,
        codec: "h264",
        profile: "Main",
        pixFmt: "yuv420p",
        width: 960,
        height: 540,
        fps: 24,
        bitDepth: 8,
        hdr: false,
        colorTransfer: "bt709",
        tag: "avc1",
        copyable: true,
      },
      audio: [
        {
          index: 1,
          codec: "aac",
          lang: "eng",
          channels: 2,
          title: "Original Stereo",
          default: true,
          webPlayable: true,
          original: true,
        },
      ],
      subtitles: [
        { key: "e2", kind: "embedded", codec: "webvtt", lang: "eng", title: "English", forced: false, text: true },
        { key: "e3", kind: "embedded", codec: "webvtt", lang: "fre", title: "Français", forced: false, text: true },
      ],
      direct: true,
      originalLang: "en",
      defaultSubtitle: null,
    },
    ext: "mp4",
    mediaPath: "/media/nocturne-station-9.mp4",
    subtitlesVtt: { e2: NOCTURNE_EN_VTT, e3: NOCTURNE_FR_VTT },
    songs: [
      {
        id: 101,
        start: 0,
        end: 14,
        artist: "Mireille K.",
        title: "Sodium Lamps (Platform Theme)",
        album: "Nocturne at Station 9 OST",
        year: 2024,
        coverArt: coverSvg("#111827", "#ffbc00", "ACT I"),
        url: null,
      },
      {
        id: 102,
        start: 14,
        end: 28,
        artist: "Atelier Ferroviaire",
        title: "Last Express Pulse",
        album: "Nocturne at Station 9 OST",
        year: 2024,
        coverArt: coverSvg("#2b1d12", "#f59e0b", "ACT II"),
        url: null,
      },
      {
        id: 103,
        start: 28,
        end: 42,
        artist: "Mireille K.",
        title: "Green Signal Reprise",
        album: "Nocturne at Station 9 OST",
        year: 2024,
        coverArt: coverSvg("#241016", "#fb7185", "ACT III"),
        url: null,
      },
    ],
  },
  {
    info: {
      id: "soleil-de-minuit",
      title: "Soleil de Minuit",
      year: 2025,
      rel: "Soleil de Minuit (2025)/Soleil.de.Minuit.2025.mp4",
      size: 1_240_000_000,
      duration: 36,
      bitrate: 1720,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      video: {
        index: 0,
        codec: "h264",
        profile: "Main",
        pixFmt: "yuv420p",
        width: 960,
        height: 540,
        fps: 24,
        bitDepth: 8,
        hdr: false,
        colorTransfer: "bt709",
        tag: "avc1",
        copyable: true,
      },
      audio: [
        {
          index: 1,
          codec: "aac",
          lang: "fre",
          channels: 2,
          title: "Version originale",
          default: true,
          webPlayable: true,
          original: true,
        },
      ],
      subtitles: [
        { key: "e2", kind: "embedded", codec: "webvtt", lang: "fre", title: "Français", forced: false, text: true },
        { key: "e3", kind: "embedded", codec: "webvtt", lang: "eng", title: "English", forced: false, text: true },
      ],
      direct: true,
      originalLang: "fr",
      defaultSubtitle: null,
    },
    ext: "mp4",
    mediaPath: "/media/soleil-de-minuit.mp4",
    subtitlesVtt: { e2: SOLEIL_FR_VTT, e3: SOLEIL_EN_VTT },
    songs: [
      {
        id: 201,
        start: 0,
        end: 18,
        artist: "Ensemble Littoral",
        title: "Le Phare de Cuivre",
        album: "Soleil de Minuit",
        year: 2025,
        coverArt: coverSvg("#2e1810", "#f97316", "PHARE"),
        url: null,
      },
      {
        id: 202,
        start: 18,
        end: 36,
        artist: "Ensemble Littoral",
        title: "Marée Haute",
        album: "Soleil de Minuit",
        year: 2025,
        coverArt: coverSvg("#0e1a28", "#38bdf8", "AUBE"),
        url: null,
      },
    ],
  },
  {
    info: {
      id: "kinetoscope-study-4",
      title: "Kinetoscope Study No. 4",
      year: 2023,
      rel: "Kinetoscope Study No. 4 (2023)/Kinetoscope.Study.04.2023.mp4",
      size: 960_000_000,
      duration: 30,
      bitrate: 1580,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      video: {
        index: 0,
        codec: "h264",
        profile: "Main",
        pixFmt: "yuv420p",
        width: 960,
        height: 540,
        fps: 24,
        bitDepth: 8,
        hdr: false,
        colorTransfer: "bt709",
        tag: "avc1",
        copyable: true,
      },
      audio: [
        {
          index: 1,
          codec: "aac",
          lang: "jpn",
          channels: 2,
          title: "Original Mono Mix",
          default: true,
          webPlayable: true,
          original: true,
        },
      ],
      subtitles: [
        { key: "e2", kind: "embedded", codec: "webvtt", lang: "eng", title: "English", forced: false, text: true },
        { key: "e3", kind: "embedded", codec: "webvtt", lang: "fre", title: "Français", forced: false, text: true },
      ],
      direct: true,
      originalLang: "ja",
      defaultSubtitle: "e2",
    },
    ext: "mp4",
    mediaPath: "/media/kinetoscope-study-4.mp4",
    subtitlesVtt: { e2: KINETOSCOPE_EN_VTT, e3: KINETOSCOPE_FR_VTT },
    songs: [
      {
        id: 301,
        start: 0,
        end: 15,
        artist: "Kenji Sato",
        title: "Aperture Study I",
        album: "Kinetoscope Works",
        year: 2023,
        coverArt: coverSvg("#17171a", "#e5e7eb", "MONO"),
        url: null,
      },
      {
        id: 302,
        start: 15,
        end: 30,
        artist: "Kenji Sato",
        title: "Shutter Cadence",
        album: "Kinetoscope Works",
        year: 2023,
        coverArt: coverSvg("#222328", "#ffbc00", "24FPS"),
        url: null,
      },
    ],
  },
];

export const FILM_BY_ID = new Map<string, DemoFilm>(DEMO_FILMS.map((f) => [f.info.id, f]));

export function findSongAt(movieId: string, position: number): Song | null {
  const film = FILM_BY_ID.get(movieId);
  if (!film) return null;
  return film.songs.find((s) => position >= s.start && position <= s.end) ?? film.songs[0] ?? null;
}

export function avatarSvg(name: string, bg: string, fg: string): string {
  const initial = (name.trim()[0] ?? "V").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="32" fill="${bg}"/><text x="32" y="42" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700" font-size="28" fill="${fg}">${initial}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
