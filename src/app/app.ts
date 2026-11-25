import * as THREE from 'three';
// App state and the frame loop. Wires the pure modules (geometry, gestures) to the
// renderer and the DOM.

import {
  DEFAULT_PRESET, DEFAULT_PRINTER, PRESETS, PRINTERS, clayBounds, clayEnvelope, clayLimits, claysEqual, cloneClay, drawOnClay, exportFileName,
  presetClay, sculpt, strokeOnEnvelope,
  type Clay, type ClayContact, type ClayMemory, type PresetId, type PrinterId, type PrinterProfile, type SampleBox, type SculptFrame, type Shape, type ToolKind,
} from '../geometry';
import { HandControl } from '../gestures/handControl';
import { handContacts } from '../gestures/handContacts';
import { Pen } from '../gestures/pen';
import { PalmMotion, SWIPE_MIN, swipeSpin } from '../gestures/swipe';
import { motorRpm, newSpin, rpmOf, setMotorRpm, stepSpin, togglePause, type Spin } from '../gestures/spin';
import { FistHold } from '../gestures/fistHold';
import { BACKDROP, MAX_TIP_DOTS, type Stage, type Vec2 } from '../render/stage';
import { VideoBackdrop } from '../render/videoBackdrop';
import { Camera } from '../tracking/camera';
import { HandTracker } from '../tracking/handTracker';
import { coverFit, rawToView } from '../tracking/videoFit';
import type { Side } from '../tracking/handedness';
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
import { tuningValue, validTuning, type Tuning } from './tuning';
import { TuningPanel } from '../ui/tuningPanel';
import { DebugOverlay } from '../ui/debugOverlay';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const SIDES: Side[] = ['left', 'right'];
/** the display mesh follows a touch at most this often, ms */
const MESH_EVERY_MS = 30;
/** undo steps kept: each is a copy of the clay grid (about 0.7 MB) */
const UNDO_STEPS = 40;
/** with the wheel stopped, an arrow key turns the form this far, radians */
const JOG = Math.PI / 12;
/** an open hand only changes the speed when every contact is this far from the form, mm */
const SWIPE_CLEAR_MM = 25;
/** the ghost preview of a stroke is rebuilt this often while drawing, ms */
const GHOST_EVERY_MS = 80;
/** stroke and pen cursor color */
const DRAW_COLOR = 0xb49cff;
/** a touch session (one undo step) ends after this long without a change, ms */
const TOUCH_SESSION_MS = 400;
const TUNING_KEY = 'squlpture.tuning';

export class App {
  printer: PrinterProfile = PRINTERS[DEFAULT_PRINTER];
  preset: PresetId = DEFAULT_PRESET;
  /** the form: free-form clay, edited in place while sculpting */
  clay: Clay;
  /** goes up every time the clay changes */
  clayVersion = 0;
  /** what the display has not caught up with: some samples, or everything */
  private clayDirty: SampleBox | 'all' | null = 'all';
  private lastMeshMs = 0;
  /** size of the form, mm, for framing and for telling a swipe from a touch */
  private extent = { height: 70, radius: 40 };
  /** reduced motion (SPEC.md 8): slower idle spin, no decorative motion */
  reducedMotion = resolveReducedMotion(readJson('squlpture.reducedMotion'), matchMedia('(prefers-reduced-motion: reduce)').matches);
  spin: Spin;

  /** mouse fallback: one contact while a button is down */
  private drag: { kind: ToolKind; point: Vec2; pointerId: number } | null = null;
  private hover: Vec2 | null = null;

  readonly history = new History<Clay>(claysEqual, UNDO_STEPS);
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
  /** the contacts of both hands, rebuilt each tracking frame */
  private contacts: ClayContact[] = [];
  /** each contact's history: one first seen inside the clay is ignored until it has been outside */
  private readonly touchMemory: ClayMemory = new Map();
  /** the spin angle at the previous frame, so a touch sweeps the arc the clay turned through */
  private prevAngle = 0;
  /** a touch session is one undo step: open from the first change until 400 ms without one */
  private touchOpen = false;
  private lastTouchMs = 0;
  /** draw mode (prompts/02 Step 4): sketch one side of the form; touch shaping is off */
  drawMode = false;
  private readonly pen = new Pen();
  /** the stroke in progress, on the axis plane in mm, and who is drawing it */
  private stroke: { owner: Side | 'mouse'; points: Vec2[]; previewMs: number; envelope: Shape } | null = null;
  /** where the pen would draw right now (the pinch or fingertip of a hand), for the cursor */
  private penPos: Vec2 | null = null;
  private readonly palmMotion: Record<Side, PalmMotion> = { left: new PalmMotion(), right: new PalmMotion() };
  /** sideways palm speed of the hand that is swiping beside the form, view widths per second */
  private swipeVx = 0;
  private readonly fistHold = new FistHold();
  private readonly onboarding = new Onboarding();
  private readonly light = new LightMeter();
  /** a short message in the corner, and when it goes away (ms) */
  private notice = { text: '', until: 0 };
  private readonly cameraUi: CameraUi;
  private readonly backdrop: VideoBackdrop;
  private readonly undoBtn = $<HTMLButtonElement>('undo');
  private readonly redoBtn = $<HTMLButtonElement>('redo');
  private readonly spinInput = $<HTMLInputElement>('spin');
  private readonly spinOut = $<HTMLOutputElement>('spinOut');
  private readonly presetSelect = $<HTMLSelectElement>('preset');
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
    this.clay = saved?.clay ?? presetClay(this.preset, this.printer.minOpeningMm);
    this.refreshExtent();
    this.spin = newSpin(idleRpm(this.reducedMotion, this.tuning.spinRpm));
    this.bindSpin();
    this.bindPresets();
    this.bindPointer();
    this.bindDraw();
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
    this.bindProject();
    this.bindRecord();
    this.camera.onChange(s => {
      const live = s.state === 'live';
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

  setLook(look: Look): void {
    this.look = validLook(look);
    this.stage.setLook(this.look);
    try { localStorage.setItem('squlpture.look', JSON.stringify(this.look)); } catch { /* not remembered */ }
    this.scheduleAutosave();
  }

  get project(): Project {
    return { clay: this.clay, printer: this.printer.id, preset: this.preset, look: this.look };
  }

  /** The last session autosaves to localStorage shortly after each change (SPEC.md 7). */
  private scheduleAutosave(): void {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE_KEY, serializeProject(this.project)); } catch { /* storage full or blocked: skip */ }
    }, 500);
  }

  /** Save project: downloads a .squlpture.json with the clay and settings. */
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
    this.history.record(this.clay);
    this.printer = PRINTERS[r.project.printer];
    this.preset = r.project.preset;
    this.presetSelect.value = this.preset;
    this.setLook(r.project.look);
    this.lookPanel.sync();
    this.setClay(r.project.clay);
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
    this.clayDirty = 'all';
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

  /** Replace the whole form (a preset, undo, an opened project, a finished stroke). */
  setClay(clay: Clay): void {
    this.clay = clay;
    this.clayDirty = 'all';
    this.touchMemory.clear();
    this.afterClayChange();
    this.refreshExtent();
    this.stage.reframe();
  }

  /** Some samples of the clay changed in place. */
  private clayEdited(box: SampleBox): void {
    const d = this.clayDirty;
    if (d === null) this.clayDirty = { ...box };
    else if (d !== 'all') {
      d.i0 = Math.min(d.i0, box.i0); d.j0 = Math.min(d.j0, box.j0); d.k0 = Math.min(d.k0, box.k0);
      d.i1 = Math.max(d.i1, box.i1); d.j1 = Math.max(d.j1, box.j1); d.k1 = Math.max(d.k1, box.k1);
    }
    this.afterClayChange();
  }

  private afterClayChange(): void {
    this.clayVersion++;
    this.exportPanel?.markDirty();
    this.scheduleAutosave();
  }

  /** Measure the form and frame it (the camera only moves when it is not locked). */
  private refreshExtent(): void {
    const b = clayBounds(this.clay);
    this.extent = b
      ? { height: b.max[1], radius: Math.max(Math.abs(b.min[0]), b.max[0], Math.abs(b.min[2]), b.max[2]) }
      : { height: 20, radius: 20 };
    this.stage.frame(this.extent.height, this.extent.radius);
  }

  /** Switch printer: the checks and the overhang preview follow it. The clay does not change. */
  setPrinter(id: PrinterId): void {
    if (id === this.printer.id) return;
    this.printer = PRINTERS[id];
    this.lookPanel.sync();
    if (this.showOverhangs) this.clayDirty = 'all';
    this.exportPanel.markDirty();
    this.scheduleAutosave();
  }

  /** Load a starting shape. Undoable. */
  loadPreset(id: PresetId): void {
    this.endDrag();
    this.history.record(this.clay);
    this.preset = id;
    this.presetSelect.value = id;
    this.setClay(presetClay(id, this.printer.minOpeningMm));
  }

  /** Back to the current starting shape. Undoable. */
  reset(): void {
    this.loadPreset(this.preset);
  }

  undo(): void {
    this.endDrag();
    const c = this.history.undo(this.clay);
    if (c) this.setClay(c);
  }

  redo(): void {
    this.endDrag();
    const c = this.history.redo(this.clay);
    if (c) this.setClay(c);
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
      const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      // stopped: the arrows turn the form to another side. Running: they change the speed.
      if (dir && this.spin.paused) this.spin = { ...this.spin, angle: this.spin.angle + dir * JOG };
      else if (dir > 0) this.setSpinRpm(Math.min(Number(this.spinInput.max), now + step) || step);
      else if (dir < 0) this.setSpinRpm(Math.max(Number(this.spinInput.min), now - step) || -step);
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

  /** Mouse fallback: one contact. Drag in from outside pushes, Shift+drag grabs the clay
   *  and pulls it, Alt+drag scoops. */
  private bindPointer(): void {
    const canvas = this.stage.canvas;
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0 || this.drag) return;
      const p = this.stage.pointerToAxisPlane(e.clientX, e.clientY);
      if (!p) return;
      e.preventDefault();
      this.endTouch(); // the mouse takes over from the hands, as its own undo step
      canvas.setPointerCapture(e.pointerId);
      this.touchMemory.delete('mouse'); // each drag is classified from where it starts
      this.drag = { kind: e.shiftKey ? 'grab' : e.altKey ? 'scoop' : 'push', point: p, pointerId: e.pointerId };
      this.hover = p;
      if (this.drawMode && !this.stroke) this.beginStroke('mouse', p); // a drag is a stroke
    });
    canvas.addEventListener('pointermove', e => {
      const p = this.stage.pointerToAxisPlane(e.clientX, e.clientY);
      this.hover = p;
      if (this.drag && p && e.pointerId === this.drag.pointerId) {
        this.drag.point = p;
        if (this.stroke?.owner === 'mouse') this.addStrokePoint(p);
      }
    });
    const end = (e: PointerEvent) => {
      if (this.drag && e.pointerId === this.drag.pointerId) this.endDrag();
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.hover = null; });
  }

  /** Close the open touch session, committing its undo step. */
  private endTouch(): void {
    if (!this.touchOpen) return;
    this.touchOpen = false;
    this.history.commit(this.clay);
    this.refreshExtent();
  }

  /** Show a short message in the corner for a few seconds. */
  private flash(text: string, ms = 3000): void {
    this.notice = { text, until: performance.now() + ms };
  }

  /** End an in-progress drag or touch session (before undo, presets, etc.) so its snapshot is committed first. */
  private endDrag(): void {
    if (this.drag) {
      this.stage.canvas.releasePointerCapture?.(this.drag.pointerId);
      this.drag = null;
    }
    this.finishStroke(true);
    this.endTouch();
  }

  /** Draw mode on or off (the Draw button, D; Esc turns it off). A stroke in progress is dropped. */
  setDrawMode(on: boolean): void {
    if (on === this.drawMode) return;
    this.finishStroke(false);
    this.endDrag();
    this.pen.reset();
    this.penPos = null;
    this.drawMode = on;
    const b = $<HTMLButtonElement>('drawBtn');
    b.setAttribute('aria-pressed', String(on));
  }

  private bindDraw(): void {
    $('drawBtn').addEventListener('click', () => this.setDrawMode(!this.drawMode));
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === 'd') this.setDrawMode(!this.drawMode);
      else if (e.key === 'Escape' && this.drawMode && !this.recorder.recording) this.setDrawMode(false);
    });
  }

  private addStrokePoint(p: Vec2): void {
    const pts = this.stroke?.points;
    if (!pts) return;
    const last = pts[pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) > 0.5) pts.push({ ...p });
  }

  private beginStroke(owner: Side | 'mouse', p: Vec2): void {
    this.stroke = { owner, points: [{ ...p }], previewMs: 0, envelope: clayEnvelope(this.clay) };
  }

  /** The round shape the stroke in progress would make of the form's outline, or null if it
   *  is too short to mean anything. */
  private strokeShape(): Shape | null {
    if (!this.stroke) return null;
    return strokeOnEnvelope(this.stroke.envelope, this.stroke.points, {
      limits: clayLimits(this.clay), smoothMm: this.tuning.drawSmoothMm, blendMm: this.tuning.drawBlendMm,
    });
  }

  /** End the stroke in progress. Applied, the heights it covers become a round solid of the
   *  drawn outline, as one undo step; the rest of the form keeps what was sculpted. */
  private finishStroke(apply: boolean): void {
    if (!this.stroke) return;
    const { envelope, points } = this.stroke;
    const drawn = apply ? this.strokeShape() : null;
    this.stroke = null;
    this.stage.setStroke(null);
    this.stage.setGhost(null, this.printer);
    if (!drawn) { if (apply && points.length > 3) this.flash('That stroke was too short to change the form.'); return; }
    const next = drawOnClay(this.clay, envelope, drawn);
    if (claysEqual(next, this.clay)) return;
    this.history.record(this.clay);
    this.setClay(next);
  }

  /** Draw mode, once per tracking frame: the first hand to make the pen pose owns the stroke
   *  until it ends. Short dropouts of the pose are bridged (gestures/pen.ts). */
  private updatePen(toAxis: (p: { x: number; y: number }) => Vec2 | null): void {
    const pose = this.tuning.penPoint >= 0.5 ? 'point' : 'pinch';
    const read = (side: Side) => {
      const r = this.handControl.readings[side];
      if (!r) return null;
      return { on: r.gesture === pose, point: toAxis(pose === 'point' ? r.features.indexTip : r.features.pinchPoint) };
    };
    const owner = this.stroke && this.stroke.owner !== 'mouse' ? this.stroke.owner : null;
    const side = owner ?? SIDES.find(s => read(s)?.on) ?? SIDES.find(s => read(s)) ?? null;
    const hand = side ? read(side) : null;
    this.penPos = hand?.point ?? null;
    if (this.stroke?.owner === 'mouse') return;
    const on = !!hand?.on && !!hand.point;
    const ev = this.pen.update(on, this.tracker.sampleMs);
    if (ev.started && side && hand?.point) this.beginStroke(side, hand.point);
    else if (ev.ended) this.finishStroke(true);
    else if (ev.down && on) this.addStrokePoint(hand!.point!); // only while the pose is really held
  }

  /** Once per tracking frame: classify each hand, turn it into touch contacts on the axis
   *  plane, and measure its swipe. */
  private updateGestures(): void {
    const v = this.camera.video;
    if (this.camera.state !== 'live' || !v.videoWidth) {
      this.handControl.clear();
      for (const side of SIDES) this.palmMotion[side].reset();
      this.contacts = [];
      this.swipeVx = 0;
      this.penPos = null;
      if (this.stroke && this.stroke.owner !== 'mouse') { this.finishStroke(true); this.pen.reset(); }
      return;
    }
    const fresh = this.handControl.update(this.tracker.hands, this.tracker.seq, v.videoWidth / v.videoHeight, this.tracker.sampleMs);
    if (!fresh) return;
    // a raw landmark, mirrored like the display, cast onto the axis plane (SPEC.md 4.4)
    const fit = coverFit(v.videoWidth, v.videoHeight, innerWidth, innerHeight);
    const toAxis = (p: { x: number; y: number }) => {
      const { u, v: vv } = rawToView(p.x, p.y, fit);
      return this.stage.pointerToAxisPlane(u * innerWidth, vv * innerHeight);
    };
    const contacts: ClayContact[] = [];
    let vx = 0;
    for (const side of SIDES) {
      const reading = this.handControl.readings[side];
      const hand = this.tracker.hands.find(h => h.side === side);
      const motion = this.palmMotion[side];
      if (!reading || !hand) { motion.reset(); continue; }
      const own = handContacts(side, hand.landmarks, reading.gesture, reading.features, toAxis);
      contacts.push(...own);
      // an open hand well clear of the form swipes; near the form it shapes, and never both
      if (reading.gesture === 'open' && own.every(c => this.clearOfForm(c))) {
        const speed = motion.update(rawToView(reading.features.palm.x, reading.features.palm.y, fit).u, this.tracker.sampleMs);
        if (Math.abs(speed) > Math.abs(vx)) vx = speed;
      } else {
        motion.reset();
      }
    }
    this.contacts = contacts;
    this.swipeVx = vx;
    if (this.drawMode) this.updatePen(toAxis);
  }

  /** True when a contact is at least SWIPE_CLEAR_MM away from the form. */
  private clearOfForm(c: ClayContact): boolean {
    return Math.abs(c.x) > this.extent.radius + SWIPE_CLEAR_MM || c.y > this.extent.height + SWIPE_CLEAR_MM || c.y < -SWIPE_CLEAR_MM;
  }

  /** Spin: an open palm swipe beside the form changes the speed, which sticks; with the wheel
   *  stopped the swipe turns the form to another side instead. Both hands in fists, held,
   *  stop or start the wheel. */
  private updateSpin(dt: number): void {
    const r = this.handControl.readings;
    const bothFists = r.left?.gesture === 'fist' && r.right?.gesture === 'fist';
    if (this.fistHold.update(bothFists, dt)) this.togglePause();
    const before = this.spin.motor;
    const swiping = Math.abs(this.swipeVx) >= SWIPE_MIN;
    if (this.spin.paused && swiping) this.spin = { ...this.spin, angle: this.spin.angle + this.swipeVx * this.tuning.swipeGain * dt };
    else this.spin = swipeSpin(this.spin, this.swipeVx, dt, this.tuning.swipeGain);
    this.spin = stepSpin(this.spin, dt);
    if (this.spin.motor !== before) this.syncSpinControls();
    this.spinLabel.textContent = this.fistHold.progress > 0.15 ? (this.spin.paused ? 'Starting…' : 'Stopping…')
      : swiping ? (this.spin.paused ? 'Turning' : 'Speed') : this.spin.paused ? 'Stopped: a touch shapes one spot' : '';
  }

  /** One frame of sculpting: everything that touches the clay shapes it, hands or mouse, with
   *  the wheel spinning (a ring) or stopped (one spot). A touch session is one undo step. */
  private updateTouch(dt: number, now: number): SculptFrame {
    const contacts: ClayContact[] =
      this.drawMode ? [] // draw mode sketches instead
      : this.drag ? [{ id: 'mouse', kind: this.drag.kind, x: this.drag.point.x, y: this.drag.point.y }]
      : this.contacts;
    const t = this.tuning;
    const frame = sculpt(this.clay, contacts, this.touchMemory, {
      dt, nowMs: now, angle: this.spin.angle, prevAngle: this.prevAngle,
      params: { strength: t.strength, fingerMm: t.fingerMm, scoopMm: t.scoopMm, palmMm: t.palmMm, grabMm: t.grabMm, volume: t.volume, smooth: t.smooth },
      // the undo snapshot: the clay as it was before this session's first change
      beforeChange: () => { if (!this.touchOpen) { this.history.begin(cloneClay(this.clay)); this.touchOpen = true; } },
    });
    this.prevAngle = this.spin.angle;
    if (frame.changed) {
      this.lastTouchMs = now;
      this.clayEdited(frame.dirty!);
    } else if (this.touchOpen && !this.drag && now - this.lastTouchMs > TOUCH_SESSION_MS) {
      this.endTouch();
    }
    return frame;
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
    this.handsIndicator.update(this.camera.state, this.tracker, live && this.light.update(this.camera.video, now));

    this.updateGestures();
    this.updateSpin(dt);
    this.stage.setSpinAngle(this.spin.angle);
    this.spinOut.textContent = this.spin.paused && Math.abs(rpmOf(this.spin)) < 0.5 ? 'stopped' : `${Math.round(rpmOf(this.spin))} rpm`;

    const frame = this.updateTouch(dt, now);
    const kindOf = new Map((this.drag ? [{ id: 'mouse', kind: this.drag.kind }] : this.contacts).map(c => [c.id, c.kind]));
    const actingKinds = new Set([...frame.acting].map(id => kindOf.get(id)));
    // the camera stays fixed while shaping, so the hand-to-clay mapping is stable
    this.stage.framingLocked = !!this.drag || this.touchOpen || frame.acting.size > 0 || !!this.stroke;
    this.stage.setFingertips(this.drawMode ? [] : this.contacts.filter(c => c.kind !== 'palm').slice(0, MAX_TIP_DOTS).map(c => ({ x: c.x, y: c.y, active: frame.acting.has(c.id) })));
    if (this.drawMode) {
      // the pen: the mouse while it is in use, else the hand's pinch or fingertip
      this.stage.setCursor(this.drag?.point ?? this.penPos ?? this.hover, DRAW_COLOR, !!this.stroke);
      if (this.stroke && now - this.stroke.previewMs >= GHOST_EVERY_MS) {
        this.stroke.previewMs = now;
        this.stage.setStroke(this.stroke.points);
        this.stage.setGhost(this.strokeShape(), this.printer);
      }
    } else {
      this.stage.setCursor(this.drag?.point ?? this.hover, 0xffffff, !!this.drag); // mouse only
    }
    this.onboarding.update(live && this.tracker.state === 'ready', this.tracker.hands.length > 0, {
      pushing: actingKinds.has('push') || actingKinds.has('palm'), scooping: actingKinds.has('scoop'), grabbing: actingKinds.has('grab'),
      swiping: Math.abs(this.swipeVx) >= SWIPE_MIN, paused: this.spin.paused,
    }, dt, now);

    this.hint.textContent = now < this.notice.until ? this.notice.text
      : this.drawMode ? `${!live ? 'Drag' : this.tuning.penPoint >= 0.5 ? 'Point' : 'Pinch'} and draw one side of the form. D or Esc when done.`
      : '';
    if (this.recorder.recording) $('recTime').textContent = formatElapsed(now - this.recorder.startedAt);
    this.backdrop.update(innerWidth, innerHeight);
    // each contact as the overlay colors it: what it does, or idle while it is ignored
    const modes = new Map([...frame.states].map(([id, state]) => [id, state === 'idle' ? 'idle' : kindOf.get(id) ?? 'push']));
    this.debugOverlay.draw(live ? this.tracker.hands : [], this.camera.video, modes, {
      trackHz: this.tracker.rateHz, detectMs: this.tracker.lastDetectMs, frameMs: this.frameMs,
      delegate: this.tracker.delegate ?? '', detectSize: this.tracker.detectSize,
      pose: Object.values(this.handControl.readings).map(r => {
        const extra = [frame.states.get(`${r!.side}-pinch`), frame.states.get(`${r!.side}-palm`)].filter(Boolean).join(' ');
        return `${r!.side}: ${r!.gesture} (pinch ${r!.features.pinchRatio.toFixed(2)})${extra ? ' ' + extra : ''}`;
      }).join('  '),
    });
    this.exportPanel.update();
    this.undoBtn.disabled = !this.history.canUndo;
    this.redoBtn.disabled = !this.history.canRedo;
    // rebuilding the touched blocks of the display mesh costs a few ms: do it about 30 times a second
    if (this.clayDirty && (this.clayDirty === 'all' || now - this.lastMeshMs >= MESH_EVERY_MS)) {
      this.stage.setClay(this.clay, this.clayDirty === 'all' ? null : this.clayDirty, this.showOverhangs ? this.printer.overhangDeg : null);
      this.clayDirty = null;
      this.lastMeshMs = now;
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
