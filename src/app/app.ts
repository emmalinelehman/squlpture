import * as THREE from 'three';
// App state and the frame loop. Wires the pure modules (geometry, gestures) to the
// renderer and the DOM.

import {
  DEFAULT_PRESET, DEFAULT_PRINTER, PRESETS, PRINTERS, clampShape, exportFileName, presetShape, shapeLimits, shapesEqual, applyStroke,
  type Mode, type PresetId, type PrinterId, type PrinterProfile, type Shape,
} from '../geometry';
import { GESTURE_LABEL, HandControl, type HandReading } from '../gestures/handControl';
import { sideFor } from '../gestures/roles';
import { PalmMotion, SWIPE_MIN, swipeSpin } from '../gestures/swipe';
import { motorRpm, newSpin, rpmOf, setMotorRpm, shapingRate, stepSpin, togglePause, type Spin } from '../gestures/spin';
import { FistHold } from '../gestures/fistHold';
import { BACKDROP, type Stage } from '../render/stage';
import { VideoBackdrop, type BackdropLevel } from '../render/videoBackdrop';
import { Camera } from '../tracking/camera';
import { HandTracker } from '../tracking/handTracker';
import { coverFit, rawToView } from '../tracking/videoFit';
import { HandsIndicator } from '../ui/handsIndicator';
import { Onboarding } from '../ui/onboarding';
import { LightMeter } from '../tracking/light';
import { CameraUi } from '../ui/cameraUi';
import { ExportPanel } from '../ui/exportPanel';
import { LookPanel } from '../ui/lookPanel';
import { validLook, type Look } from '../render/materials';
import { FrameBudget } from '../render/frameBudget';
import { History } from './history';
import { idleRpm, resolveReducedMotion, rpmAfterMotionChange } from './motion';
import { Recorder, formatElapsed } from './recorder';
import { PROJECT_EXT, parseProject, serializeProject, type Project } from './project';
import { TOOLS, applyTool, toolForDrag, toolForGesture, type AxisPoint, type Tool } from './tools';
import type { Pose } from '../gestures/pose';
import { tuningValue, validTuning, type Tuning } from './tuning';
import { TuningPanel } from '../ui/tuningPanel';
import { DebugOverlay } from '../ui/debugOverlay';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const HAND_CURSOR_COLOR = 0xeceef1;
const TUNING_KEY = 'squlpture.tuning';

export class App {
  printer: PrinterProfile = PRINTERS[DEFAULT_PRINTER];
  preset: PresetId = DEFAULT_PRESET;
  shape: Shape;
  /** reduced motion (SPEC.md 8): slower idle spin, no decorative motion */
  reducedMotion = resolveReducedMotion(readJson('squlpture.reducedMotion'), matchMedia('(prefers-reduced-motion: reduce)').matches);
  spin: Spin;
  tool: Tool = 'press';

  private drag: { tool: Tool; point: AxisPoint; pointerId: number } | null = null;
  private hover: AxisPoint | null = null;
  private mods = { shift: false, alt: false };

  private shapeDirty = true;
  readonly history = new History<Shape>(shapesEqual);
  private readonly exportPanel: ExportPanel;
  private readonly lookPanel: LookPanel;
  /** material preset and tint (SPEC.md 5), remembered per browser */
  look: Look = validLook(readJson('squlpture.look'));
  /** tint surfaces steeper than the printer allows (SPEC.md 5) */
  showOverhangs = readJson('squlpture.overhangs') === true;
  /** performance fallback: translucent presets drawn without transmission (SPEC.md 5) */
  simpleMaterial = false;
  /** full graphics (transmission, up to 1.5x) even while the camera and hand tracking run.
   *  Off by default: on an Intel Iris Plus Mac the two together could reset the GPU. */
  fullGraphics = readJson('squlpture.fullGraphics') === true;
  /** live-tunable feel values (Shift+T) */
  tuning: Tuning = validTuning(readJson(TUNING_KEY));
  private readonly tuningPanel: TuningPanel;
  private readonly debugOverlay = new DebugOverlay();
  /** frame time, ms, smoothed, for the debug overlay */
  private frameMs = 16;
  private readonly frameBudget = new FrameBudget();
  private perfFallback = new URLSearchParams(location.search).get('perf') !== 'off';
  readonly camera = new Camera();
  readonly tracker = new HandTracker();
  private readonly handsIndicator = new HandsIndicator();
  readonly handControl = new HandControl();
  /** false: left hand spins, right hand shapes (SPEC.md 4.2). true: the other way round. */
  handsSwapped = false;
  private readonly palmMotion = new PalmMotion();
  private readonly fistHold = new FistHold();
  private readonly onboarding = new Onboarding();
  private readonly light = new LightMeter();
  /** fingertip cursor on the axis plane (mm), eased between tracking samples; null = no hand */
  handCursor: AxisPoint | null = null;
  /** what the shaping hand is doing; tool is null while its gesture has no effect (rest) */
  handAction: { gesture: Pose; tool: Tool | null } | null = null;
  /** spin drawing (SPEC.md 4.5): the stroke in progress, on the axis plane in mm */
  private stroke: AxisPoint[] | null = null;
  /** a short message in the corner, and when it goes away (ms) */
  private notice = { text: '', until: 0 };
  private readonly debug = new URLSearchParams(location.search).has('debug');
  private readonly cameraUi: CameraUi;
  private readonly backdrop: VideoBackdrop;
  private wallEditing = false;
  private readonly undoBtn = $<HTMLButtonElement>('undo');
  private readonly redoBtn = $<HTMLButtonElement>('redo');
  private readonly spinInput = $<HTMLInputElement>('spin');
  private readonly spinOut = $<HTMLOutputElement>('spinOut');
  private readonly presetSelect = $<HTMLSelectElement>('preset');
  private readonly toolsEl = $<HTMLDivElement>('tools');
  private readonly toolLabel = $<HTMLSpanElement>('toolLabel');
  private readonly hint = $<HTMLSpanElement>('hint');
  private readonly spinLabel = $<HTMLSpanElement>('spinLabel');

  private autosaveTimer = 0;
  private readonly recorder = new Recorder();

  constructor(private readonly stage: Stage) {
    // pick up where the last session left off (SPEC.md 7), else the starting lump
    const saved = readAutosave();
    if (saved) {
      this.printer = PRINTERS[saved.printer];
      this.preset = saved.preset;
      this.look = saved.look;
    }
    this.shape = saved?.shape ?? this.makePreset(this.preset);
    this.spin = newSpin(idleRpm(this.reducedMotion, this.tuning.spinRpm));
    this.bindSpin();
    this.bindPresets();
    this.bindTools();
    this.bindPointer();
    this.bindHistory();
    this.exportPanel = new ExportPanel(this);
    this.lookPanel = new LookPanel(this);
    this.tuningPanel = new TuningPanel(this.tuning, t => this.setTuning(t));
    // one panel at a time, so the right edge never fills up
    this.exportPanel.onOpen = () => { this.lookPanel.toggle(false, false); this.tuningPanel.toggle(false, false); };
    this.lookPanel.onOpen = () => { this.exportPanel.toggle(false, false); this.tuningPanel.toggle(false, false); };
    this.tuningPanel.onOpen = () => { this.exportPanel.toggle(false, false); this.lookPanel.toggle(false, false); };
    this.applyTuning();
    this.stage.setLook(this.look);
    this.applyReducedMotion();
    let safe = false;
    try { safe = sessionStorage.getItem('squlpture.safeGraphics') === '1'; } catch { /* ignore */ }
    if (safe) { this.simpleMaterial = true; this.lookPanel.sync(); }
    this.updateGraphics();
    this.backdrop = new VideoBackdrop(stage.scene, this.camera.video, new THREE.Color(BACKDROP));
    this.bindBackdrop();
    this.bindSwap();
    this.bindProject();
    this.bindRecord();
    this.camera.onChange(s => {
      const live = s.state === 'live';
      $('backdrop').hidden = !live;
      $('swapHands').hidden = !live;
      this.backdrop.setActive(live);
      if (live) this.tracker.start(this.camera.video);
      else { this.tracker.stop(); this.light.reset(); }
      this.updateGraphics();
    });
    this.cameraUi = new CameraUi(this.camera);
    void this.cameraUi.autoStart();
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'e') this.exportPanel.toggle();
      else if (k === 'l') this.lookPanel.toggle();
      else if (k === 'c') document.getElementById('camToggle')!.click();
    });
  }

  private makePreset(id: PresetId): Shape {
    const p = this.printer;
    const s = presetShape(id, { wallMm: p.wallMm, floorMm: p.floorMm, mode: p.defaultMode });
    return clampShape(s, shapeLimits(s, p));
  }

  setLook(look: Look): void {
    this.look = validLook(look);
    this.stage.setLook(this.look);
    try { localStorage.setItem('squlpture.look', JSON.stringify(this.look)); } catch { /* not remembered */ }
    this.scheduleAutosave();
  }

  get project(): Project {
    return { shape: this.shape, printer: this.printer.id, preset: this.preset, look: this.look };
  }

  /** The last session autosaves to localStorage shortly after each change (SPEC.md 7). */
  private scheduleAutosave(): void {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE_KEY, serializeProject(this.project)); } catch { /* storage full or blocked: skip */ }
    }, 500);
  }

  /** Save project: downloads a small .squlpture.json with the shape and settings. */
  saveProject(): void {
    const name = exportFileName(new Date(), PROJECT_EXT);
    const url = URL.createObjectURL(new Blob([serializeProject(this.project)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    $('projectStatus').textContent = `Saved ${name}`;
  }

  /** Open project: loads a .squlpture.json back. Undoable. Returns an error message, or '' on success. */
  openProject(text: string): string {
    const r = parseProject(text);
    if (!r.ok) return r.error;
    this.endDrag();
    if (!shapesEqual(r.project.shape, this.shape)) this.history.record(this.shape);
    this.printer = PRINTERS[r.project.printer];
    this.preset = r.project.preset;
    this.presetSelect.value = this.preset;
    this.setLook(r.project.look);
    this.lookPanel.sync();
    this.setShape(r.project.shape);
    this.stage.reframe();
    return '';
  }

  get recording(): boolean {
    return this.recorder.recording;
  }

  /** Record mode (SPEC.md 7): hide all UI and record camera + form as a video. */
  async toggleRecording(): Promise<void> {
    if (!this.recorder.recording) {
      if (!this.recorder.start(this.stage.canvas)) { this.flash('This browser cannot record video.', 5000); return; }
      this.exportPanel.toggle(false, false);
      this.lookPanel.toggle(false, false);
      document.body.classList.add('recording');
      $('recDot').hidden = false;
      return;
    }
    const video = await this.recorder.stop();
    document.body.classList.remove('recording');
    $('recDot').hidden = true;
    if (!video) { this.flash('Nothing was recorded.'); return; }
    const name = exportFileName(new Date(), video.ext);
    const url = URL.createObjectURL(video.blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.flash(`Saved ${name}`, 5000);
  }

  private bindRecord(): void {
    const btn = $<HTMLButtonElement>('recBtn');
    btn.hidden = !Recorder.supported;
    btn.addEventListener('click', () => void this.toggleRecording());
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === 'v' || (e.key === 'Escape' && this.recorder.recording)) void this.toggleRecording();
    });
  }

  private bindProject(): void {
    const file = $<HTMLInputElement>('projectFile'), status = $('projectStatus');
    $('saveProject').addEventListener('click', () => this.saveProject());
    $('openProject').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = ''; // so the same file can be opened again
      if (!f) return;
      const error = f.size > 2_000_000 ? 'This file is not a squlpture project.' : this.openProject(await f.text());
      status.textContent = error || `Opened ${f.name}`;
      if (error) this.flash(error, 5000);
    });
    addEventListener('keydown', e => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 's') { e.preventDefault(); this.saveProject(); }
      else if (k === 'o') { e.preventDefault(); file.click(); }
    });
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
    try { localStorage.setItem('squlpture.reducedMotion', JSON.stringify(on)); } catch { /* not remembered */ }
    const rpm = rpmAfterMotionChange(motorRpm(this.spin), on, this.tuning.spinRpm);
    if (rpm !== null && !this.spin.paused) this.setSpinRpm(rpm);
    this.applyReducedMotion();
  }

  private applyReducedMotion(): void {
    document.body.classList.toggle('reduce-motion', this.reducedMotion);
    this.stage.reducedMotion = this.reducedMotion;
  }

  /** The WebGL context was lost: stop the GPU work we control and save now. After a reset the
   *  page reloads in safe mode (simpler material, 1x) so it does not overload the GPU again. */
  onGraphicsLost(): void {
    this.tracker.stop();
    try { localStorage.setItem(AUTOSAVE_KEY, serializeProject(this.project)); } catch { /* ignore */ }
  }

  setShowOverhangs(on: boolean): void {
    this.showOverhangs = on;
    this.shapeDirty = true;
    try { localStorage.setItem('squlpture.overhangs', JSON.stringify(on)); } catch { /* not remembered */ }
  }

  /** Back to the full material after the performance fallback. The user chose looks over
   *  speed, so it stays that way until the page is reloaded. */
  useFullQuality(): void {
    try { sessionStorage.removeItem('squlpture.safeGraphics'); } catch { /* ignore */ }
    this.simpleMaterial = false;
    this.perfFallback = false;
    this.updateGraphics();
  }

  /** Full graphics while the camera runs (Look panel). Remembered per browser. */
  setFullGraphics(on: boolean): void {
    this.fullGraphics = on;
    try { localStorage.setItem('squlpture.fullGraphics', JSON.stringify(on)); } catch { /* not remembered */ }
    this.updateGraphics();
  }

  /** Simple material at 1x when the performance fallback is on, or while the camera runs
   *  unless full graphics was chosen. Hand tracking and the transmission material share the
   *  GPU; together they reset it on an Intel Iris Plus Mac, which can take the machine down. */
  private updateGraphics(): void {
    this.stage.setSimple(this.simpleMaterial || (this.camera.state === 'live' && !this.fullGraphics));
  }

  setTuning(t: Tuning): void {
    this.tuning = t;
    try { localStorage.setItem(TUNING_KEY, JSON.stringify(t)); } catch { /* not remembered */ }
    this.applyTuning();
  }

  /** Push tuning values to the parts that hold their own copy. */
  private applyTuning(): void {
    const t = this.tuning;
    this.tracker.setFilter({ minCutoff: t.filterMinCutoff, beta: t.filterBeta, dCutoff: 1 });
    this.tracker.setDetectWidth(tuningValue(t, 'detectWidth'));
    this.tracker.setConfidence(t.trackConfidence);
  }

  /** If frames stay over 25 ms for 2 s, render at 1x and draw translucent presets without transmission, and say so. */
  private watchFrameTime(frameMs: number): void {
    if (!this.perfFallback || this.simpleMaterial || document.hidden) return;
    if (!this.frameBudget.push(frameMs)) return;
    this.simpleMaterial = true;
    this.updateGraphics();
    this.lookPanel.sync();
    this.flash('Switched to a simpler material to keep motion smooth.', 6000);
  }

  setShape(shape: Shape): void {
    this.shape = shape;
    this.shapeDirty = true;
    this.exportPanel?.markDirty();
    this.scheduleAutosave();
  }

  /** Switch printer: its default mode, wall and floor, then clamp to its build volume. Undoable. */
  setPrinter(id: PrinterId): void {
    if (id === this.printer.id) return;
    this.endDrag();
    this.history.record(this.shape);
    this.printer = PRINTERS[id];
    this.lookPanel.sync();
    const p = this.printer;
    this.setShape(this.clamped({ ...this.shape, mode: p.defaultMode, wallMm: p.wallMm, floorMm: p.floorMm }));
    this.stage.reframe();
  }

  /** Undoable. */
  setMode(mode: Mode): void {
    if (mode === this.shape.mode) return;
    this.endDrag();
    this.history.record(this.shape);
    this.setShape(this.clamped({ ...this.shape, mode }));
  }

  /** Wall slider: one undo step per drag of the slider. */
  setWall(mm: number, done: boolean): void {
    if (!this.wallEditing) { this.endHandAction(); this.history.begin(this.shape); this.wallEditing = true; }
    const wallMm = Math.max(this.printer.minWallMm, Math.round(mm * 10) / 10);
    if (wallMm !== this.shape.wallMm) this.setShape(this.clamped({ ...this.shape, wallMm }));
    if (done) { this.history.commit(this.shape); this.wallEditing = false; }
  }

  private clamped(s: Shape): Shape {
    return clampShape(s, shapeLimits(s, this.printer));
  }

  /** Load a starting shape. Undoable. */
  loadPreset(id: PresetId): void {
    this.endDrag();
    const next = this.makePreset(id);
    if (!shapesEqual(next, this.shape)) this.history.record(this.shape);
    this.preset = id;
    this.presetSelect.value = id;
    this.setShape(next);
    this.stage.reframe();
  }

  /** Back to the current starting shape. Undoable. */
  reset(): void {
    this.loadPreset(this.preset);
  }

  undo(): void {
    this.endDrag();
    const s = this.history.undo(this.shape);
    if (s) { this.setShape(this.clamped(s)); this.stage.reframe(); } // the printer may have changed since the snapshot
  }

  redo(): void {
    this.endDrag();
    const s = this.history.redo(this.shape);
    if (s) { this.setShape(this.clamped(s)); this.stage.reframe(); }
  }

  private bindHistory(): void {
    this.undoBtn.addEventListener('click', () => this.undo());
    this.redoBtn.addEventListener('click', () => this.redo());
    $('reset').addEventListener('click', () => this.reset());
    addEventListener('keydown', e => {
      if (isTyping(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
      else if (mod && k === 'y') { e.preventDefault(); this.redo(); }
      else if (!mod && !e.altKey && k === 'r') this.reset();
    });
  }

  /** Run speed from the slider or arrow keys. 0 pauses (the run speed is kept). */
  setSpinRpm(rpm: number): void {
    this.spin = setMotorRpm(this.spin, rpm);
    this.syncSpinControls();
  }

  /** Stop or start the wheel on purpose (Space, the pause button, two fists). It never
   *  stops on its own (prompts/02 Step 2). */
  togglePause(): void {
    this.spin = togglePause(this.spin);
    this.syncSpinControls();
    this.flash(this.spin.paused ? 'Stopped. Space or two fists to start.' : 'Spinning', 1500);
  }

  private syncSpinControls(): void {
    const pause = $<HTMLButtonElement>('pauseBtn');
    pause.setAttribute('aria-pressed', String(this.spin.paused));
    pause.setAttribute('aria-label', this.spin.paused ? 'Start the wheel' : 'Stop the wheel');
    pause.title = `${this.spin.paused ? 'Start' : 'Stop'} the wheel (Space, or hold two fists)`;
    if (document.activeElement !== this.spinInput) this.spinInput.value = String(this.spin.paused ? 0 : Math.round(motorRpm(this.spin)));
  }

  private bindSpin(): void {
    this.syncSpinControls();
    this.spinInput.addEventListener('input', () => this.setSpinRpm(Number(this.spinInput.value)));
    $('pauseBtn').addEventListener('click', () => this.togglePause());
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const step = Number(this.spinInput.step) * 2;
      const now = this.spin.paused ? 0 : Math.round(motorRpm(this.spin));
      if (e.key === 'ArrowRight') this.setSpinRpm(Math.min(Number(this.spinInput.max), now + step) || step);
      else if (e.key === 'ArrowLeft') this.setSpinRpm(Math.max(Number(this.spinInput.min), now - step) || -step);
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) this.togglePause();
      else return;
      e.preventDefault();
    });
  }

  private bindPresets(): void {
    this.presetSelect.innerHTML = (Object.keys(PRESETS) as PresetId[])
      .map(id => `<option value="${id}">${PRESETS[id].label}</option>`).join('');
    this.presetSelect.value = this.preset;
    this.presetSelect.addEventListener('change', () => this.loadPreset(this.presetSelect.value as PresetId));
  }

  selectTool(t: Tool): void {
    this.tool = t;
    for (const b of this.toolsEl.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === t));
  }

  private bindTools(): void {
    this.toolsEl.innerHTML = (Object.keys(TOOLS) as Tool[])
      .map(t => `<button type="button" data-k="${t}" title="${TOOLS[t].label} (${TOOLS[t].key.toUpperCase()})">${TOOLS[t].label}<kbd>${TOOLS[t].key.toUpperCase()}</kbd></button>`)
      .join('');
    this.toolsEl.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest('button');
      if (b) this.selectTool(b.dataset.k as Tool);
    });
    this.selectTool(this.tool);
    const trackMods = (e: KeyboardEvent | PointerEvent) => { this.mods = { shift: e.shiftKey, alt: e.altKey }; };
    addEventListener('keydown', e => {
      trackMods(e);
      if (isTyping(e.target) || e.metaKey || e.ctrlKey) return;
      const t = (Object.keys(TOOLS) as Tool[]).find(k => TOOLS[k].key === e.key.toLowerCase());
      if (t) this.selectTool(t);
    });
    addEventListener('keyup', trackMods);
    addEventListener('pointermove', trackMods);
  }

  /** Mouse fallback (SPEC.md 4.6): drag = press, Shift+drag = pull, Alt+drag = smooth, drag at the rim = height. */
  private bindPointer(): void {
    const canvas = this.stage.canvas;
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0 || this.drag) return;
      const p = this.stage.pointerToAxisPlane(e.clientX, e.clientY);
      if (!p) return;
      e.preventDefault();
      this.endHandAction(); // the mouse takes over from the hand
      canvas.setPointerCapture(e.pointerId);
      const tool = toolForDrag(this.tool, p, this.shape, { shift: e.shiftKey, alt: e.altKey });
      this.drag = { tool, point: p, pointerId: e.pointerId };
      if (tool === 'draw') this.stroke = [{ ...p }];
      this.hover = p;
      this.stage.framingLocked = true; // the camera stays fixed while shaping
      this.onGestureStart();
    });
    canvas.addEventListener('pointermove', e => {
      const p = this.stage.pointerToAxisPlane(e.clientX, e.clientY);
      this.hover = p;
      if (this.drag && p && e.pointerId === this.drag.pointerId) this.drag.point = p;
    });
    const end = (e: PointerEvent) => {
      if (this.drag && e.pointerId === this.drag.pointerId) this.endDrag();
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.hover = null; });
  }

  /** Undo snapshot is taken when a shaping gesture starts, not every frame. */
  private onGestureStart(): void {
    this.history.begin(this.shape);
  }

  private onGestureEnd(): void {
    this.history.commit(this.shape);
  }

  /** End the shaping hand's current action, committing its undo step. */
  private endHandAction(): void {
    if (!this.handAction) return;
    const tool = this.handAction.tool;
    this.handAction = null;
    if (tool === 'draw') this.finishStroke();
    if (tool) this.onGestureEnd();
  }

  /** Start, switch or end the shaping hand's action as its gesture changes (SPEC.md 4.3).
   *  The undo snapshot is taken when a shaping gesture starts. */
  private updateHandAction(): void {
    const hand = this.drag ? null : this.shapingHand();
    const gesture = hand && this.handCursor ? hand.gesture : null;
    if (this.handAction && this.handAction.gesture !== gesture) this.endHandAction();
    if (!this.handAction && gesture && this.handCursor) {
      const tool = toolForGesture(gesture, this.handCursor, this.shape, this.tool);
      this.handAction = { gesture, tool };
      if (tool === 'draw') this.stroke = [{ ...this.handCursor }];
      if (tool) this.onGestureStart();
    }
  }

  /** Show a short message in the corner for a few seconds. */
  private flash(text: string, ms = 3000): void {
    this.notice = { text, until: performance.now() + ms };
  }

  /** The stroke ended: it becomes the new profile (SPEC.md 4.5), then the user refines it as clay.
   *  Runs before the gesture's undo step is committed, so one undo brings the old shape back. */
  private finishStroke(): void {
    const stroke = this.stroke;
    this.stroke = null;
    this.stage.setStroke(null);
    if (!stroke) return;
    const profile = applyStroke(this.shape, stroke, { limits: shapeLimits(this.shape, this.printer), smoothMm: this.tuning.drawSmoothMm, blendMm: this.tuning.drawBlendMm });
    if (!profile) { this.flash('Stroke too short. Draw the full side of the form.'); return; }
    this.setShape(this.clamped({ ...this.shape, ...profile }));
    this.stage.reframe();
    this.selectTool('press');
  }

  /** End an in-progress drag or hand action (before undo, presets, etc.) so its snapshot is committed first. */
  private endDrag(): void {
    this.endHandAction();
    if (!this.drag) return;
    this.stage.canvas.releasePointerCapture?.(this.drag.pointerId);
    const tool = this.drag.tool;
    this.drag = null;
    this.stage.framingLocked = false;
    if (tool === 'draw') this.finishStroke();
    this.onGestureEnd();
  }

  /** Dim/blur the feed so the form reads against a busy room (SPEC.md 4.1). Remembered per browser. */
  private bindBackdrop(): void {
    const el = $<HTMLDivElement>('backdrop');
    const levels: BackdropLevel[] = ['off', 'low', 'high'];
    const set = (l: BackdropLevel) => {
      this.backdrop.setLevel(l);
      for (const b of el.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === l));
      try { localStorage.setItem('squlpture.backdrop', l); } catch { /* not remembered */ }
    };
    let saved: string | null = null;
    try { saved = localStorage.getItem('squlpture.backdrop'); } catch { /* ignore */ }
    set(levels.includes(saved as BackdropLevel) ? (saved as BackdropLevel) : 'off');
    el.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest('button');
      if (b) set(b.dataset.k as BackdropLevel);
    });
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'b' || this.camera.state !== 'live') return;
      set(levels[(levels.indexOf(this.backdrop.currentLevel) + 1) % levels.length]);
    });
  }

  /** Which hand spins and which shapes. Remembered per browser. */
  setHandsSwapped(swapped: boolean): void {
    this.handsSwapped = swapped;
    const b = $<HTMLButtonElement>('swapHands');
    const label = swapped ? 'Hands swapped: right spins, left shapes' : 'Swap hands (now: left spins, right shapes)';
    b.setAttribute('aria-pressed', String(swapped));
    b.setAttribute('aria-label', label);
    b.title = `${label} (X)`;
    try { localStorage.setItem('squlpture.swapHands', swapped ? '1' : '0'); } catch { /* not remembered */ }
  }

  private bindSwap(): void {
    let saved: string | null = null;
    try { saved = localStorage.getItem('squlpture.swapHands'); } catch { /* ignore */ }
    this.setHandsSwapped(saved === '1');
    $('swapHands').addEventListener('click', () => this.setHandsSwapped(!this.handsSwapped));
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'x' || this.camera.state !== 'live') return;
      this.setHandsSwapped(!this.handsSwapped);
    });
  }

  /** The hand that shapes (the right hand unless swapped). */
  private shapingHand(): HandReading | null {
    return this.handControl.readings[sideFor('shape', this.handsSwapped)] ?? null;
  }

  /** The hand that spins the wheel (the left hand unless swapped). */
  private spinHand(): HandReading | null {
    return this.handControl.readings[sideFor('spin', this.handsSwapped)] ?? null;
  }

  /** Classify gestures once per tracking frame. */
  private updateGestures(): void {
    const v = this.camera.video;
    if (this.camera.state !== 'live' || !v.videoWidth) { this.handControl.clear(); this.palmMotion.reset(); return; }
    const fresh = this.handControl.update(this.tracker.hands, this.tracker.seq, v.videoWidth / v.videoHeight, this.tracker.sampleMs);
    if (!fresh) return;
    // sideways palm speed of the spin hand, measured on the mirrored view
    const spin = this.spinHand();
    if (spin?.gesture === 'open') {
      const { u } = rawToView(spin.features.palm.x, spin.features.palm.y, coverFit(v.videoWidth, v.videoHeight, innerWidth, innerHeight));
      this.palmMotion.update(u, this.tracker.sampleMs);
    } else {
      this.palmMotion.reset();
    }
  }

  /** Spin (prompts/02 Step 2): an open palm swipe beside the form changes the speed, which
   *  sticks; both hands in fists, held, stop or start the wheel. */
  private updateSpin(dt: number): void {
    const r = this.handControl.readings;
    const bothFists = r.left?.gesture === 'fist' && r.right?.gesture === 'fist';
    if (this.fistHold.update(bothFists, dt)) this.togglePause();
    const before = this.spin.motor;
    this.spin = stepSpin(swipeSpin(this.spin, this.palmMotion.vx, dt, this.tuning.swipeGain), dt);
    if (this.spin.motor !== before) this.syncSpinControls();
    this.spinLabel.textContent = this.fistHold.progress > 0.15 ? (this.spin.paused ? 'Starting…' : 'Stopping…')
      : Math.abs(this.palmMotion.vx) >= SWIPE_MIN ? 'Speed' : this.spin.paused ? 'Stopped' : '';
  }

  /** Index fingertip, mirrored like the display, cast onto the axis plane (SPEC.md 4.4). */
  private updateHandCursor(dt: number): void {
    const hand = this.camera.state === 'live' ? this.shapingHand() : null;
    const v = this.camera.video;
    if (!hand || !v.videoWidth) { this.handCursor = null; return; }
    // the point that acts: the pinch itself, the palm for smoothing, else the index fingertip
    const f = hand.features;
    const tip = hand.gesture === 'pinch' ? f.pinchPoint : hand.gesture === 'open' ? f.palm : f.indexTip;
    const { u, v: vv } = rawToView(tip.x, tip.y, coverFit(v.videoWidth, v.videoHeight, innerWidth, innerHeight));
    const target = this.stage.pointerToAxisPlane(u * innerWidth, vv * innerHeight);
    if (!target) { this.handCursor = null; return; }
    // no extra easing: the landmark filter already smooths, and every ms of lag shows
    void dt;
    this.handCursor = target;
  }

  start(): void {
    let last = performance.now();
    let first = true;
    this.stage.renderer.setAnimationLoop(now => {
      const dt = Math.min((now - last) / 1000, 0.05);
      if (!first) { this.watchFrameTime(now - last); this.frameMs += (now - last - this.frameMs) * 0.1; }
      last = now;
      this.update(dt, now);
      this.stage.render(dt, first);
      first = false;
    });
  }

  private update(dt: number, now: number): void {
    this.tracker.tick(now);
    const live = this.camera.state === 'live';
    this.handsIndicator.update(this.camera.state, this.tracker, this.handsSwapped, live && this.light.update(this.camera.video, now));

    this.updateGestures();
    this.updateSpin(dt);
    this.stage.setSpinAngle(this.spin.angle);
    this.spinOut.textContent = this.spin.paused && Math.abs(rpmOf(this.spin)) < 0.5 ? 'stopped' : `${Math.round(rpmOf(this.spin))} rpm`;

    const rate = shapingRate(this.spin.velocity, this.tuning.fullShapingRpm);
    this.updateHandCursor(dt);
    this.updateHandAction();
    const hand = this.drag ? null : this.shapingHand();
    this.stage.framingLocked = !!this.drag || !!hand; // the camera stays fixed while shaping
    const acting = this.drag ?? (this.handAction?.tool && this.handCursor ? { tool: this.handAction.tool, point: this.handCursor } : null);
    let changed = false;
    if (acting?.tool === 'draw' && this.stroke) {
      const last = this.stroke[this.stroke.length - 1];
      if (!last || Math.hypot(acting.point.x - last.x, acting.point.y - last.y) > 0.5) {
        this.stroke.push({ ...acting.point });
        this.stage.setStroke(this.stroke);
      }
    } else if (acting) {
      const next = applyTool(this.shape, acting.tool, acting.point, dt, rate, shapeLimits(this.shape, this.printer));
      changed = next !== this.shape;
      if (changed) this.setShape(next);
    }
    this.onboarding.update(
      live && this.tracker.state === 'ready', this.tracker.hands.length > 0, this.handsSwapped,
      { swiping: Math.abs(this.palmMotion.vx) >= SWIPE_MIN, rpm: rpmOf(this.spin), tool: acting?.tool ?? null, changed }, dt, now,
    );

    // cursor and corner label: the hand's action or gesture while a hand is shaping, else the mouse tool
    const shown = this.drag?.tool ?? (this.hover ? toolForDrag(this.tool, this.hover, this.shape, this.mods) : this.tool);
    let label = TOOLS[shown].label, color = TOOLS[shown].color;
    if (hand && this.handCursor) {
      const tool = this.handAction?.tool ?? null;
      label = tool ? TOOLS[tool].label : hand.gesture === 'fist' ? GESTURE_LABEL.none : GESTURE_LABEL[hand.gesture];
      color = tool ? TOOLS[tool].color : HAND_CURSOR_COLOR;
      this.stage.setCursor(this.handCursor, color, !!tool);
    } else {
      this.stage.setCursor(this.drag?.point ?? this.hover, color, !!this.drag);
    }
    this.toolLabel.textContent = label;
    this.toolLabel.style.setProperty('--tool', '#' + color.toString(16).padStart(6, '0'));
    this.hint.textContent = acting && acting.tool !== 'draw' && rate === 0 ? 'Spin the wheel to shape'
      : now < this.notice.until ? this.notice.text
      : this.tool === 'draw' && !acting ? (hand ? 'Pinch and draw one side of the form' : 'Drag to draw one side of the form')
      : this.debug && hand ? `pinch ${hand.features.pinchRatio.toFixed(2)} · ${GESTURE_LABEL[hand.gesture]}` : '';
    if (this.recorder.recording) $('recTime').textContent = formatElapsed(now - this.recorder.startedAt);
    this.backdrop.update(innerWidth, innerHeight);
    this.debugOverlay.draw(live ? this.tracker.hands : [], this.camera.video, new Map(), {
      trackHz: this.tracker.rateHz, detectMs: this.tracker.lastDetectMs, frameMs: this.frameMs,
      delegate: this.tracker.delegate ?? '', detectSize: this.tracker.detectSize,
      pose: Object.values(this.handControl.readings).map(r => `${r!.side}: ${r!.gesture} (pinch ${r!.features.pinchRatio.toFixed(2)})`).join('  '),
    });
    this.exportPanel.update();
    this.undoBtn.disabled = !this.history.canUndo;
    this.redoBtn.disabled = !this.history.canRedo;
    if (this.shapeDirty) {
      this.stage.setShape(this.shape, this.printer, this.showOverhangs ? this.printer.overhangDeg : null);
      this.shapeDirty = false;
    }
  }
}

const AUTOSAVE_KEY = 'squlpture.autosave';

function readAutosave(): Project | null {
  try {
    const text = localStorage.getItem(AUTOSAVE_KEY);
    const r = text ? parseProject(text) : null;
    return r?.ok ? r.project : null;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

/** True when a key press belongs to a text field or other control that uses arrows itself. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) return target.type !== 'button' && target.type !== 'checkbox';
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}
