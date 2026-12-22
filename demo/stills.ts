import type { DemoFilm } from "./catalog.ts";

const HEIGHT = 540;
const SEEK_TIMEOUT_MS = 6000;
const PAINT_TIMEOUT_MS = 400;

function once(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`no ${event}`)), SEEK_TIMEOUT_MS);
    video.addEventListener(
      event,
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const nextPicture = (video: HTMLVideoElement) => new Promise<void>((resolve) => video.requestVideoFrameCallback(() => resolve()));

export async function demoStill(film: DemoFilm, at: number): Promise<Blob | null> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.tabIndex = -1;
  video.setAttribute("aria-hidden", "true");
  // Safari draws a video that is not in the page as black.
  video.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none";
  document.body.append(video);
  try {
    const loaded = once(video, "loadeddata");
    video.src = film.mediaPath;
    video.load();
    await loaded;
    const painted = nextPicture(video);
    const seeked = once(video, "seeked");
    video.currentTime = at;
    await seeked;
    await Promise.race([painted, pause(PAINT_TIMEOUT_MS)]);
    const canvas = document.createElement("canvas");
    canvas.height = HEIGHT;
    canvas.width = Math.round((HEIGHT * video.videoWidth) / video.videoHeight);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  } finally {
    video.removeAttribute("src");
    video.load();
    video.remove();
  }
}
