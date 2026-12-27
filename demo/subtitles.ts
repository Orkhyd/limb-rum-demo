import { shiftVtt } from "../public/subtitle-track.ts";
import type { FoundSubtitle, SubtitleTrack } from "../src/types.ts";
import { DEMO_FILMS, type DemoFilm } from "./catalog.ts";
import type { Database } from "./kit/sqlite.ts";

// Translations use the same line breaks as the original reels. No subtitle service or API key leaves the browser.
const translations: Record<string, Record<string, string>> = {
  "nocturne-station-9": {
    es: "El último tren no para aquí.|Antes sí.|¿Qué hora tienes?|Las nueve y nueve. Siempre son las nueve y nueve.|Si subo, no volveré.|Entonces deja la maleta.|Dijiste que el mar estaba a dos horas.|Lo estaba. Antes de que cambiara la marea.|Estación nueve. Fin de trayecto.|Cuidado con el escalón.",
    de: "Der letzte Zug hält hier nicht.|Früher schon.|Wie spät ist es bei dir?|Neun nach neun. Immer neun nach neun.|Wenn ich einsteige, komme ich nicht zurück.|Dann lass den Koffer hier.|Du sagtest, das Meer sei zwei Stunden entfernt.|War es auch. Bevor die Flut kam.|Station neun. Endstation.|Vorsicht an der Bahnsteigkante.",
    it: "L’ultimo treno non ferma qui.|Una volta sì.|Che ore sono?|Le nove e nove. Sono sempre le nove e nove.|Se salgo, non tornerò.|Allora lascia la valigia.|Dicevi che il mare era a due ore.|Lo era. Prima che cambiasse la marea.|Stazione nove. Capolinea.|Attenzione al gradino.",
    ja: "終電はここには止まらない。|昔は止まった。|今、何時？|９時９分。いつも９時９分だ。|乗ったら、もう戻らない。|なら、かばんを置いていけ。|海まで２時間と言ったよね。|潮が変わる前はね。|第九駅、終点です。|足元にご注意ください。",
  },
  "soleil-de-minuit": {
    es: "El faro barre la bahía cada cuatro segundos.|A esta hora, el horizonte aún es de cobre.|La pleamar borra las marcas del dique.|Se oyen las campanas del puerto antes de ver las velas.|Antes del alba, la costa se vuelve azul.|Sol de medianoche — Rollo 02.",
    de: "Alle vier Sekunden streift das Licht die Bucht.|Der Horizont schimmert noch kupferfarben.|Die Flut verwischt die Spuren am Deich.|Die Hafenglocken hört man lange vor den Segeln.|Vor Tagesanbruch wird die Küste schieferblau.|Mitternachtssonne — Rolle 02.",
    it: "Il faro illumina la baia ogni quattro secondi.|A quest’ora l’orizzonte è ancora di rame.|L’alta marea cancella i segni sulla diga.|Si sentono le campane del porto prima di vedere le vele.|Prima dell’alba la costa si tinge di blu.|Sole di mezzanotte — Bobina 02.",
    ja: "４秒ごとに灯台の光が湾を照らす。|水平線はまだ銅色だ。|満潮が堤防の目印を消す。|帆が見える前に港の鐘が聞こえる。|夜明け前に海岸は青く染まる。|真夜中の太陽 — 第２巻。",
  },
  "kinetoscope-study-4": {
    es: "Diafragma abierto. Veinticuatro fotogramas por segundo.|Cada hoja del obturador detiene la luz.|El movimiento es memoria cosida entre sombras.|Retrocede un fotograma para ver la costura.|Último rollo. Fin del estudio cuatro.",
    de: "Blende offen. Vierundzwanzig Bilder pro Sekunde.|Jede Verschlusslamelle hält das Licht an.|Bewegung ist Erinnerung, im Dunkeln vernäht.|Ein Bild zurück und man sieht die Naht.|Letzte Rolle. Ende der vierten Studie.",
    it: "Diaframma aperto. Ventiquattro fotogrammi al secondo.|Ogni lamella ferma la luce.|Il movimento è memoria cucita tra intervalli bui.|Torna indietro di un fotogramma per vedere la cucitura.|Ultima bobina. Fine dello studio quattro.",
    ja: "絞り開放。毎秒２４コマ。|シャッターの羽根が光を静止させる。|動きとは暗闇の間を縫い合わせた記憶だ。|１コマ戻ると継ぎ目が見える。|最終巻。習作第４番、終わり。",
  },
};

export const MATCH_MS = 3200;
export type Edition = { result: FoundSubtitle; track: SubtitleTrack; source: string; correction: number };

export function editions(film: DemoFilm): Edition[] {
  const { id, title, year } = film.info;
  const base = (DEMO_FILMS.indexOf(film) + 1) * 1000;
  const english = film.subtitlesVtt[id === "soleil-de-minuit" ? "e3" : "e2"];
  const french = film.subtitlesVtt[id === "soleil-de-minuit" ? "e2" : "e3"];
  const files: Record<string, string> = { en: english, fr: french };
  for (const [lang, text] of Object.entries(translations[id])) {
    const lines = text.split("|");
    files[lang] = english.replace(/(--> [\d:.]+\n).+/g, (_, time) => time + lines.shift());
  }
  return Object.entries(files).flatMap(([lang, vtt], i) =>
    ["Festival cut", "Restoration"].map((label, j) => {
      const fileId = base + i * 10 + j + 1;
      const correction = j ? 0.625 : -1.375;
      return {
        result: {
          fileId,
          lang,
          release: `${title} (${year}) · ${label} · ${j ? "BluRay" : "WEB-DL"}`,
          downloads: (j ? 397 : 3421) - 53 * i + base / 20,
          matches: false,
          sameRelease: !j,
          deaf: false,
          forced: false,
          machine: false,
        },
        track: { key: `d${fileId}`, lang, kind: "download", codec: "subrip", title: label, forced: false, text: true },
        // Give each cut its own lead-in. Matching uses the bundled dialogue times as a stand-in for voice detection.
        source: shiftVtt(vtt, -correction),
        correction,
      };
    }),
  );
}

export function downloads(db: Database, film: DemoFilm, includeRemoved = false) {
  const rows = db
    .query<{ file_id: number; ready: number; removed: number }, [string]>(
      "SELECT file_id, ready, removed FROM downloads WHERE movie_id = ?",
    )
    .all(film.info.id);
  return editions(film).flatMap((edition) => {
    const row = rows.find((r) => r.file_id === edition.result.fileId);
    return row && (!row.removed || includeRemoved) ? [{ ...edition, ready: row.ready }] : [];
  });
}
