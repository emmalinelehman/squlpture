// Low-light warning (SPEC.md 4.7): hand tracking gets unreliable in a dark room.
// The brightness is measured in the page from a tiny copy of the frame, which is then discarded.

/** Mean brightness 0..255 of RGBA pixels (Rec. 601 luma). */
export function meanLuma(rgba: ArrayLike<number>): number {
  let sum = 0;
  const n = Math.floor(rgba.length / 4);
  for (let i = 0; i < n; i++) sum += 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  return n ? sum / n : 0;
}

/** Warn below LOW, stop warning above OK (hysteresis so it doesn't flicker). */
export const LOW_LIGHT = 45;
export const OK_LIGHT = 60;

export function isLowLight(luma: number, wasLow: boolean): boolean {
  return wasLow ? luma < OK_LIGHT : luma < LOW_LIGHT;
}

/** Samples the video about once a second. */
export class LightMeter {
  low = false;
  private last = -Infinity;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D | null;

  constructor() {
    this.canvas.width = 32;
    this.canvas.height = 18;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  update(video: HTMLVideoElement, nowMs: number): boolean {
    if (!this.ctx || nowMs - this.last < 1000 || video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth) return this.low;
    this.last = nowMs;
    try {
      this.ctx.drawImage(video, 0, 0, 32, 18);
      this.low = isLowLight(meanLuma(this.ctx.getImageData(0, 0, 32, 18).data), this.low);
    } catch { /* leave the last reading */ }
    return this.low;
  }

  reset(): void {
    this.low = false;
    this.last = -Infinity;
  }
}
