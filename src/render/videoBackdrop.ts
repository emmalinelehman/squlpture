// The mirrored webcam as the scene background (SPEC.md 4.1). A real scene background, so
// translucent materials refract the user behind the form. Cover-fitted like a mirror.

import * as THREE from 'three';
import { coverFit, coverTransform } from '../tracking/videoFit';

/** off = the plain feed; low and high soften (blur and dim) a busy room so the form reads. */
export type BackdropLevel = 'off' | 'low' | 'high';

const LEVELS: Record<BackdropLevel, { width: number; blurPx: number; intensity: number }> = {
  off: { width: 0, blurPx: 0, intensity: 1 },
  low: { width: 320, blurPx: 2, intensity: 0.75 },
  high: { width: 200, blurPx: 3, intensity: 0.45 },
};

export class VideoBackdrop {
  private videoTex: THREE.VideoTexture | null = null;
  private canvasTex: THREE.CanvasTexture | null = null;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx = this.canvas.getContext('2d')!;
  private readonly hasFilter = 'filter' in this.ctx;
  private level: BackdropLevel = 'off';
  private active = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly video: HTMLVideoElement,
    private readonly fallback: THREE.Color,
  ) {}

  setActive(on: boolean): void {
    this.active = on;
    if (!on) {
      this.scene.background = this.fallback;
      this.scene.backgroundIntensity = 1;
    }
  }

  setLevel(level: BackdropLevel): void {
    this.level = level;
  }

  get currentLevel(): BackdropLevel {
    return this.level;
  }

  /** Call once per rendered frame. */
  update(viewW: number, viewH: number): void {
    const v = this.video;
    if (!this.active || v.readyState < v.HAVE_CURRENT_DATA || !v.videoWidth) return;
    const L = LEVELS[this.level];
    let tex: THREE.Texture;
    if (this.level === 'off') {
      this.videoTex ??= Object.assign(new THREE.VideoTexture(v), { colorSpace: THREE.SRGBColorSpace });
      tex = this.videoTex;
    } else {
      // draw small and blurred; bilinear upscaling adds more softness for free
      const w = L.width, h = Math.round((w * v.videoHeight) / v.videoWidth);
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.canvasTex?.dispose();
        this.canvasTex = null;
      }
      if (this.hasFilter) this.ctx.filter = `blur(${L.blurPx}px)`;
      // overdraw the edges so the blur doesn't pull in transparent black
      const m = L.blurPx * 2;
      this.ctx.drawImage(v, -m, -m, w + 2 * m, h + 2 * m);
      this.canvasTex ??= Object.assign(new THREE.CanvasTexture(this.canvas), { colorSpace: THREE.SRGBColorSpace });
      this.canvasTex.needsUpdate = true;
      tex = this.canvasTex;
    }
    const t = coverTransform(coverFit(v.videoWidth, v.videoHeight, viewW, viewH), true);
    tex.repeat.set(t.repeatX, t.repeatY);
    tex.offset.set(t.offsetX, t.offsetY);
    this.scene.background = tex;
    this.scene.backgroundIntensity = L.intensity;
  }
}
