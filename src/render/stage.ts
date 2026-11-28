// Three.js scene: fixed camera, lights, the form, the cursor. No turntable plate: the form
// floats in front of the camera (prompts/02 Step 2).
// Geometry stays in mm; the form group is scaled to scene units so the material
// numbers from reference/material-test.html carry over (a 100 mm form is 2.4 units).

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AirStroke, ChunkMesh, SquashScale } from '../geometry';
import { chunkGeometry } from './clayGeometry';
import { HandOverlay } from './handOverlay';
import { DEFAULT_LOOK, makeMaterial, type Look } from './materials';
import { buildStrokeGeometry, paintStroke } from './strokeGeometry';

export const SCENE_SCALE = 0.024; // scene units per mm
/** Highest render resolution, as a multiple of CSS pixels. A Retina screen at 2x is four times
 *  the pixels of 1x; with the transmission material and hand tracking sharing the GPU, that
 *  overloaded an Intel Iris Plus Mac (about 67 ms per frame) until the GPU reset. */
export const MAX_PIXEL_RATIO = 1.5;

export const BACKDROP = 0x0d0e10;
const FOV = 32;
/** degrees the camera looks down at the form */
const CAMERA_TILT_DEG = 9;

export type Vec2 = { x: number; y: number };
export const MAX_TIP_DOTS = 20;

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200);

  private readonly spin = new THREE.Group(); // turns with the turntable
  private readonly form = new THREE.Group(); // mm -> scene units
  /** the clay's surface, one mesh per block of cells, so a touch rebuilds only what it changed.
   *  `depth` draws the same block into the depth buffer first, so a see-through material only
   *  shows the surface nearest the camera, evenly, instead of a speckle of back and front. */
  private readonly chunks = new Map<number, { mesh: THREE.Mesh; depth: THREE.Mesh }>();
  private readonly depthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
  /** the user's hands, drawn over the form (render/handOverlay.ts) */
  readonly hands = new HandOverlay();
  /** drawn strokes, in the form's frame so they spin with it; one mesh each */
  private readonly strokeMeshes = new Map<AirStroke, { mesh: THREE.Mesh; depth: THREE.Mesh; valid: boolean }>();
  /** the stroke being drawn */
  private live: { mesh: THREE.Mesh; depth: THREE.Mesh; stroke: AirStroke | null } | null = null;
  /** a stroke that won't print: strong red with a slow pulse (still with reduced motion), so
   *  it reads at a glance even against a pink form */
  private readonly invalidMat = new THREE.MeshStandardMaterial({
    color: 0xff3b30, emissive: 0xff2a1a, emissiveIntensity: 0.5, roughness: 0.45, transparent: true, opacity: 0.85, vertexColors: true,
  });
  private pulseS = 0;
  private look: Look = DEFAULT_LOOK;
  private simple = false;
  private material = makeMaterial(DEFAULT_LOOK.material, DEFAULT_LOOK.tint);
  private readonly cursor: THREE.Group;
  private readonly cursorMat: THREE.MeshBasicMaterial;
  private readonly glowMat: THREE.SpriteMaterial;
  /** a glow dot per fingertip contact, pooled */
  private readonly tipDots: THREE.Sprite[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly axisPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  // camera framing, eased toward the fit unless locked (camera is fixed while shaping)
  private fit = { targetY: 1.2, distance: 7 };
  private view = { targetY: 1.2, distance: 7 };
  framingLocked = false;
  /** highest render resolution right now, as a multiple of CSS pixels (the app lowers it while
   *  the camera runs, see GraphicsGovernor) */
  private ratioCap = MAX_PIXEL_RATIO;
  private reframing = false;
  /** reduced motion (SPEC.md 8): the camera jumps to its new framing instead of easing */
  reducedMotion = false;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.domElement.className = 'stage';
    this.renderer.domElement.setAttribute('role', 'img');
    this.renderer.domElement.setAttribute('aria-label', 'The spinning form. Shape it with your hands or the mouse.');
    container.prepend(this.renderer.domElement);

    this.scene.background = new THREE.Color(BACKDROP);
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();

    // soft light from above and the front, a gentle fill, and a faint rim so the outline reads
    // against the video; no hard highlights
    const key = new THREE.DirectionalLight(0xfff4ec, 0.9);
    key.position.set(2, 5, 5);
    const fill = new THREE.HemisphereLight(0xf2f4ff, 0x40363a, 0.8);
    const rim = new THREE.DirectionalLight(0xdfe8ff, 0.9);
    rim.position.set(-3, 2.5, -5);
    this.scene.add(key, fill, rim);

    this.scene.add(this.spin);
    this.form.scale.setScalar(SCENE_SCALE);
    this.spin.add(this.form);

    this.cursorMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
    const glowMap = glowTexture();
    this.glowMat = new THREE.SpriteMaterial({ map: glowMap, color: 0xffffff, depthTest: false, transparent: true, blending: THREE.AdditiveBlending });
    this.cursor = new THREE.Group();
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), this.cursorMat);
    const glow = new THREE.Sprite(this.glowMat);
    glow.scale.setScalar(0.32);
    dot.renderOrder = glow.renderOrder = 10;
    this.cursor.add(glow, dot);
    this.cursor.visible = false;
    this.scene.add(this.cursor);


    for (let i = 0; i < MAX_TIP_DOTS; i++) {
      const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: 0xeceef1, depthTest: false, transparent: true, blending: THREE.AdditiveBlending }));
      dot.renderOrder = 10;
      dot.visible = false;
      this.scene.add(dot);
      this.tipDots.push(dot);
    }
    this.scene.add(this.hands.mesh);
    this.resize();
    addEventListener('resize', () => this.resize());
    this.warmUp();
  }

  /** Compile the shaders of what first appears with the hands (the hand overlay, fingertip
   *  dots, the cursor) now, in the background. Compiled on first use, they stalled the frame
   *  in which hands first appeared by about 465 ms on an Intel Iris Plus Mac (perf report,
   *  2026-11-25). compile() only sees visible objects, so they are shown just for the call. */
  private warmUp(): void {
    const hidden = [this.hands.mesh, this.cursor, ...this.tipDots].filter(o => !o.visible);
    for (const o of hidden) o.visible = true;
    try {
      this.renderer.compileAsync(this.scene, this.camera).catch(() => { /* compiled on first use instead */ });
    } finally {
      for (const o of hidden) o.visible = false;
    }
  }

  /** A glow dot for each fingertip contact on the axis plane (mm): faint when free, bright
   *  when it is shaping the form. Points beyond the pool are dropped. */
  setFingertips(points: { x: number; y: number; active: boolean }[]): void {
    this.tipDots.forEach((dot, i) => {
      const p = points[i];
      dot.visible = !!p;
      if (!p) return;
      dot.position.set(p.x * SCENE_SCALE, p.y * SCENE_SCALE, 0);
      dot.scale.setScalar(p.active ? 0.3 : 0.15);
      dot.material.opacity = p.active ? 1 : 0.4;
    });
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Show blocks of the clay's surface as the sculpt engine rebuilt them. With `full`, the
   *  list is the whole surface: every block not in it is removed. */
  setChunks(list: ChunkMesh[], full: boolean): void {
    const listed = new Set<number>();
    for (const m of list) {
      listed.add(m.key);
      const chunk = this.chunks.get(m.key);
      if (m.indices.length === 0) {
        if (chunk) { this.form.remove(chunk.mesh, chunk.depth); chunk.mesh.geometry.dispose(); this.chunks.delete(m.key); }
        continue;
      }
      const geo = chunkGeometry(m);
      if (chunk) {
        chunk.mesh.geometry.dispose();
        chunk.mesh.geometry = chunk.depth.geometry = geo;
      } else {
        const mesh = new THREE.Mesh(geo, this.material);
        const depth = new THREE.Mesh(geo, this.depthMat);
        depth.renderOrder = -1;
        depth.visible = this.material.transparent;
        this.chunks.set(m.key, { mesh, depth });
        this.form.add(depth, mesh);
      }
    }
    if (!full) return;
    for (const [key, chunk] of this.chunks) {
      if (listed.has(key)) continue;
      this.form.remove(chunk.mesh, chunk.depth);
      chunk.mesh.geometry.dispose();
      this.chunks.delete(key);
    }
  }

  /** A squash in progress: show the form (and its strokes) scaled about the axis and the bed.
   *  null: as it is. */
  setSquash(s: SquashScale | null): void {
    this.form.scale.set(SCENE_SCALE * (s?.xz ?? 1), SCENE_SCALE * (s?.y ?? 1), SCENE_SCALE * (s?.xz ?? 1));
  }

  /** Frame a form of this size (mm). Takes effect gradually, and not while framingLocked. */
  frame(heightMm: number, maxRadiusMm: number): void {
    this.fitTo(heightMm, maxRadiusMm);
  }

  /** Material preset and tint (SPEC.md 5). */
  setLook(look: Look): void {
    this.look = look;
    this.material.dispose();
    this.material = makeMaterial(look.material, look.tint, this.simple);
    for (const { mesh, depth } of this.chunks.values()) {
      mesh.material = this.material;
      depth.visible = mesh.visible && this.material.transparent;
    }
    for (const m of this.strokeMeshes.values()) this.styleStroke(m.mesh, m.depth, m.valid);
    if (this.live) this.styleStroke(this.live.mesh, this.live.depth, this.live.mesh.material !== this.invalidMat);
  }

  /** The drawn strokes, each with whether it prints (those that don't are red). Only strokes
   *  that are new since the last call are built. */
  setStrokes(items: { stroke: AirStroke; valid: boolean }[]): void {
    const keep = new Set(items.map(i => i.stroke));
    for (const [s, m] of this.strokeMeshes) {
      if (keep.has(s)) continue;
      this.form.remove(m.mesh, m.depth);
      m.mesh.geometry.dispose();
      this.strokeMeshes.delete(s);
    }
    for (const { stroke, valid } of items) {
      let m = this.strokeMeshes.get(stroke);
      if (!m) {
        const geo = buildStrokeGeometry(stroke);
        m = { mesh: new THREE.Mesh(geo, this.material), depth: new THREE.Mesh(geo, this.depthMat), valid };
        m.depth.renderOrder = -1;
        this.form.add(m.depth, m.mesh);
        this.strokeMeshes.set(stroke, m);
      }
      m.valid = valid;
      this.styleStroke(m.mesh, m.depth, valid);
    }
  }

  /** The stroke being drawn, and whether it would print as it is now. null hides it. */
  setLiveStroke(stroke: AirStroke | null, valid: boolean): void {
    if (!stroke) {
      if (this.live) this.live.mesh.visible = this.live.depth.visible = false;
      return;
    }
    if (!this.live) {
      const geo = new THREE.BufferGeometry();
      this.live = { mesh: new THREE.Mesh(geo, this.material), depth: new THREE.Mesh(geo, this.depthMat), stroke: null };
      this.live.depth.renderOrder = -1;
      this.form.add(this.live.depth, this.live.mesh);
    }
    if (this.live.stroke !== stroke) {
      this.live.mesh.geometry.dispose();
      this.live.mesh.geometry = this.live.depth.geometry = buildStrokeGeometry(stroke);
      this.live.stroke = stroke;
    }
    this.live.mesh.visible = true;
    this.styleStroke(this.live.mesh, this.live.depth, valid);
  }

  private styleStroke(mesh: THREE.Mesh, depth: THREE.Mesh, valid: boolean): void {
    mesh.material = valid ? this.material : this.invalidMat;
    paintStroke(mesh.geometry, !valid); // hazard stripes: unmistakable whatever the form's color
    depth.visible = mesh.visible && valid && this.material.transparent;
  }

  /** `simple`: cheaper materials without transmission (while the camera runs, and in the
   *  performance fallback). `ratio`: the highest render resolution, as a multiple of CSS pixels. */
  setSimple(simple: boolean, ratio: number): void {
    ratio = Math.min(MAX_PIXEL_RATIO, Math.max(1, ratio));
    if (simple === this.simple && ratio === this.ratioCap) return;
    const look = simple !== this.simple;
    this.simple = simple;
    this.ratioCap = ratio;
    if (look) this.setLook(this.look);
    this.resize();
  }

  private pixelRatio(): number {
    return Math.min(devicePixelRatio, this.ratioCap);
  }

  setSpinAngle(angle: number): void {
    this.spin.rotation.y = angle;
  }

  /** Cursor on the axis plane, in mm. null hides it. `sizeMm`: show the dot this wide (the
   *  pen's stroke thickness); the default dot otherwise. */
  setCursor(p: Vec2 | null, color = 0xffffff, active = false, sizeMm: number | null = null): void {
    this.cursor.visible = !!p;
    if (!p) return;
    this.cursor.position.set(p.x * SCENE_SCALE, p.y * SCENE_SCALE, 0);
    // the dot's radius is 0.035 scene units
    this.cursor.children[1].scale.setScalar(sizeMm === null ? 1 : Math.max(0.4, (sizeMm / 2) * SCENE_SCALE / 0.035));
    this.cursorMat.color.set(color);
    this.glowMat.color.set(color);
    this.glowMat.opacity = active ? 0.95 : 0.45;
    this.cursorMat.opacity = active ? 1 : 0.7;
  }

  /** Ray from the camera through a screen point onto the vertical plane through the spin
   *  axis that faces the camera (SPEC.md 4.4). Returns mm: |x| is the radius, y the height. */
  pointerToAxisPlane(clientX: number, clientY: number): Vec2 | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.axisPlane, new THREE.Vector3());
    return hit ? { x: hit.x / SCENE_SCALE, y: hit.y / SCENE_SCALE } : null;
  }

  /** True when a screen point is over the form (its clay, as drawn). */
  overForm(clientX: number, clientY: number): boolean {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    this.spin.updateMatrixWorld(true);
    for (const c of this.chunks.values()) if (this.raycaster.intersectObject(c.mesh, false).length) return true;
    return false;
  }

  /** Where a point on the axis plane (mm) lands on screen, in CSS pixels. */
  axisPlaneToScreen(p: Vec2): Vec2 {
    const v = new THREE.Vector3(p.x * SCENE_SCALE, p.y * SCENE_SCALE, 0).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  }

  /** Frame the form again even while framing is locked: for changes that replace the form
   *  (a preset, undo, an opened project), which may not fit the old view. */
  reframe(): void {
    this.reframing = true;
  }

  /** Frame the form with room to grow. Takes effect gradually, and not while framingLocked. */
  private fitTo(heightMm: number, maxRadiusMm: number): void {
    // the form as it is, with a tenth more room to grow (it reframes when it outgrows that):
    // a 70 mm lump fills about 45% of the screen height (it was 27%, framed for 110 mm)
    const h = Math.max(heightMm * 1.1, 50) * SCENE_SCALE;
    const r = Math.max(maxRadiusMm, 30) * SCENE_SCALE;
    const halfFov = THREE.MathUtils.degToRad(FOV / 2);
    // at chest height, not in front of the face: the base sits clear of the dock (15% up),
    // the frame height ends 65% up
    const base = 0.15, top = 0.65;
    const visible = Math.max(h / (top - base), (r * 3.6) / Math.max(this.camera.aspect, 0.4));
    this.fit = { targetY: visible * (0.5 - base), distance: visible / 2 / Math.tan(halfFov) };
  }

  private resize(): void {
    const w = innerWidth, h = innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(dt: number, immediateFrame = false): void {
    const jump = immediateFrame || this.reducedMotion;
    const k = jump ? 1 : 1 - Math.exp(-dt * 4);
    if (!this.framingLocked || immediateFrame || this.reframing) {
      this.view.targetY += (this.fit.targetY - this.view.targetY) * k;
      this.view.distance += (this.fit.distance - this.view.distance) * k;
      if (Math.abs(this.fit.distance - this.view.distance) < 0.01 && Math.abs(this.fit.targetY - this.view.targetY) < 0.01) this.reframing = false;
    }

    const tilt = THREE.MathUtils.degToRad(CAMERA_TILT_DEG);
    this.camera.position.set(0, this.view.targetY + Math.sin(tilt) * this.view.distance, Math.cos(tilt) * this.view.distance);
    this.camera.lookAt(0, this.view.targetY, 0);
    this.hands.mesh.visible = this.hands.active;
    this.pulseS = (this.pulseS + dt) % 1000;
    this.invalidMat.emissiveIntensity = this.reducedMotion ? 0.5 : 0.3 + 0.35 * (0.5 + 0.5 * Math.sin(this.pulseS * Math.PI * 2 * 0.7));
    this.renderer.render(this.scene, this.camera);
  }
}

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
