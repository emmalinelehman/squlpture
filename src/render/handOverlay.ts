// The user's hands drawn in front of the form. The webcam image is the scene's background, so
// the form normally covers the hands that shape it. This draws the camera image again, on top
// of the form, only where the hands are: a soft mask built from the tracked landmarks.
//
// A webcam can't measure how far a hand is from the screen, so every tracked hand is drawn in
// front: a hand that is touching or reaching past the form is between it and the camera.
// Display only; camera frames never leave the browser.

import * as THREE from 'three';
import type { TrackedHand } from '../tracking/handTracker';
import { coverFit, rawToView } from '../tracking/videoFit';

/** The mask is drawn small and blurred, then stretched over the screen: soft edges for free. */
const MASK_W = 320;

/** [from, to, width as a fraction of the hand size] for every bone; the thumb a little wider */
const BONES: [number, number, number][] = [
  [0, 1, 0.42], [1, 2, 0.42], [2, 3, 0.38], [3, 4, 0.34],
  [5, 6, 0.32], [6, 7, 0.3], [7, 8, 0.28],
  [9, 10, 0.33], [10, 11, 0.31], [11, 12, 0.29],
  [13, 14, 0.31], [14, 15, 0.29], [15, 16, 0.27],
  [17, 18, 0.28], [18, 19, 0.26], [19, 20, 0.24],
];
const PALM = [0, 1, 5, 9, 13, 17];
/** a little wider than the hand, so the mask covers it while the landmarks lag a frame behind */
const GROW = 1.18;

export class HandOverlay {
  readonly mesh: THREE.Mesh;
  /** there is a hand to draw */
  active = false;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx = this.canvas.getContext('2d')!;
  private readonly mask = new THREE.CanvasTexture(this.canvas);
  private readonly material: THREE.ShaderMaterial;
  private seq = -1;

  constructor() {
    this.mask.generateMipmaps = false;
    this.mask.minFilter = this.mask.magFilter = THREE.LinearFilter;
    this.material = new THREE.ShaderMaterial({
      uniforms: { map: { value: null }, mask: { value: this.mask }, mapTransform: { value: new THREE.Matrix3() } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        uniform sampler2D mask;
        uniform mat3 mapTransform;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(map, (mapTransform * vec3(vUv, 1.0)).xy);
          gl_FragColor = vec4(c.rgb, texture2D(mask, vUv).r);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
    });
    // drawn only over the box around the hands (setBox), not the whole screen: a full-screen
    // pass every frame is real GPU time that hand tracking needs
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8; // over the form and the draw preview, under the fingertip dots and strokes
    this.mesh.visible = false;
  }

  /** Call every frame with the tracked hands and the camera image as the scene shows it (the
   *  same texture, with its mirrored cover-fit transform). Redraws the mask only when the
   *  tracker has a new frame. */
  update(hands: TrackedHand[], seq: number, video: HTMLVideoElement, texture: THREE.Texture | null, viewW: number, viewH: number): void {
    this.active = hands.length > 0 && !!texture && video.videoWidth > 0;
    if (!this.active || !texture) return;
    texture.updateMatrix();
    this.material.uniforms.map.value = texture;
    (this.material.uniforms.mapTransform.value as THREE.Matrix3).copy(texture.matrix);
    if (seq === this.seq) return;
    this.seq = seq;
    const w = MASK_W, h = Math.max(1, Math.round((MASK_W * viewH) / viewW));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const g = this.ctx, fit = coverFit(video.videoWidth, video.videoHeight, viewW, viewH);
    g.filter = 'none';
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const hand of hands) {
      const pts = hand.landmarks.map(p => { const v = rawToView(p.x, p.y, fit); return { x: v.u * w, y: v.v * h }; });
      const size = Math.hypot(pts[9].x - pts[0].x, pts[9].y - pts[0].y);
      if (!(size > 1)) continue;
      // the hand's box, grown by the stroke widths and the blur
      for (const p of pts) {
        x0 = Math.min(x0, p.x - size * 0.6); x1 = Math.max(x1, p.x + size * 0.6);
        y0 = Math.min(y0, p.y - size * 0.6); y1 = Math.max(y1, p.y + size * 0.6);
      }
      g.filter = `blur(${Math.max(1, size * 0.07).toFixed(1)}px)`;
      g.fillStyle = g.strokeStyle = '#fff';
      g.lineCap = g.lineJoin = 'round';
      g.beginPath();
      PALM.forEach((i, n) => (n ? g.lineTo(pts[i].x, pts[i].y) : g.moveTo(pts[i].x, pts[i].y)));
      g.closePath();
      g.lineWidth = size * 0.3 * GROW;
      g.fill();
      g.stroke();
      for (const [a, b, width] of BONES) {
        g.lineWidth = size * width * GROW;
        g.beginPath();
        g.moveTo(pts[a].x, pts[a].y);
        g.lineTo(pts[b].x, pts[b].y);
        g.stroke();
      }
    }
    this.mask.needsUpdate = true;
    if (x1 > x0) this.setBox(x0 / w, y0 / h, x1 / w, y1 / h);
    else this.active = false;
  }

  /** The quad covers the view from (u0, v0) to (u1, v1), as fractions of the view, v down. */
  private setBox(u0: number, v0: number, u1: number, v1: number): void {
    const c = (v: number) => Math.min(1, Math.max(0, v));
    u0 = c(u0); v0 = c(v0); u1 = c(u1); v1 = c(v1);
    const geo = this.mesh.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute, uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    // PlaneGeometry's corners: top left, top right, bottom left, bottom right
    const corners = [[u0, v0], [u1, v0], [u0, v1], [u1, v1]];
    corners.forEach(([u, v], i) => {
      pos.setXY(i, u * 2 - 1, 1 - v * 2);
      uv.setXY(i, u, 1 - v);
    });
    pos.needsUpdate = uv.needsUpdate = true;
  }
}
