import * as THREE from 'three';
// App state and the frame loop. Wires the pure modules (geometry, gestures) to the
// renderer and the DOM.

import {
  DEFAULT_PRESET, DEFAULT_PRINTER, PRESETS, PRINTERS, axisToClay, buildStroke, checkStrokes, clayBounds, clayNear, claysEqual, cloneClay, exportFileName,
  FINE_CELL_MM, CELL_MM, packClay, presetClay, previewStatus, setWorkingCell, snapStroke, solidBox, unpackClay,
  type AirStroke, type Clay, type ClayContact, type ContactState, type PresetId, type PrinterId, type PrinterProfile,
  type StrokeKind, type StrokeStatus, type ToolKind,
} from '../geometry';
import { HandControl } from '../gestures/handControl';
import { handContacts } from '../gestures/handContacts';
import { Pen } from '../gestures/pen';
import { motorRpm, newSpin, rpmOf, setMotorRpm, stepSpin, togglePause, type Spin } from '../gestures/spin';
import { PinchTurn, dragTurn, newTurn, pressTurn, releaseTurn, stepTurn, type Turn } from '../gestures/turn';
import { BACKDROP, MAX_PIXEL_RATIO, MAX_TIP_DOTS, type Stage, type Vec2 } from '../render/stage';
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
import { SettingsPanel } from '../ui/settingsPanel';
import { validLook, type Look } from '../render/materials';
import { FrameBudget, GFX_LEVELS, GraphicsGovernor, HANDS_CAP_HOLD_MS, frameCap, governorInterval } from '../render/frameBudget';
import { History } from './history';
import { idleRpm, resolveReducedMotion, rpmAfterMotionChange } from './motion';
import { Recorder, formatElapsed } from './recorder';
import { PROJECT_EXT, parseProject, serializeProject, type Project } from './project';
import { tuningValue, storedTuning, validTuning, type Tuning } from './tuning';
import { TuningPanel } from '../ui/tuningPanel';
import { DebugOverlay } from '../ui/debugOverlay';
import { PerfRecorder } from './perfRecorder';
import { applyPatch, type Display, type EngineResult } from './clayEngine';
import { SculptClient } from './sculptClient';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const SIDES: Side[] = ['left', 'right'];
/** the longest step of sculpting sent to the engine at once, s (frames that waited for it are added up) */
const MAX_SCULPT_DT = 0.1;
/** undo steps kept: each shares every brick of the clay that did not change since */
const UNDO_STEPS = 40;
/** the stroke in progress is rebuilt and checked this often while drawing, ms */
const PREVIEW_EVERY_MS = 50;
/** the pen eases toward the tracked hand over about this long, s: tracking runs slower than
 *  the screen, and while the form spins the stroke is sampled every frame */
const PEN_EASE_S = 0.04;
/** after sculpting, which strokes print is checked again at most this often, ms */
const STATUS_EVERY_MS = 250;
/** stroke thickness range and steps (the [ and ] keys), mm */
const THICK_MIN = 0.6, THICK_MAX = 12;
/** pen cursor color */
const DRAW_COLOR = 0xb49cff;
const BRUSH_KEY = 'squlpture.brush';

/** What undo steps through: the clay and the drawn strokes. */
type Model = { clay: Clay; strokes: AirStroke[] };
const modelsEqual = (a: Model, b: Model) =>
  a.strokes.length === b.strokes.length && a.strokes.every((s, i) => s === b.strokes[i]) && claysEqual(a.clay, b.clay);
/** a touch session (one undo step) ends after this long without a change, ms */
const TOUCH_SESSION_MS = 400;
const TUNING_KEY = 'squlpture.tuning';

export class App {
  printer: PrinterProfile = PRINTERS[DEFAULT_PRINTER];
  preset: PresetId = DEFAULT_PRESET;
  /** the form: free-form clay. The sculpt engine (in a worker) shapes its own copy and sends
   *  back the bricks that changed, which are put into this one. */
  clay: Clay;
  /** goes up every time the clay changes */
  clayVersion = 0;
  private readonly sculptor: SculptClient;
  /** time not yet sent to the engine (it was busy), s */
  private pendingDt = 0;
  /** the engine remembers contacts or has a squash open: it needs frames even without contacts */
  private engineActive = false;
  /** each contact's state and whether it shaped the clay, from the engine's latest step */
  private touchStates = new Map<string, ContactState>();
  private touchActing = new Set<string>();
  /** size of the form, mm, for framing */
  private extent = { height: 70, radius: 40 };
  /** reduced motion (SPEC.md 8): slower idle spin, no decorative motion */
  reducedMotion = resolveReducedMotion(readJson('squlpture.reducedMotion'), matchMedia('(prefers-reduced-motion: reduce)').matches);
  spin: Spin;

  /** mouse fallback: one contact while a button is down. Each drag is its own contact (`id`),
   *  so it is classified from where it starts. */
  private drag: { id: string; kind: ToolKind; point: Vec2; pointerId: number } | null = null;
  private drags = 0;
  /** F is held: every contact smooths. Q is held: a mouse drag is an open palm (for squash). */
  private smoothHeld = false;
  private palmHeld = false;
  /** turning the stopped form: what the arrow keys, a drag on the form and the turning pinch
   *  have asked for and the form has not yet turned (gestures/turn.ts) */
  private turn: Turn = newTurn();
  /** a mouse drag that started on the form, with the wheel stopped: it turns the form */
  private turnDrag: { pointerId: number; x: number } | null = null;
  /** the pinch that turns the form (one hand, a setting), and the hand while it does */
  private readonly pinchTurn = new PinchTurn();
  private turningSide: Side | null = null;
  private hover: Vec2 | null = null;

  readonly history = new History<Model>(modelsEqual, UNDO_STEPS);
  /** lines and ribbons drawn in the air, in the clay's frame (geometry/airStroke.ts) */
  strokes: AirStroke[] = [];
  /** which strokes print, and why not */
  strokeStatus: StrokeStatus[] = [];
  /** the clay version the stroke statuses were checked against */
  private statusVersion = -1;
  private lastStatusMs = 0;
  /** the pen: line or ribbon, and its thickness, remembered per browser */
  brush: { kind: StrokeKind; thicknessMm: number } = validBrush(readJson(BRUSH_KEY));
  private readonly exportPanel: ExportPanel;
  private readonly lookPanel: LookPanel;
  private readonly settingsPanel: SettingsPanel;
  /** material preset and tint (SPEC.md 5), remembered per browser */
  look: Look = validLook(readJson('squlpture.look'));
  /** tint surfaces steeper than the printer allows (SPEC.md 5) */
  showOverhangs = readJson('squlpture.overhangs') === true;
  /** performance fallback: translucent presets drawn without transmission (SPEC.md 5) */
  simpleMaterial = false;
  /** full graphics (transmission, up to 1.5x) even while the camera and hand tracking run.
   *  Off by default: on an Intel Iris Plus Mac the two together could reset the GPU. */
  fullGraphics = readJson('squlpture.fullGraphics') === true;
  /** the clay in 1 mm cells instead of 2 mm (Settings; ?cell=1 or ?cell=2 for one visit) */
  fineDetail = readFineDetail();
  /** live-tunable feel values (Shift+T) */
  tuning: Tuning = validTuning(readJson(TUNING_KEY));
  private readonly tuningPanel: TuningPanel;
  private readonly debugOverlay = new DebugOverlay();
  /** the perf report: P or ?perf records 10 s (prompts/05 Step 0) */
  private readonly perf: PerfRecorder;
  /** some contact shaped the clay this frame (for the perf report) */
  private actingNow = false;
  /** frame time, ms, smoothed, for the debug overlay */
  private frameMs = 16;
  private readonly frameBudget = new FrameBudget();
  private perfFallback = new URLSearchParams(location.search).get('perf') !== 'off';
  /** safe graphics: 1x, 30 fps, cheap materials, hand tracking on the CPU. Turned on by itself
   *  after the graphics card resets (main.ts), and kept until turned off in Settings: on an
   *  Intel Iris Plus Mac a reset can come back and take the whole machine down. */
  safeGraphics = readSafeGraphics();
  /** while the camera runs: resolution and frame rate from how well frames keep up */
  private governor = newGovernor(this.safeGraphics);
  /** frames drawn per second at most; 0 = as many as the screen shows */
  private maxFps = 0;
  /** the cap in force this frame: maxFps, or lower while hands are tracked (frameCap) */
  private fpsCapNow = 0;
  /** when the tracker last had a hand, with the camera on */
  private handsSeenMs = -Infinity;
  readonly camera = new Camera();
  readonly tracker = new HandTracker();
  private readonly handsIndicator = new HandsIndicator();
  readonly handControl = new HandControl();
  /** the contacts of both hands, rebuilt each tracking frame */
  private contacts: ClayContact[] = [];
  /** the spin angle at the previous frame, so a touch sweeps the arc the clay turned through */
  private prevAngle = 0;
  /** a touch session is one undo step: open from the first change until 400 ms without one */
  private touchOpen = false;
  private lastTouchMs = 0;
  /** draw mode: pinch and draw lines and ribbons in the air; touch shaping is off */
  drawMode = false;
  private readonly pen = new Pen();
  /** the stroke in progress: who draws it, the raw pen path in the clay frame (mm), and the
   *  latest preview of it */
  private stroke: { owner: Side | 'mouse'; raw: number[]; previewMs: number; preview: AirStroke | null; valid: boolean } | null = null;
  /** where the tracked hand's pen is (the pinch or fingertip), on the axis plane, mm */
  private penTarget: Vec2 | null = null;
  /** the pen as drawn: eased toward penTarget every frame */
  private penPos: Vec2 | null = null;
  /** the form was turned by hand this frame: arrow keys, a drag, the turning pinch (for the walkthrough) */
  private turned = false;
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
  private readonly stoppedChip = $<HTMLSpanElement>('stopped');

  private autosaveTimer = 0;
  private readonly recorder = new Recorder();

  constructor(private readonly stage: Stage) {
    this.perf = new PerfRecorder(stage.renderer, this.tracker, () => {
      const v = this.camera.video, level = GFX_LEVELS[this.governor.level];
      return {
        fpsCap: this.fpsCapNow,
        governor: `level ${this.governor.level} of ${GFX_LEVELS.length - 1} (${level.ratio}x, ${level.fps} fps)${this.cameraLimits ? '' : ', not in use'}`,
        safeGraphics: this.safeGraphics,
        fullGraphics: this.fullGraphics,
        material: `${this.look.material}${this.safeGraphics || this.simpleMaterial || this.cameraLimits ? ' (simple)' : ''}`,
        camera: this.camera.state,
        video: v.videoWidth ? `${v.videoWidth}x${v.videoHeight}` : '–',
      };
    });
    setWorkingCell(this.fineDetail ? FINE_CELL_MM : CELL_MM); // before any clay is made or opened
    // pick up where the last session left off (SPEC.md 7), else the starting lump
    const saved = readAutosave();
    if (saved) {
      this.printer = PRINTERS[saved.printer];
      this.preset = saved.preset;
      this.look = saved.look;
    }
    this.clay = saved?.clay ?? presetClay(this.preset, this.printer.minOpeningMm);
    this.strokes = saved?.strokes ?? [];
    this.sculptor = new SculptClient(r => this.onSculpt(r), new URLSearchParams(location.search).get('sculpt') === 'main');
    this.sculptor.onFallBack = () => this.sculptor.load(this.clay, this.display);
    this.sculptor.load(this.clay, this.display);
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
    this.settingsPanel = new SettingsPanel(this);
    // one panel at a time, so the right edge never fills up
    const panels = [this.exportPanel, this.lookPanel, this.tuningPanel, this.settingsPanel];
    for (const p of panels) p.onOpen = () => { for (const q of panels) if (q !== p) q.toggle(false, false); };
    this.applyTuning();
    this.stage.setLook(this.look);
    this.refreshStrokeStatus(); // strokes from the autosave
    this.refreshExtent();
    this.applyReducedMotion();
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
      else if (k === 's') this.settingsPanel.toggle();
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
    return { clay: this.clay, strokes: this.strokes, printer: this.printer.id, preset: this.preset, look: this.look };
  }

  /** The current clay and strokes as an undo step. `copy`: copy the clay, for a step taken
   *  while the clay itself stays in use (it is sculpted in place). */
  private model(copy = false): Model {
    return { clay: copy ? cloneClay(this.clay) : this.clay, strokes: this.strokes };
  }

  /** Replace the clay and strokes (undo, redo, presets, opened projects). */
  private setModel(m: Model): void {
    if (m.clay !== this.clay) {
      const same = claysEqual(m.clay, this.clay);
      this.clay = m.clay;
      // the engine starts over from this clay; results of steps sent before now are dropped
      this.sculptor.load(this.clay, this.display);
      this.touchStates.clear();
      this.touchActing.clear();
      this.engineActive = false;
      this.stage.setSquash(null);
      if (!same) { this.refreshExtent(); this.stage.reframe(); }
    }
    this.setStrokes(m.strokes);
  }

  /** The strokes changed (a new one, a snap, undo). */
  private setStrokes(strokes: AirStroke[]): void {
    this.strokes = strokes;
    this.afterClayChange();
    this.refreshStrokeStatus();
    this.refreshExtent();
  }

  /** Check which strokes print, and show them so. */
  private refreshStrokeStatus(): void {
    this.strokeStatus = checkStrokes(this.clay, this.strokes, this.printer.minWallMm);
    this.statusVersion = this.clayVersion;
    this.lastStatusMs = performance.now();
    this.stage.setStrokes(this.strokes.map((stroke, i) => ({ stroke, valid: this.strokeStatus[i].valid })));
    this.exportPanel?.markDirty();
    this.syncStrokeNote();
  }

  /** The strokes that print. */
  private get printing(): AirStroke[] {
    return this.strokes.filter((_, i) => this.strokeStatus[i]?.valid);
  }

  /** The newest stroke that won't print, if any. */
  private latestProblem(): { index: number; status: StrokeStatus } | null {
    for (let i = this.strokes.length - 1; i >= 0; i--) if (!this.strokeStatus[i]?.valid) return { index: i, status: this.strokeStatus[i] };
    return null;
  }

  /** The note under the hint: how many strokes won't print and why, with a snap button for a
   *  loose one. */
  private syncStrokeNote(): void {
    const note = $<HTMLDivElement>('strokeNote');
    const bad = this.strokeStatus.filter(s => !s.valid).length;
    const latest = this.latestProblem();
    note.hidden = !latest;
    if (!latest) return;
    $('strokeWhy').textContent = `${bad === 1 ? 'A stroke won\u2019t print' : `${bad} strokes won\u2019t print`}: ${latest.status.reason}.`;
    const snappable = latest.status.problem !== 'thin';
    $<HTMLButtonElement>('snapBtn').hidden = !snappable;
    $('strokeHow').textContent = snappable ? 'or undo' : `${navigator.platform.startsWith('Mac') ? '\u2318' : 'Ctrl+'}Z to undo`;
  }

  /** Bend the newest loose stroke's nearer end onto the nearest surface. Undoable. */
  snapLatest(): void {
    this.endDrag(); // a stroke in progress ends first, so it can be the one snapped
    const latest = this.latestProblem();
    if (!latest || latest.status.problem === 'thin') return;
    const snapped = snapStroke(this.clay, this.printing, this.strokes[latest.index]);
    if (!snapped) { this.flash('There is no surface to snap that stroke to.'); return; }
    this.history.record(this.model(true));
    this.setStrokes(this.strokes.map((s, i) => (i === latest.index ? snapped : s)));
    if (!this.strokeStatus[latest.index].valid) this.flash('Snapped, but it still doesn\u2019t reach far enough in. Snap again or undo.', 4000);
    else this.flash('Snapped to the surface.', 2000);
  }

  /** The last session autosaves to localStorage shortly after each change (SPEC.md 7). */
  private scheduleAutosave(): void {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      const t0 = performance.now();
      try { localStorage.setItem(AUTOSAVE_KEY, serializeProject(this.project)); } catch { /* storage full or blocked: skip */ }
      this.perf.add('autosave', performance.now() - t0);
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
    this.history.record(this.model());
    this.printer = PRINTERS[r.project.printer];
    this.preset = r.project.preset;
    this.presetSelect.value = this.preset;
    this.setLook(r.project.look);
    this.lookPanel.sync();
    this.setModel({ clay: r.project.clay, strokes: r.project.strokes });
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
      this.settingsPanel.toggle(false, false);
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
      const error = f.size > 30_000_000 ? 'This file is not a squlpture project.' : this.openProject(await f.text());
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
    this.sculptor.remesh(this.display);
    try { localStorage.setItem('squlpture.overhangs', JSON.stringify(on)); } catch { /* not remembered */ }
  }

  /** Back to the full material after the performance fallback. The user chose looks over
   *  speed, so it stays that way until the page is reloaded. The camera's own limits stay. */
  useFullQuality(): void {
    this.simpleMaterial = false;
    this.perfFallback = false;
    this.updateGraphics();
  }

  /** Safe graphics on or off (Settings). Remembered per browser. */
  setSafeGraphics(on: boolean): void {
    this.safeGraphics = on;
    try { if (on) localStorage.setItem(SAFE_KEY, '1'); else localStorage.removeItem(SAFE_KEY); } catch { /* not remembered */ }
    this.governor = newGovernor(on);
    this.updateGraphics();
    this.sculptor.remesh(this.display); // safe graphics draws a lighter mesh
  }

  /** Fine detail on or off (Settings): the clay in 1 mm cells or 2 mm. The form is brought to
   *  the new cells (going coarser loses detail finer than them). Undoable; remembered per browser. */
  setFineDetail(on: boolean): void {
    if (on === this.fineDetail) return;
    this.fineDetail = on;
    try { localStorage.setItem(FINE_KEY, JSON.stringify(on)); } catch { /* not remembered */ }
    setWorkingCell(on ? FINE_CELL_MM : CELL_MM);
    const clay = unpackClay(packClay(this.clay));
    if (!clay) return;
    this.endDrag();
    this.history.record(this.model());
    this.setModel({ clay, strokes: this.strokes });
    this.flash(on ? 'Fine detail: 1 mm cells.' : 'Normal detail: 2 mm cells.');
  }

  /** Full graphics while the camera runs (Look panel). Remembered per browser. */
  setFullGraphics(on: boolean): void {
    this.fullGraphics = on;
    try { localStorage.setItem('squlpture.fullGraphics', JSON.stringify(on)); } catch { /* not remembered */ }
    this.updateGraphics();
  }

  /** True while the camera runs with the camera's graphics limits (not full graphics). */
  private get cameraLimits(): boolean {
    return this.camera.state === 'live' && !this.fullGraphics;
  }

  /** Hand tracking and rendering share the GPU; kept saturated, an Intel Iris Plus Mac reset it
   *  and once hung the machine. So while the camera runs: cheap materials, and the resolution
   *  and frame rate the governor allows (1x at 60 fps to start, 1.25x only while frames keep
   *  up, 30 fps if they don't). Safe graphics: 1x, 30 fps, tracking on the CPU. */
  private updateGraphics(): void {
    const level = GFX_LEVELS[this.governor.level];
    const cam = this.cameraLimits;
    const simple = this.safeGraphics || this.simpleMaterial || cam;
    const ratio = this.safeGraphics || this.simpleMaterial ? 1 : cam ? level.ratio : MAX_PIXEL_RATIO;
    this.maxFps = this.safeGraphics || cam ? level.fps : 0;
    this.stage.setSimple(simple, ratio);
    this.tracker.setPreferCpu(this.safeGraphics);
  }

  setTuning(t: Tuning): void {
    this.tuning = t;
    try { localStorage.setItem(TUNING_KEY, JSON.stringify(storedTuning(t))); } catch { /* not remembered */ }
    this.applyTuning();
  }

  /** Push tuning values to the parts that hold their own copy. */
  private applyTuning(): void {
    const t = this.tuning;
    this.tracker.setFilter({ minCutoff: t.filterMinCutoff, beta: t.filterBeta, dCutoff: 1 });
    this.tracker.setDetectWidth(tuningValue(t, 'detectWidth'));
    this.tracker.setConfidence(t.trackConfidence);
  }

  /** While the camera runs, the governor sets resolution and frame rate. Otherwise: if frames
   *  stay over 25 ms for 2 s, render at 1x without transmission, and say so. */
  private watchFrameTime(frameMs: number): void {
    if (document.hidden) return;
    if (this.cameraLimits && !this.safeGraphics) {
      if (!this.perfFallback || !this.governor.push(frameMs)) return;
      this.updateGraphics();
      if (this.governor.level === 0) this.flash('Lowered the frame rate so the graphics chip keeps up.', 5000);
      return;
    }
    if (!this.perfFallback || this.simpleMaterial) return;
    if (!this.frameBudget.push(frameMs)) return;
    this.simpleMaterial = true;
    this.updateGraphics();
    this.lookPanel.sync();
    this.flash('Switched to a simpler material to keep motion smooth.', 6000);
  }

  /** How the engine builds the display mesh: the overhang tint's limit while the tint is on,
   *  and every sample of the clay, or every other one in safe graphics (a quarter of the
   *  triangles; the clay itself stays 1 mm). ?mesh=1|2 sets the step, for measuring. */
  private get display(): Display {
    const pin = Number(new URLSearchParams(location.search).get('mesh'));
    return { overhangDeg: this.showOverhangs ? this.printer.overhangDeg : null, step: pin === 1 || pin === 2 ? pin : this.safeGraphics ? 2 : 1 };
  }

  /** A result from the sculpt engine: the bricks a step changed go into this copy of the clay
   *  (the first change of a touch session takes the undo snapshot first), and the display
   *  blocks it rebuilt go to the stage. */
  private onSculpt(r: EngineResult): void {
    const t0 = performance.now();
    if (r.kind === 'frame') {
      this.touchStates = new Map(r.states);
      this.touchActing = new Set(r.acting);
      this.engineActive = r.active;
      this.perf.add('sculpt', r.sculptMs);
      if (r.changed && r.patch) {
        if (!this.touchOpen) { this.history.begin(this.model(true)); this.touchOpen = true; }
        applyPatch(this.clay, r.patch);
        this.lastTouchMs = t0;
        this.afterClayChange();
      }
      this.stage.setSquash(r.squash);
      // a squash ended: the strokes go where the clay they sit on went (their thickness stays)
      if (r.baked && this.strokes.length) {
        const { xz, y } = r.baked;
        this.setStrokes(this.strokes.map(st => ({ ...st, points: st.points.map((v, n) => v * (n % 3 === 1 ? y : xz)) })));
      }
    }
    if (r.chunks.length || r.full) {
      this.perf.add('remesh', r.meshMs);
      this.stage.setChunks(r.chunks, r.full);
    }
    this.perf.add('apply', performance.now() - t0);
  }

  private afterClayChange(): void {
    this.clayVersion++;
    this.exportPanel?.markDirty();
    this.scheduleAutosave();
  }

  /** Measure the form and the strokes that print, and frame them (the camera only moves when
   *  it is not locked). */
  private refreshExtent(): void {
    const b = this.strokes.length ? solidBox(this.clay, this.printing) : clayBounds(this.clay);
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
    this.refreshStrokeStatus(); // the minimum thickness changed
    if (this.showOverhangs) this.sculptor.remesh(this.display);
    this.exportPanel.markDirty();
    this.scheduleAutosave();
  }

  /** Load a starting shape, with no strokes. Undoable. */
  loadPreset(id: PresetId): void {
    this.endDrag();
    this.history.record(this.model());
    this.preset = id;
    this.presetSelect.value = id;
    this.setModel({ clay: presetClay(id, this.printer.minOpeningMm), strokes: [] });
  }

  /** Back to the current starting shape, strokes cleared. Undoable. */
  reset(): void {
    this.loadPreset(this.preset);
  }

  /** Undo the last change: a touch session, a stroke, a snap, a preset. */
  undo(): void {
    this.endDrag();
    const m = this.history.undo(this.model());
    if (m) this.setModel(m);
  }

  redo(): void {
    this.endDrag();
    const m = this.history.redo(this.model());
    if (m) this.setModel(m);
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

  /** Stop or start the wheel on purpose (Space, or the button in Settings). It never stops on
   *  its own, and hands never change it: sculpting movements kept doing that by accident. */
  togglePause(): void {
    this.spin = togglePause(this.spin);
    this.syncSpinControls();
  }

  private syncSpinControls(): void {
    const pause = $<HTMLButtonElement>('pauseBtn');
    pause.setAttribute('aria-pressed', String(this.spin.paused));
    pause.setAttribute('aria-label', this.spin.paused ? 'Start the wheel' : 'Stop the wheel');
    pause.title = `${this.spin.paused ? 'Start' : 'Stop'} the wheel (Space)`;
    this.stoppedChip.hidden = !this.spin.paused;
    const wheel = $<HTMLButtonElement>('wheelBtn');
    wheel.setAttribute('aria-pressed', String(this.spin.paused));
    wheel.setAttribute('aria-label', this.spin.paused ? 'Start the wheel' : 'Stop the wheel');
    wheel.title = `${this.spin.paused ? 'Start' : 'Stop'} the wheel (Space)`;
    if (!this.spin.paused) { this.turn = newTurn(); this.pinchTurn.reset(); this.turningSide = null; }
    if (document.activeElement !== this.spinInput) this.spinInput.value = String(this.spin.paused ? 0 : Math.round(motorRpm(this.spin)));
  }

  private bindSpin(): void {
    this.syncSpinControls();
    this.spinInput.addEventListener('input', () => this.setSpinRpm(Number(this.spinInput.value)));
    $('pauseBtn').addEventListener('click', () => this.togglePause());
    $('wheelBtn').addEventListener('click', () => this.togglePause());
    const arrow = (e: KeyboardEvent): -1 | 0 | 1 => (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0);
    addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === ' ') {
        // Space is the wheel, wherever the focus was left by the mouse (a slider, a button):
        // only a text field, or a button reached with the keyboard, keeps it
        if (spaceBelongsTo(e.target)) return;
        e.preventDefault();
        if (!e.repeat) this.togglePause();
        return;
      }
      if (isTyping(e.target)) return;
      const dir = arrow(e);
      if (!dir) return;
      e.preventDefault();
      // stopped: the arrows turn the form to another side. Running: they change the speed.
      if (this.spin.paused) { if (!e.repeat) this.turn = pressTurn(this.turn, dir); return; }
      const step = Number(this.spinInput.step) * 2, now = Math.round(motorRpm(this.spin));
      if (dir > 0) this.setSpinRpm(Math.min(Number(this.spinInput.max), now + step) || step);
      else this.setSpinRpm(Math.max(Number(this.spinInput.min), now - step) || -step);
    });
    addEventListener('keyup', e => {
      const dir = arrow(e);
      if (dir) this.turn = releaseTurn(this.turn, dir);
      // a button activates when Space comes up: not when the press went to the wheel
      else if (e.key === ' ' && !spaceBelongsTo(e.target)) e.preventDefault();
    });
    addEventListener('blur', () => { this.turn = { ...this.turn, held: 0, heldS: 0 }; });
  }

  private bindPresets(): void {
    this.presetSelect.innerHTML = (Object.keys(PRESETS) as PresetId[])
      .map(id => `<option value="${id}">${PRESETS[id].label}</option>`).join('');
    this.presetSelect.value = this.preset;
    // (the focus leaves the list after a choice, so Space is the wheel again)
    this.presetSelect.addEventListener('change', () => { this.loadPreset(this.presetSelect.value as PresetId); this.presetSelect.blur(); });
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
      // with the wheel stopped, a plain drag that starts on the form turns it (a drag that
      // shapes starts beside the form and comes in)
      if (this.spin.paused && !this.drawMode && !e.shiftKey && !e.altKey && !this.palmHeld && !this.smoothHeld && !this.turnDrag
        && this.stage.overForm(e.clientX, e.clientY)) {
        canvas.setPointerCapture(e.pointerId);
        this.turnDrag = { pointerId: e.pointerId, x: p.x };
        canvas.style.cursor = 'grabbing';
        return;
      }
      this.endTouch(); // the mouse takes over from the hands, as its own undo step
      canvas.setPointerCapture(e.pointerId);
      this.drag = { id: `mouse-${++this.drags}`, kind: e.shiftKey ? 'grab' : e.altKey ? 'scoop' : this.palmHeld ? 'palm' : 'push', point: p, pointerId: e.pointerId };
      this.hover = p;
      if (this.drawMode && !this.stroke) this.beginStroke('mouse'); // a drag is a stroke
    });
    canvas.addEventListener('pointermove', e => {
      const p = this.stage.pointerToAxisPlane(e.clientX, e.clientY);
      if (this.turnDrag && e.pointerId === this.turnDrag.pointerId) {
        if (p && this.spin.paused) { this.turn = dragTurn(this.turn, p.x - this.turnDrag.x, this.extent.radius, this.tuning.turnGain); this.turnDrag.x = p.x; }
        return;
      }
      this.hover = p;
      if (this.drag && p && e.pointerId === this.drag.pointerId) {
        this.drag.point = p;
      }
    });
    const end = (e: PointerEvent) => {
      if (this.turnDrag && e.pointerId === this.turnDrag.pointerId) {
        canvas.releasePointerCapture?.(e.pointerId);
        this.turnDrag = null;
        canvas.style.cursor = '';
      }
      if (this.drag && e.pointerId === this.drag.pointerId) this.endDrag();
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.hover = null; });
    // held keys: F smooths with any contact; Q makes the mouse an open palm
    const held = (e: KeyboardEvent, down: boolean) => {
      if (down && (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'f') this.smoothHeld = down;
      else if (k === 'q') this.palmHeld = down;
    };
    addEventListener('keydown', e => held(e, true));
    addEventListener('keyup', e => held(e, false));
    addEventListener('blur', () => { this.smoothHeld = this.palmHeld = false; });
  }

  /** Close the open touch session, committing its undo step. */
  private endTouch(): void {
    if (!this.touchOpen) return;
    this.touchOpen = false;
    this.history.commit(this.model());
    this.refreshExtent();
    if (this.strokes.length) this.refreshStrokeStatus();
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
    this.penPos = this.penTarget = null;
    this.drawMode = on;
    $<HTMLButtonElement>('drawBtn').setAttribute('aria-pressed', String(on));
    $('drawBar').hidden = !on;
  }

  /** Line or ribbon, and thickness (the draw bar, B, [ and ]). Remembered per browser. */
  setBrush(b: Partial<{ kind: StrokeKind; thicknessMm: number }>): void {
    this.brush = validBrush({ ...this.brush, ...b });
    try { localStorage.setItem(BRUSH_KEY, JSON.stringify(this.brush)); } catch { /* not remembered */ }
    this.syncBrush();
    if (this.stroke) this.stroke.previewMs = 0; // show the change on the stroke being drawn
  }

  private syncBrush(): void {
    for (const b of $('brushSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === this.brush.kind));
    const input = $<HTMLInputElement>('thickness');
    if (document.activeElement !== input) input.value = String(this.brush.thicknessMm);
    const min = this.printer.minWallMm, t = this.brush.thicknessMm;
    $('thicknessOut').textContent = `${t.toFixed(1)} mm`;
    $('thicknessOut').classList.toggle('bad', t < min - 1e-9);
    $('thicknessOut').title = t < min - 1e-9 ? `Thinner than this printer can print (${min} mm)` : '';
  }

  private bindDraw(): void {
    $('drawBtn').addEventListener('click', () => this.setDrawMode(!this.drawMode));
    $('brushSeg').addEventListener('click', e => {
      const k = (e.target as HTMLElement).closest('button')?.dataset.k;
      if (k === 'line' || k === 'ribbon') this.setBrush({ kind: k });
    });
    const input = $<HTMLInputElement>('thickness');
    input.min = String(THICK_MIN);
    input.max = String(THICK_MAX);
    input.addEventListener('input', () => this.setBrush({ thicknessMm: Number(input.value) }));
    $('snapBtn').addEventListener('click', () => this.snapLatest());
    this.syncBrush();
    addEventListener('keydown', e => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'd') this.setDrawMode(!this.drawMode);
      else if (e.key === 'Escape' && this.drawMode && !this.recorder.recording) this.setDrawMode(false);
      else if (k === 'n' && !e.shiftKey) this.snapLatest();
      else if (this.drawMode && k === 'b') this.setBrush({ kind: this.brush.kind === 'line' ? 'ribbon' : 'line' });
      else if (this.drawMode && (e.key === '[' || e.key === ']')) {
        const t = this.brush.thicknessMm, step = t < 2 || (t === 2 && e.key === '[') ? 0.2 : 0.5;
        this.setBrush({ thicknessMm: t + (e.key === ']' ? step : -step) });
      }
    });
  }

  private beginStroke(owner: Side | 'mouse'): void {
    this.stroke = { owner, raw: [], previewMs: 0, preview: null, valid: false };
  }

  /** One frame of the stroke in progress: record where the pen is in the clay's frame. While
   *  the form spins this runs every frame even if the pen holds still, so the stroke wraps. */
  private sampleStroke(p: Vec2): void {
    if (!this.stroke) return;
    const [x, y, z] = axisToClay(p.x, p.y, this.spin.angle);
    const r = this.stroke.raw, n = r.length;
    if (n >= 3 && Math.hypot(x - r[n - 3], y - r[n - 2], z - r[n - 1]) < 0.4) return;
    r.push(x, y, z);
  }

  /** The stroke in progress as a stroke, with the current brush, or null while too short. */
  private strokeNow(): AirStroke | null {
    if (!this.stroke) return null;
    const ribbon = this.brush.kind === 'ribbon';
    return buildStroke(this.stroke.raw, this.brush.kind, this.brush.thicknessMm,
      ribbon ? Math.max(this.brush.thicknessMm, this.tuning.ribbonWidthMm) : this.brush.thicknessMm, this.tuning.drawSmoothMm);
  }

  /** End the stroke in progress. Kept, it is one undo step, whether it prints or not; a stroke
   *  that won't print is shown red with the reason, and a loose one can be snapped. */
  private finishStroke(apply: boolean): void {
    if (!this.stroke) return;
    const s = apply ? this.strokeNow() : null;
    const raw = this.stroke.raw;
    this.stroke = null;
    this.stage.setLiveStroke(null, false);
    if (!s) { if (apply && raw.length > 9) this.flash('That stroke was too short to keep.'); return; }
    this.history.record(this.model(true));
    this.setStrokes([...this.strokes, s]);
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
    this.penTarget = hand?.point ?? null;
    if (!this.penTarget) this.penPos = null;
    if (this.stroke?.owner === 'mouse') return;
    const on = !!hand?.on && !!hand.point;
    const ev = this.pen.update(on, this.tracker.sampleMs);
    if (ev.started && side && hand?.point) { this.penPos = { ...hand.point }; this.beginStroke(side); }
    else if (ev.ended) this.finishStroke(true);
  }

  /** Every frame in draw mode: ease the pen, sample the stroke, refresh its preview. */
  private updateDraw(dt: number, now: number): void {
    if (this.penTarget) {
      const k = 1 - Math.exp(-dt / PEN_EASE_S);
      this.penPos = this.penPos
        ? { x: this.penPos.x + (this.penTarget.x - this.penPos.x) * k, y: this.penPos.y + (this.penTarget.y - this.penPos.y) * k }
        : { ...this.penTarget };
    }
    const st = this.stroke;
    if (st) {
      const p = st.owner === 'mouse' ? this.drag?.point : this.penPos;
      if (p) this.sampleStroke(p);
      if (now - st.previewMs >= PREVIEW_EVERY_MS) {
        st.previewMs = now;
        st.preview = this.strokeNow();
        st.valid = !!st.preview && previewStatus(this.clay, this.printing, st.preview, this.printer.minWallMm).valid;
        this.stage.setLiveStroke(st.preview, st.valid);
      }
    }
    // the pen: the mouse while it is in use, else the hand's pinch or fingertip; as wide as the stroke
    this.stage.setCursor(this.drag?.point ?? this.penPos ?? this.hover, st && !st.valid && st.preview ? 0xff5a4e : DRAW_COLOR, !!st, this.brush.thicknessMm);
  }

  /** Once per tracking frame: classify each hand and turn it into touch contacts on the axis
   *  plane. */
  private updateGestures(): void {
    const v = this.camera.video;
    if (this.camera.state !== 'live' || !v.videoWidth) {
      this.handControl.clear();
      this.contacts = [];
      this.pinchTurn.reset();
      this.turningSide = null;
      this.penPos = this.penTarget = null;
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
    for (const side of SIDES) {
      const reading = this.handControl.readings[side];
      const hand = this.tracker.hands.find(h => h.side === side);
      if (reading && hand) contacts.push(...handContacts(side, hand.landmarks, reading.gesture, reading.features, toAxis));
    }
    // the turning pinch: one hand (a setting) pinching in the air, with the wheel stopped,
    // turns the form like a turntable as it moves sideways. That hand shapes nothing meanwhile.
    const side: Side | null = this.tuning.turnHand >= 2 ? null : this.tuning.turnHand >= 1 ? 'right' : 'left';
    const reading = side ? this.handControl.readings[side] : undefined;
    const pinch = reading?.gesture === 'pinch' ? toAxis(reading.features.pinchPoint) : null;
    const dx = this.pinchTurn.update(pinch, this.spin.paused && !this.drawMode, p => {
      const [x, y, z] = axisToClay(p.x, p.y, this.spin.angle);
      return clayNear(this.clay, x, y, z, this.tuning.grabMm);
    });
    this.turningSide = this.pinchTurn.active ? side : null;
    if (this.turningSide) this.turn = dragTurn(this.turn, dx, this.extent.radius, this.tuning.turnGain);
    this.contacts = this.turningSide ? contacts.filter(c => !c.id.startsWith(`${this.turningSide}-`)) : contacts;
    if (this.drawMode) this.updatePen(toAxis);
  }

  /** The wheel runs at its motor speed unless stopped. Only the keyboard and Settings change it. */
  private updateSpin(dt: number): void {
    this.spin = stepSpin(this.spin, dt);
    // stopped: the arrow keys, a drag on the form and the turning pinch turn it
    const { turn, delta } = stepTurn(this.turn, dt, (this.tuning.turnRate * Math.PI) / 180);
    this.turn = turn;
    if (delta !== 0 && this.spin.paused) { this.spin = { ...this.spin, angle: this.spin.angle + delta }; this.turned = true; }
  }

  /** One frame of sculpting: everything that touches the clay shapes it, hands or mouse, with
   *  the wheel spinning (a ring) or stopped (one spot). The engine does the work off the main
   *  thread; while it is busy with a step, the time waits and goes into the next one. A touch
   *  session is one undo step. */
  private updateTouch(dt: number, now: number): void {
    let contacts: ClayContact[] =
      this.drawMode ? [] // draw mode sketches instead
      : this.drag ? [{ id: this.drag.id, kind: this.drag.kind, x: this.drag.point.x, y: this.drag.point.y }]
      : this.contacts;
    // F held: every contact smooths, whatever its pose or angle (a palm over its own size)
    if (this.smoothHeld) contacts = contacts.map(c => ({ ...c, kind: 'smooth' as const, radiusMm: c.kind === 'palm' ? this.tuning.palmMm : undefined }));
    this.pendingDt = Math.min(MAX_SCULPT_DT, this.pendingDt + dt);
    if (contacts.length === 0 && !this.engineActive) {
      // nothing touches and the engine has nothing to finish: no step
      this.pendingDt = 0;
      this.prevAngle = this.spin.angle;
      this.touchStates.clear();
      this.touchActing.clear();
    } else {
      const t = this.tuning;
      const sent = this.sculptor.frame({
        contacts, dt: this.pendingDt, nowMs: now, angle: this.spin.angle, prevAngle: this.prevAngle, ...this.display,
        params: {
          strength: t.strength, fingerMm: t.fingerMm, scoopMm: t.scoopMm, palmMm: t.palmMm, grabMm: t.grabMm, volume: t.volume,
          flatMm: t.flatMm, flatSmooth: t.flatSmooth, flatAngleDeg: t.flatAngleDeg, squashSpeed: t.squashSpeed, squashVolume: t.squashVolume,
        },
      });
      if (sent) { this.pendingDt = 0; this.prevAngle = this.spin.angle; }
    }
    if (this.touchOpen && !this.drag && !this.sculptor.busy && now - this.lastTouchMs > TOUCH_SESSION_MS) this.endTouch();
  }

  start(): void {
    let last = performance.now();
    let first = true;
    this.stage.renderer.setAnimationLoop(now => {
      // a frame rate cap: skip screen refreshes until a frame is due
      const cap = frameCap(this.maxFps, now - this.handsSeenMs < HANDS_CAP_HOLD_MS);
      this.fpsCapNow = cap;
      if (cap && !first && now - last < 1000 / cap - 4) return;
      this.perf.beginFrame(now);
      const dt = Math.min((now - last) / 1000, 0.05);
      const interval = now - last;
      if (!first) { this.watchFrameTime(governorInterval(interval, cap, GFX_LEVELS[this.governor.level].fps)); this.frameMs += (interval - this.frameMs) * 0.1; }
      last = now;
      const t0 = performance.now();
      this.update(dt, now);
      const t1 = performance.now();
      this.perf.endUpdate(t1 - t0);
      this.perf.beforeRender();
      this.stage.render(dt, first);
      this.perf.afterRender();
      if (!first) this.perf.endFrame(interval, performance.now() - t0, this.camera.state === 'live' ? this.tracker.hands.length : 0, this.actingNow);
      first = false;
    });
  }

  private update(dt: number, now: number): void {
    this.tracker.tick(now);
    const live = this.camera.state === 'live';
    if (live && this.tracker.hands.length) this.handsSeenMs = now;
    this.handsIndicator.update(this.camera.state, this.tracker, live && this.light.update(this.camera.video, now));

    this.updateGestures();
    this.updateSpin(dt);
    this.stage.setSpinAngle(this.spin.angle);
    this.spinOut.textContent = this.spin.paused && Math.abs(rpmOf(this.spin)) < 0.5 ? 'stopped' : `${Math.round(rpmOf(this.spin))} rpm`;

    this.updateTouch(dt, now);
    const frame = { states: this.touchStates, acting: this.touchActing };
    this.actingNow = frame.acting.size > 0;
    const kindOf = new Map((this.drag ? [{ id: this.drag.id, kind: this.drag.kind }] : this.contacts).map(c => [c.id, c.kind]));
    const actingKinds = new Set([...frame.acting].map(id => kindOf.get(id)));
    // the camera stays fixed while shaping, so the hand-to-clay mapping is stable
    this.stage.framingLocked = !!this.drag || this.touchOpen || frame.acting.size > 0 || !!this.stroke || !!this.turnDrag || !!this.turningSide;
    this.stage.setFingertips(this.drawMode ? [] : this.contacts.filter(c => c.kind !== 'palm').slice(0, MAX_TIP_DOTS).map(c => ({ x: c.x, y: c.y, active: frame.acting.has(c.id) })));
    if (this.drawMode) {
      this.updateDraw(dt, now);
    } else {
      this.stage.setCursor(this.drag?.point ?? this.hover, 0xffffff, !!this.drag); // mouse only
    }
    this.onboarding.update(live && this.tracker.state === 'ready', this.tracker.hands.length > 0, {
      pushing: actingKinds.has('push') || actingKinds.has('palm') || actingKinds.has('smooth'), scooping: actingKinds.has('scoop'), grabbing: actingKinds.has('grab'),
      turned: this.turned, paused: this.spin.paused,
    }, dt, now);
    this.turned = false;

    this.hint.textContent = now < this.notice.until ? this.notice.text
      : this.turningSide ? 'Turning the form. Open the pinch to let go.'
      : this.smoothHeld && !this.drawMode ? 'Smoothing: every touch smooths while F is held.'
      : this.drawMode ? `${!live ? 'Drag' : this.tuning.penPoint >= 0.5 ? 'Point' : 'Pinch'} and draw in the air. Strokes must touch the form. [ ] thickness, B line or ribbon, D when done.`
      : '';
    if (this.recorder.recording) $('recTime').textContent = formatElapsed(now - this.recorder.startedAt);
    this.backdrop.update(innerWidth, innerHeight);
    this.stage.hands.update(live ? this.tracker.hands : [], this.tracker.seq, this.camera.video, this.backdrop.texture, innerWidth, innerHeight);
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
    if (this.strokes.length && this.statusVersion !== this.clayVersion && now - this.lastStatusMs >= STATUS_EVERY_MS) this.refreshStrokeStatus();
    this.exportPanel.update();
    this.undoBtn.disabled = !this.history.canUndo;
    this.redoBtn.disabled = !this.history.canRedo;
  }
}

const AUTOSAVE_KEY = 'squlpture.autosave';
/** set by main.ts when the graphics card resets; cleared only from Settings */
export const SAFE_KEY = 'squlpture.safeGraphics';

const FINE_KEY = 'squlpture.fineDetail';
function readFineDetail(): boolean {
  const q = new URLSearchParams(location.search).get('cell');
  if (q === '1' || q === '2') return q === '1';
  return readJson(FINE_KEY) === true;
}

function readSafeGraphics(): boolean {
  try { return localStorage.getItem(SAFE_KEY) === '1' || sessionStorage.getItem(SAFE_KEY) === '1'; } catch { return false; }
}

/** Safe graphics: held at 1x and 30 fps. Otherwise 1x at 60 fps to start, up to 1.25x. */
function newGovernor(safe: boolean): GraphicsGovernor {
  // ?gfx=0|1|2: the highest level allowed, for measuring (perf report); it can still step down
  const pin = Number(new URLSearchParams(location.search).get('gfx') ?? NaN);
  if (Number.isInteger(pin) && pin >= 0 && pin < GFX_LEVELS.length) return new GraphicsGovernor(safe ? 0 : pin, safe ? 0 : pin);
  return safe ? new GraphicsGovernor(0, 0) : new GraphicsGovernor(1);
}

function readAutosave(): Project | null {
  try {
    const text = localStorage.getItem(AUTOSAVE_KEY);
    const r = text ? parseProject(text) : null;
    return r?.ok ? r.project : null;
  } catch {
    return null;
  }
}

/** A saved brush, or the default (a 4 mm line). */
function validBrush(v: unknown): { kind: StrokeKind; thicknessMm: number } {
  const o = (v ?? {}) as { kind?: unknown; thicknessMm?: unknown };
  const t = typeof o.thicknessMm === 'number' && Number.isFinite(o.thicknessMm) ? o.thicknessMm : 4;
  return { kind: o.kind === 'ribbon' ? 'ribbon' : 'line', thicknessMm: Math.round(Math.min(THICK_MAX, Math.max(THICK_MIN, t)) * 10) / 10 };
}

function readJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

/** The focus was last moved with the keyboard (Tab), not left behind by a click. The
 *  browser's own :focus-visible can't tell at the time of a key press: any key turns it on. */
let keyboardFocus = false;
addEventListener('keydown', e => { if (e.key === 'Tab') keyboardFocus = true; }, true);
addEventListener('pointerdown', () => { keyboardFocus = false; }, true);

/** True when Space should go to what has the focus instead of the wheel: a text field or a
 *  select, or a button or checkbox the user reached with the keyboard. After a click the focus
 *  stays on a slider or a button, and Space must still be the wheel. */
function spaceBelongsTo(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox' && target.type !== 'button') return true;
  const control = target instanceof HTMLButtonElement || (target instanceof HTMLInputElement && target.type !== 'range');
  return control && keyboardFocus;
}

/** True when a key press belongs to a text field or other control that uses arrows itself. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) return target.type !== 'button' && target.type !== 'checkbox';
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}
