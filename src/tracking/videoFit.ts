// The webcam fills the window like a mirror: scaled to cover, cropped, flipped left-right.
// These functions keep the drawn video and the landmark coordinates in agreement. Pure.

/** Fraction of the video's width and height that is visible when it covers the view. */
export type CoverFit = { sx: number; sy: number };

export function coverFit(videoW: number, videoH: number, viewW: number, viewH: number): CoverFit {
  const va = videoW / videoH, wa = viewW / viewH;
  return va > wa ? { sx: wa / va, sy: 1 } : { sx: 1, sy: va / wa };
}

/** Raw video coordinates (MediaPipe's normalized x, y: 0..1, y down, unmirrored) to
 *  view coordinates (0..1, y down) on the mirrored, cover-fitted display. */
export function rawToView(x: number, y: number, fit: CoverFit, mirrored = true): { u: number; v: number } {
  const xd = mirrored ? 1 - x : x;
  return { u: (xd - (1 - fit.sx) / 2) / fit.sx, v: (y - (1 - fit.sy) / 2) / fit.sy };
}

/** Texture repeat/offset that draws the video cover-fitted and mirrored on a full-view plane
 *  with UVs from (0, 0) bottom-left to (1, 1) top-right (Three.js background, flipY textures). */
export function coverTransform(fit: CoverFit, mirrored = true): { repeatX: number; repeatY: number; offsetX: number; offsetY: number } {
  return mirrored
    ? { repeatX: -fit.sx, offsetX: (1 + fit.sx) / 2, repeatY: fit.sy, offsetY: (1 - fit.sy) / 2 }
    : { repeatX: fit.sx, offsetX: (1 - fit.sx) / 2, repeatY: fit.sy, offsetY: (1 - fit.sy) / 2 };
}
