// Three.js scene: fixed camera, lights, the form, the cursor. No turntable plate: the form
// floats in front of the camera (prompts/02 Step 2).
// Geometry stays in mm; the form group is scaled to scene units so the material
// numbers from reference/material-test.html carry over (a 100 mm form is 2.4 units).

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { shapeOutline, type PrinterProfile, type Shape } from '../geometry';
import { buildDisplayGeometry } from './formGeometry';
import { DEFAULT_LOOK, makeMaterial, type Look } from './materials';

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
export const MAX_TIP_DOTS = 12;
export const MAX_TOUCH_RINGS = 6;

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200);

  private readonly spin = new THREE.Group(); // turns with the turntable
  private readonly form = new THREE.Group(); // mm -> scene units
  private formMesh: THREE.Mesh | null = null;
  /** draw mode: a translucent preview of the form the stroke would make */
  private ghostMesh: THREE.Mesh | null = null;
  private readonly ghostMat = new THREE.MeshStandardMaterial({ color: 0xb49cff, transparent: true, opacity: 0.4, depthWrite: false, roughness: 0.5 });
  private look: Look = DEFAULT_LOOK;
  private simple = false;
  private material = makeMaterial(DEFAULT_LOOK.material, DEFAULT_LOOK.tint);
  private readonly cursor: THREE.Group;
  private readonly cursorMat: THREE.MeshBasicMaterial;
  private readonly glowMat: THREE.SpriteMaterial;
  /** the stroke being drawn and its mirror image, which together show the silhouette */
  private readonly strokeLines: Line2[];
  /** a glow dot per fingertip contact, pooled */
  private readonly tipDots: THREE.Sprite[] = [];
  /** a thin ring around the form at each height being touched, pooled */
  private readonly touchRings: Line2[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly axisPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  // camera framing, eased toward the fit unless locked (camera is fixed while shaping)
  private fit = { targetY: 1.2, distance: 7 };
  private view = { targetY: 1.2, distance: 7 };
  framingLocked = false;
  /** performance fallback: render at 1x CSS pixels */
  private lowRes = false;
  private reframing = false;
  /** reduced motion (SPEC.md 8): the camera jumps to its new framing instead of easing */
  reducedMotion = false;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.className = 'stage';
    this.renderer.domElement.setAttribute('role', 'img');
    this.renderer.domElement.setAttribute('aria-label', 'The spinning form. Shape it with your hands or the mouse.');
    container.prepend(this.renderer.domElement);

    this.scene.background = new THREE.Color(BACKDROP);
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();

    const key = new THREE.DirectionalLight(0xffffff, 1.3);
    key.position.set(3, 5, 4);
    const rim = new THREE.DirectionalLight(0xcfe0ff, 2.2); // soft rim light so the outline reads
    rim.position.set(-3, 2.5, -5);
    this.scene.add(key, rim);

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

    this.strokeLines = [0.95, 0.35].map(opacity => {
      const mat = new LineMaterial({ color: 0xb49cff, linewidth: 3, transparent: true, opacity, depthTest: false });
      const line = new Line2(new LineGeometry(), mat);
      line.renderOrder = 9;
      line.visible = false;
      line.frustumCulled = false;
      this.scene.add(line);
      return line;
    });

    for (let i = 0; i < MAX_TIP_DOTS; i++) {
      const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: 0xeceef1, depthTest: false, transparent: true, blending: THREE.AdditiveBlending }));
      dot.renderOrder = 10;
      dot.visible = false;
      this.scene.add(dot);
      this.tipDots.push(dot);
    }
    // unit circle around the spin axis; each ring is scaled to its radius. Not in the spin
    // group: a ring of revolution looks the same at every angle.
    const circle: number[] = [];
    for (let i = 0; i <= 96; i++) circle.push(Math.cos((i / 96) * Math.PI * 2), 0, Math.sin((i / 96) * Math.PI * 2));
    const circleGeo = new LineGeometry().setPositions(circle);
    for (let i = 0; i < MAX_TOUCH_RINGS; i++) {
      const mat = new LineMaterial({ color: 0xdfe8ff, linewidth: 2, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const ring = new Line2(circleGeo, mat);
      ring.renderOrder = 8;
      ring.visible = false;
      ring.frustumCulled = false;
      this.scene.add(ring);
      this.touchRings.push(ring);
    }

    this.resize();
    addEventListener('resize', () => this.resize());
  }

  /** The stroke being drawn on the axis plane (mm), shown with its mirror image. null hides it. */
  setStroke(points: Vec2[] | null): void {
    const show = !!points && points.length >= 2;
    this.strokeLines.forEach((line, k) => {
      line.visible = show;
      if (!show) return;
      const flat: number[] = [];
      for (const p of points!) flat.push((k === 0 ? p.x : -p.x) * SCENE_SCALE, p.y * SCENE_SCALE, 0);
      line.geometry.dispose();
      line.geometry = new LineGeometry().setPositions(flat);
    });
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

  /** A thin ring around the form at each height being touched (mm), brighter for a firmer
   *  touch (strength 0..1). Rings beyond the pool are dropped. */
  setTouchRings(rings: { y: number; radiusMm: number; strength: number }[]): void {
    this.touchRings.forEach((ring, i) => {
      const r = rings[i];
      ring.visible = !!r;
      if (!r) return;
      ring.position.y = r.y * SCENE_SCALE;
      ring.scale.set(r.radiusMm * SCENE_SCALE, 1, r.radiusMm * SCENE_SCALE);
      ring.material.opacity = 0.25 + 0.6 * Math.min(1, Math.max(0, r.strength));
    });
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Rebuild the display mesh. Call only when the shape changes. With `overhangDeg`, surfaces
   *  that overhang by more than that many degrees are tinted red. */
  setShape(shape: Shape, printer: PrinterProfile, overhangDeg: number | null = null): void {
    const geo = buildDisplayGeometry(shapeOutline(shape, printer.minOpeningMm), 128, overhangDeg);
    if (this.formMesh) {
      this.formMesh.geometry.dispose();
      this.formMesh.geometry = geo;
    } else {
      this.formMesh = new THREE.Mesh(geo, this.material);
      this.form.add(this.formMesh);
    }
    const maxR = Math.max(...shape.radii);
    this.fitTo(shape.heightMm, maxR);
  }

  /** Draw mode preview: the form a stroke would make, translucent over the real one and
   *  spinning with it. null hides it. */
  setGhost(shape: Shape | null, printer: PrinterProfile): void {
    if (!shape) {
      if (this.ghostMesh) this.ghostMesh.visible = false;
      return;
    }
    const geo = buildDisplayGeometry(shapeOutline(shape, printer.minOpeningMm), 64, null);
    if (this.ghostMesh) {
      this.ghostMesh.geometry.dispose();
      this.ghostMesh.geometry = geo;
      this.ghostMesh.visible = true;
    } else {
      this.ghostMesh = new THREE.Mesh(geo, this.ghostMat);
      this.ghostMesh.renderOrder = 7;
      this.form.add(this.ghostMesh);
    }
  }

  /** Material preset and tint (SPEC.md 5). */
  setLook(look: Look): void {
    this.look = look;
    this.material.dispose();
    this.material = makeMaterial(look.material, look.tint, this.simple);
    if (this.formMesh) this.formMesh.material = this.material;
  }

  /** Performance fallback: translucent presets without transmission, rendered at 1x. */
  setSimple(simple: boolean): void {
    if (simple === this.simple) return;
    this.simple = simple;
    this.lowRes = simple;
    this.setLook(this.look);
    this.resize();
  }

  private pixelRatio(): number {
    return this.lowRes ? 1 : Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
  }

  setSpinAngle(angle: number): void {
    this.spin.rotation.y = angle;
  }

  /** Cursor on the axis plane, in mm. null hides it. */
  setCursor(p: Vec2 | null, color = 0xffffff, active = false): void {
    this.cursor.visible = !!p;
    if (!p) return;
    this.cursor.position.set(p.x * SCENE_SCALE, p.y * SCENE_SCALE, 0);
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

  /** Where a point on the axis plane (mm) lands on screen, in CSS pixels. */
  axisPlaneToScreen(p: Vec2): Vec2 {
    const v = new THREE.Vector3(p.x * SCENE_SCALE, p.y * SCENE_SCALE, 0).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  }

  /** Frame the form again even while framing is locked: for changes that replace the form
   *  (a preset, undo, an opened project, a finished stroke), which may not fit the old view. */
  reframe(): void {
    this.reframing = true;
  }

  /** Frame the form with room to grow. Takes effect gradually, and not while framingLocked. */
  private fitTo(heightMm: number, maxRadiusMm: number): void {
    const h = Math.max(heightMm, 110) * SCENE_SCALE;
    const r = Math.max(maxRadiusMm, 45) * SCENE_SCALE;
    const halfFov = THREE.MathUtils.degToRad(FOV / 2);
    // the base sits 26% up from the bottom (clear of the dock), the frame height ends 90% up
    const base = 0.26, top = 0.9;
    const visible = Math.max(h / (top - base), (r * 3.6) / Math.max(this.camera.aspect, 0.4));
    this.fit = { targetY: visible * (0.5 - base), distance: visible / 2 / Math.tan(halfFov) };
  }

  private resize(): void {
    const w = innerWidth, h = innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const line of [...this.strokeLines, ...this.touchRings]) line.material.resolution.set(w, h);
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
