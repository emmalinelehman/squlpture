// The perf report (prompts/05 Step 0). Press P (or open with ?perf) to record 10 seconds, then
// read the table or copy it. While idle nothing here runs: the GL wrappers, the long-task
// observer and the GPU timer exist only during a recording.

import type * as THREE from 'three';
import type { HandTracker } from '../tracking/handTracker';
import { formatReport, PerfLog, type FramePhase, type PerfEnv } from './perfStats';

const RECORD_MS = 10_000;
/** ?perf starts a recording this long after the tracker is ready */
const AUTO_AFTER_READY_MS = 3000;
/** ...or this long after the page opened, if the tracker never gets ready */
const AUTO_GIVE_UP_MS = 20_000;

/** What the app knows about its own settings, read when the report is written. */
export type AppPerfInfo = Pick<PerfEnv, 'fpsCap' | 'governor' | 'safeGraphics' | 'fullGraphics' | 'material' | 'camera' | 'video'>;

type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };
type Gl = WebGL2RenderingContext & Record<string, unknown>;

const WRAPPED = ['texImage2D', 'texSubImage2D', 'bufferData', 'bufferSubData'] as const;

function isVideoSource(a: unknown): boolean {
  return a instanceof HTMLVideoElement || (typeof VideoFrame !== 'undefined' && a instanceof VideoFrame);
}

export class PerfRecorder {
  private log: PerfLog | null = null;
  private report = '';
  private readonly gl: Gl;
  private timer: TimerExt | null = null;
  private timerTried = false;
  /** timer queries ended but not read yet */
  private pending: WebGLQuery[] = [];
  private activeQuery: WebGLQuery | null = null;
  private observer: PerformanceObserver | null = null;
  private hiddenAt: number | null = null;
  /** upload time inside the current renderer.render call */
  private uploadInRender = 0;
  private renderStart = 0;
  private autoStart = false;
  private readySince: number | null = null;

  private readonly badge = document.createElement('div');
  private readonly panel = document.createElement('aside');
  private readonly pre = document.createElement('pre');
  private readonly copyBtn = document.createElement('button');

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly tracker: HandTracker,
    private readonly appInfo: () => AppPerfInfo,
  ) {
    this.gl = renderer.getContext() as Gl;
    const q = new URLSearchParams(location.search);
    this.autoStart = q.has('perf') && q.get('perf') !== 'off';
    this.buildUi();
    addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox') return;
      if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.key.toLowerCase() === 'p') {
        if (this.log) this.cancel();
        else this.start();
      } else if (e.key === 'Escape' && !this.panel.hidden) {
        this.panel.hidden = true;
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!this.log) return;
      if (document.hidden) this.hiddenAt = performance.now();
      else if (this.hiddenAt !== null) { this.log.hiddenMs += performance.now() - this.hiddenAt; this.hiddenAt = null; }
    });
  }

  get recording(): boolean {
    return this.log !== null;
  }

  private buildUi(): void {
    this.badge.className = 'perf-badge';
    this.badge.hidden = true;
    this.badge.setAttribute('role', 'status');
    this.panel.className = 'panel perf';
    this.panel.hidden = true;
    this.panel.setAttribute('aria-label', 'Perf report');
    const header = document.createElement('header');
    const h = Object.assign(document.createElement('h2'), { textContent: 'Perf report' });
    const close = Object.assign(document.createElement('button'), { type: 'button', className: 'close', textContent: '×', title: 'Close (Esc)' });
    close.setAttribute('aria-label', 'Close perf report');
    close.onclick = () => { this.panel.hidden = true; };
    header.append(h, close);
    const row = document.createElement('div');
    row.className = 'perf-actions';
    Object.assign(this.copyBtn, { type: 'button', className: 'btn', textContent: 'Copy report' });
    this.copyBtn.onclick = () => void this.copy();
    const again = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'Record again (P)' });
    again.onclick = () => this.start();
    row.append(this.copyBtn, again);
    this.pre.className = 'perf-report';
    this.pre.tabIndex = 0;
    this.panel.append(header, this.pre, row);
    document.body.append(this.badge, this.panel);
  }

  start(): void {
    this.cancel();
    this.autoStart = false;
    this.panel.hidden = true;
    const now = performance.now();
    this.log = new PerfLog(now);
    this.hiddenAt = document.hidden ? now : null;
    this.wrapGl();
    this.tracker.onSample = (ms, copyMs, hands, latencyMs) => this.log?.detects.push({ t: performance.now(), ms, copyMs, hands, latencyMs });
    if (PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
      this.observer = new PerformanceObserver(list => {
        for (const e of list.getEntries()) this.log?.longTasks.push(e.duration);
      });
      this.observer.observe({ type: 'longtask' });
    }
    this.badge.hidden = false;
    this.showBadge(now);
  }

  /** Stop a recording without a report. */
  cancel(): void {
    if (!this.log) return;
    this.teardown();
    this.log = null;
    this.badge.hidden = true;
  }

  private teardown(): void {
    for (const name of WRAPPED) delete this.gl[name]; // back to the prototype's method
    this.tracker.onSample = null;
    this.observer?.disconnect();
    this.observer = null;
    if (this.activeQuery) { this.gl.endQuery(this.timer!.TIME_ELAPSED_EXT); this.pending.push(this.activeQuery); this.activeQuery = null; }
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending = [];
  }

  private showBadge(now: number): void {
    const left = Math.max(0, Math.ceil((RECORD_MS - (now - this.log!.startMs)) / 1000));
    const text = `Recording perf · ${left} s · P to cancel`;
    if (this.badge.textContent !== text) this.badge.textContent = text;
  }

  /** Time spent in texture and buffer uploads, by kind. Installed only while recording. */
  private wrapGl(): void {
    const gl = this.gl;
    for (const name of WRAPPED) {
      const orig = (WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
      const isBuffer = name.startsWith('buffer');
      gl[name] = (...args: unknown[]) => {
        const t0 = performance.now();
        try {
          return orig.apply(gl, args);
        } finally {
          const ms = performance.now() - t0;
          this.uploadInRender += ms;
          const log = this.log;
          if (log) {
            let phase: FramePhase = 'upload';
            if (isBuffer) {
              phase = 'uploadBuffers';
              for (const a of args) if (ArrayBuffer.isView(a)) { log.bufferBytes += a.byteLength; break; }
            } else if (args.some(isVideoSource)) {
              phase = 'uploadVideo';
            }
            log.add(phase, ms);
          }
        }
      };
    }
  }

  /** Call at the start of each rendered frame. */
  beginFrame(now: number): void {
    if (this.autoStart) {
      if (this.tracker.state === 'ready') this.readySince ??= now;
      if ((this.readySince !== null && now - this.readySince >= AUTO_AFTER_READY_MS) || now >= AUTO_GIVE_UP_MS) this.start();
    }
    if (!this.log) return;
    if (now - this.log.startMs >= RECORD_MS) this.finish(now);
    else this.showBadge(now);
  }

  /** Add time to a phase of this frame (no-op unless recording). */
  add(phase: FramePhase, ms: number): void {
    this.log?.add(phase, ms);
  }

  /** The whole of update() took `totalMs`: what sculpting and remeshing didn't take is "everything else". */
  endUpdate(totalMs: number): void {
    const log = this.log;
    if (log) log.add('update', Math.max(0, totalMs - log.frameSum('sculpt') - log.frameSum('remesh')));
  }

  beforeRender(): void {
    if (!this.log) return;
    this.uploadInRender = 0;
    this.readTimers();
    const ext = this.timerExt();
    if (ext && this.pending.length < 8) {
      this.activeQuery = this.gl.createQuery();
      if (this.activeQuery) this.gl.beginQuery(ext.TIME_ELAPSED_EXT, this.activeQuery);
    }
    this.renderStart = performance.now();
  }

  afterRender(): void {
    if (!this.log) return;
    this.log.add('render', Math.max(0, performance.now() - this.renderStart - this.uploadInRender));
    if (this.activeQuery) {
      this.gl.endQuery(this.timer!.TIME_ELAPSED_EXT);
      this.pending.push(this.activeQuery);
      this.activeQuery = null;
    }
  }

  /** Close a frame: `intervalMs` since the previous one, `workMs` for update and render. */
  endFrame(intervalMs: number, workMs: number, hands: number, acting: boolean): void {
    if (!this.log) return;
    const r = this.renderer.info.render;
    this.log.endFrame({ interval: intervalMs, work: workMs, hands, acting, calls: r.calls, triangles: r.triangles });
  }

  private timerExt(): TimerExt | null {
    if (!this.timerTried) {
      this.timerTried = true;
      this.timer = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    }
    return this.timer;
  }

  private readTimers(): void {
    const gl = this.gl, ext = this.timer;
    if (!ext || !this.pending.length) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!disjoint) this.log?.gpuMs.push(ns / 1e6);
      gl.deleteQuery(q);
      this.pending.shift();
    }
  }

  private finish(now: number): void {
    const log = this.log!;
    this.readTimers();
    log.endMs = now;
    if (this.hiddenAt !== null) log.hiddenMs += now - this.hiddenAt;
    this.teardown();
    this.log = null;
    this.badge.hidden = true;
    this.report = formatReport(log, this.env(log));
    this.pre.textContent = this.report;
    this.copyBtn.textContent = 'Copy report';
    this.panel.hidden = false;
  }

  private env(log: PerfLog): PerfEnv {
    const gl = this.gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const c = this.renderer.domElement;
    return {
      ...this.appInfo(),
      date: new Date().toISOString().slice(0, 16).replace('T', ' '),
      pixelRatio: Math.round(this.renderer.getPixelRatio() * 100) / 100,
      devicePixelRatio: Math.round(devicePixelRatio * 100) / 100,
      canvas: `${c.width}x${c.height}`,
      delegate: this.tracker.delegate ? `${this.tracker.delegate} in ${this.tracker.mode === 'worker' ? 'a worker' : 'the main thread'}` : 'not loaded',
      detectSize: this.tracker.detectSize || '–',
      gpu,
      gpuTimer: !this.timer ? 'not exposed by this browser (EXT_disjoint_timer_query_webgl2)' : log.gpuMs.length ? '' : 'no readings (the GPU reported a disjoint timer)',
      longTasks: typeof PerformanceObserver !== 'undefined' && !!PerformanceObserver.supportedEntryTypes?.includes('longtask'),
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      browser: navigator.userAgent,
    };
  }

  private async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.report);
      this.copyBtn.textContent = 'Copied';
    } catch {
      // no clipboard access: select the text so Cmd+C copies it
      const range = document.createRange();
      range.selectNodeContents(this.pre);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      this.copyBtn.textContent = 'Selected: press ⌘C';
    }
  }
}
