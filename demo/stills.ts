import type { DemoFilm } from "./catalog.ts";

export const poster = (film: DemoFilm) => `/media/${film.info.id}-poster.jpg`;

// These reels have title cards. Use their key art so the Join heading never covers the same words on screen.
export async function demoStill(film: DemoFilm): Promise<Blob | null> {
  const response = await fetch(poster(film));
  return response.ok ? response.blob() : null;
}
