// The mirrored webcam as the scene background (SPEC.md 4.1). A real scene background, so
// translucent materials refract the user behind the form. Cover-fitted like a mirror.

import * as THREE from 'three';
import { coverFit, coverTransform } from '../tracking/videoFit';

export class VideoBackdrop {
  private videoTex: THREE.VideoTexture | null = null;
  private active = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly video: HTMLVideoElement,
    private readonly fallback: THREE.Color,
  ) {}

  /** The camera image as the scene draws it, or null before the first frame. */
  get texture(): THREE.Texture | null {
    return this.active ? this.videoTex : null;
  }

  setActive(on: boolean): void {
    this.active = on;
    if (!on) {
      this.scene.background = this.fallback;
      this.scene.backgroundIntensity = 1;
    }
  }

  /** Call once per rendered frame. */
  update(viewW: number, viewH: number): void {
    const v = this.video;
    if (!this.active || v.readyState < v.HAVE_CURRENT_DATA || !v.videoWidth) return;
    this.videoTex ??= Object.assign(new THREE.VideoTexture(v), { colorSpace: THREE.SRGBColorSpace });
    const tex = this.videoTex;
    const t = coverTransform(coverFit(v.videoWidth, v.videoHeight, viewW, viewH), true);
    tex.repeat.set(t.repeatX, t.repeatY);
    tex.offset.set(t.offsetX, t.offsetY);
    this.scene.background = tex;
    this.scene.backgroundIntensity = 1;
  }
}
