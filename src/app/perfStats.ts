// The perf report (prompts/05 Step 0): what a 10 s recording collected, and the text the
// "Copy report" button copies. Pure: the recorder (perfRecorder.ts) feeds it timings.

export type Summary = { n: number; avg: number; p95: number; max: number };

/** Average, 95th percentile (nearest rank) and maximum. All zero for no samples. */
export function summarize(xs: readonly number[]): Summary {
  const n = xs.length;
  if (!n) return { n: 0, avg: 0, p95: 0, max: 0 };
  const s = [...xs].sort((a, b) => a - b);
  let sum = 0;
  for (const x of s) sum += x;
  return { n, avg: sum / n, p95: s[Math.ceil(0.95 * n) - 1], max: s[n - 1] };
}

/** Per-frame phases, in report order. Each is summed over a frame, then recorded once for
 *  every frame in which it ran. */
export const FRAME_PHASES = [
  ['sculpt', 'sculpt (worker)'],
  ['remesh', 'remesh, clay display (worker)'],
  ['apply', 'sculpt results into the scene'],
  ['update', 'update (main thread)'],
  ['uploadVideo', 'GPU upload: camera texture'],
  ['uploadBuffers', 'GPU upload: buffers'],
  ['upload', 'GPU upload: other textures'],
  ['render', 'render submit (minus uploads)'],
  ['autosave', 'autosave'],
] as const;
export type FramePhase = (typeof FRAME_PHASES)[number][0];

/** One hand detection: when it ran, how long the model took, how long copying the camera
 *  frame for it took, how many hands it found, and ms from camera frame to landmarks. */
export type DetectSample = { t: number; ms: number; copyMs: number; hands: number; latencyMs?: number };

export type FrameSample = {
  /** time since the previous rendered frame, ms */
  interval: number;
  /** update + render, ms */
  work: number;
  hands: number;
  /** some contact shaped the clay this frame */
  acting: boolean;
  calls: number;
  triangles: number;
};

export class PerfLog {
  readonly phases = new Map<FramePhase, number[]>();
  readonly frames: FrameSample[] = [];
  readonly detects: DetectSample[] = [];
  readonly longTasks: number[] = [];
  readonly gpuMs: number[] = [];
  bufferBytes = 0;
  /** ms the tab was hidden during the recording */
  hiddenMs = 0;
  endMs: number;
  private readonly frameSums = new Map<FramePhase, number>();

  constructor(readonly startMs: number) {
    this.endMs = startMs;
  }

  get seconds(): number {
    return Math.max(1e-3, (this.endMs - this.startMs) / 1000);
  }

  /** Add time to a phase of the current frame. */
  add(phase: FramePhase, ms: number): void {
    this.frameSums.set(phase, (this.frameSums.get(phase) ?? 0) + ms);
  }

  /** Time added to a phase so far this frame. */
  frameSum(phase: FramePhase): number {
    return this.frameSums.get(phase) ?? 0;
  }

  /** Close the current frame. */
  endFrame(f: FrameSample): void {
    this.frames.push(f);
    for (const [phase, ms] of this.frameSums) {
      let xs = this.phases.get(phase);
      if (!xs) this.phases.set(phase, (xs = []));
      xs.push(ms);
    }
    this.frameSums.clear();
  }
}

export type TrackingRate = { hands: number; hz: number; seconds: number; detect: Summary };

/** Tracking rate by how many hands the tracker had: each gap between detections counts
 *  toward the hands found by the earlier one (that decides whether the model runs palm
 *  detection next). Gaps over 1 s (a paused camera) are left out. */
export function trackingRates(detects: readonly DetectSample[]): TrackingRate[] {
  const out: TrackingRate[] = [];
  for (const hands of [0, 1, 2]) {
    let seconds = 0, runs = 0;
    for (let i = 0; i + 1 < detects.length; i++) {
      const gap = detects[i + 1].t - detects[i].t;
      if (detects[i].hands !== hands || gap > 1000) continue;
      seconds += gap / 1000;
      runs++;
    }
    const mine = detects.filter(d => d.hands === hands);
    if (!mine.length) continue;
    out.push({ hands, hz: seconds > 0 ? runs / seconds : 0, seconds, detect: summarize(mine.map(d => d.ms)) });
  }
  return out;
}

export type PerfEnv = {
  date: string;
  pixelRatio: number;
  devicePixelRatio: number;
  canvas: string;
  fpsCap: number;
  governor: string;
  safeGraphics: boolean;
  fullGraphics: boolean;
  material: string;
  camera: string;
  video: string;
  delegate: string;
  detectSize: string;
  gpu: string;
  /** why there is no GPU frame time, or '' when there is */
  gpuTimer: string;
  /** the browser reports long tasks */
  longTasks: boolean;
  geometries: number;
  textures: number;
  browser: string;
};

const f1 = (x: number) => x.toFixed(1);
const pad = (s: string, n: number) => s.padEnd(n);
const num = (s: string, n: number) => s.padStart(n);
const pct = (x: number, n: number) => (n ? `${Math.round((100 * x) / n)}%` : '0%');
const kilo = (x: number) => (x >= 1000 ? `${f1(x / 1000)}k` : `${Math.round(x)}`);

function row(name: string, runsPerS: number, s: Summary): string {
  return pad(name, 32) + num(f1(runsPerS), 7) + num(f1(s.avg), 9) + num(f1(s.p95), 9) + num(f1(s.max), 9);
}

/** The report as plain text, to paste back. */
export function formatReport(log: PerfLog, env: PerfEnv): string {
  const secs = log.seconds;
  const fr = log.frames;
  const withHands = fr.filter(f => f.hands > 0).length;
  const twoHands = fr.filter(f => f.hands > 1).length;
  const acting = fr.filter(f => f.acting).length;
  const lines: string[] = [];
  lines.push(`squlpture perf report · ${env.date} · ${f1(secs)} s`);
  lines.push(`scenario: hands in view ${pct(withHands, fr.length)} of frames (both hands ${pct(twoHands, fr.length)}), sculpting ${pct(acting, fr.length)}`);
  if (log.hiddenMs > 0) lines.push(`warning: the tab was hidden for ${f1(log.hiddenMs / 1000)} s of the recording`);
  lines.push('');
  lines.push(pad('phase', 32) + num('runs/s', 7) + num('avg ms', 9) + num('p95 ms', 9) + num('max ms', 9));
  lines.push(row('tracking: detect', log.detects.length / secs, summarize(log.detects.map(d => d.ms))));
  lines.push(row('tracking: camera frame copy', log.detects.length / secs, summarize(log.detects.map(d => d.copyMs))));
  const lat = log.detects.flatMap(d => (d.latencyMs === undefined ? [] : [d.latencyMs]));
  if (lat.length) lines.push(row('tracking: frame to landmarks', lat.length / secs, summarize(lat)));
  for (const [key, name] of FRAME_PHASES) {
    const xs = log.phases.get(key);
    if (xs?.length) lines.push(row(name, xs.length / secs, summarize(xs)));
  }
  lines.push(row('whole frame: work', fr.length / secs, summarize(fr.map(f => f.work))));
  lines.push(row('whole frame: interval', fr.length / secs, summarize(fr.map(f => f.interval))));
  lines.push('');

  const rates = trackingRates(log.detects);
  lines.push('tracking rate: ' + (rates.length
    ? rates.map(r => `${r.hands === 0 ? 'no hands' : r.hands === 1 ? '1 hand' : '2 hands'} ${f1(r.hz)} Hz (detect avg ${f1(r.detect.avg)} ms, p95 ${f1(r.detect.p95)}, ${f1(r.seconds)} s)`).join(' · ')
    : 'no detections'));
  const calls = summarize(fr.map(f => f.calls)), tris = summarize(fr.map(f => f.triangles));
  lines.push(`draw calls: avg ${Math.round(calls.avg)}, max ${calls.max} · triangles: avg ${kilo(tris.avg)}, max ${kilo(tris.max)} · live geometries ${env.geometries}, textures ${env.textures}`);
  const lt = summarize(log.longTasks);
  const over = (ms: number) => log.longTasks.filter(d => d > ms).length;
  lines.push(!env.longTasks ? 'long tasks: not reported by this browser' : lt.n
    ? `long tasks: ${lt.n} (${f1(lt.n / secs)}/s), avg ${f1(lt.avg)} ms, p95 ${f1(lt.p95)}, max ${f1(lt.max)}; over 50 ms: ${over(50)}, over 100 ms: ${over(100)}; ${f1(lt.avg * lt.n / secs / 10)}% of the time`
    : 'long tasks: none');
  const gpu = summarize(log.gpuMs);
  lines.push(env.gpuTimer ? `GPU frame time: ${env.gpuTimer}`
    : `GPU frame time (scene only, not the tracker's GPU work): avg ${f1(gpu.avg)} ms, p95 ${f1(gpu.p95)}, max ${f1(gpu.max)} (${gpu.n} frames)`);
  lines.push(`buffer uploads: ${f1(log.bufferBytes / secs / 1e6)} MB/s`);
  lines.push('');
  lines.push(`render: pixel ratio ${env.pixelRatio} (screen ${env.devicePixelRatio}), canvas ${env.canvas}, fps cap ${env.fpsCap || 'none'}, governor ${env.governor}, safe graphics ${env.safeGraphics ? 'on' : 'off'}, full graphics ${env.fullGraphics ? 'on' : 'off'}, material ${env.material}`);
  lines.push(`tracking: camera ${env.camera}, video ${env.video}, delegate ${env.delegate}, detect input ${env.detectSize}`);
  lines.push(`GPU: ${env.gpu}`);
  lines.push(`browser: ${env.browser}`);
  return lines.join('\n');
}
