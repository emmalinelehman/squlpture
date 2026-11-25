// MediaPipe HandLandmarker in the page (GPU delegate, CPU fallback), at most ~30 Hz.
// Video frames are processed here and never leave the browser.
//
// Runs on the main thread, scheduled per camera frame with requestVideoFrameCallback so it
// interleaves with rendering instead of adding to a render frame. Measured 2026-11-24 on an
// Intel Iris Plus Mac: ~36 ms per detection here, vs ~250-290 ms in a module Web Worker
// (GPU or CPU delegate), so a worker is not worth it on this class of machine.

import type { HandLandmarker } from '@mediapipe/tasks-vision';
import { assignSides, isPlausibleHand } from './hands';
import type { HandednessLabel, Side } from './handedness';
import { LANDMARK_FILTER, LandmarkSmoother, type Landmark, type OneEuroParams } from './oneEuro';

export type TrackedHand = {
  side: Side;
  score: number;
  /** smoothed, in raw video coordinates (0..1, y down, unmirrored) */
  landmarks: Landmark[];
};

export type TrackerState = 'idle' | 'loading' | 'ready' | 'error';

/** Landmark indices (MediaPipe hand model). */
export const LM = { WRIST: 0, THUMB_TIP: 4, INDEX_MCP: 5, INDEX_TIP: 8, MIDDLE_MCP: 9, MIDDLE_TIP: 12, RING_TIP: 16, PINKY_TIP: 20 } as const;

const MIN_INTERVAL_MS = 1000 / 30;
/** a hand unseen this long starts fresh, so it doesn't glide in from where it left */
const FORGET_MS = 300;
/** don't detect until the camera has played this long: earlier frames can reach the model blank */
const WARMUP_S = 0.25;
/** consecutive frames of impossible output before the tracking graph is reset */
const RESET_AFTER = 3;

/** Diagnostics overrides from the page URL: ?delegate=cpu|gpu&detectWidth=480 */
function urlOptions(): { delegate: 'GPU' | 'CPU' | null; detectWidth: number | null } {
  const q = new URLSearchParams(location.search);
  const d = q.get('delegate')?.toUpperCase();
  const w = Number(q.get('detectWidth'));
  return { delegate: d === 'GPU' || d === 'CPU' ? d : null, detectWidth: w >= 64 && w <= 1920 ? w : null };
}

type VideoWithRvfc = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (h: number) => void };

export class HandTracker {
  state: TrackerState = 'idle';
  error = '';
  hands: TrackedHand[] = [];
  delegate: 'GPU' | 'CPU' | null = null;
  /** last detection duration, ms */
  lastDetectMs = 0;
  /** detections per second, smoothed */
  rateHz = 0;
  /** counts tracking frames: changes whenever `hands` is refreshed */
  seq = 0;
  /** time of the latest tracking frame, ms (performance.now clock) */
  sampleMs = 0;
  /** called after each detection (the perf report): model ms, camera frame copy ms, hands found */
  onSample: ((detectMs: number, copyMs: number, hands: number) => void) | null = null;

  private lm: HandLandmarker | null = null;
  private loading: Promise<void> | null = null;
  private video: VideoWithRvfc | null = null;
  private rvfc = 0;
  private lastRun = -Infinity;
  private lastVideoTime = -1;
  private readonly smoothers: Record<Side, LandmarkSmoother> = { left: new LandmarkSmoother(), right: new LandmarkSmoother() };
  private readonly lastSeen: Record<Side, number> = { left: -Infinity, right: -Infinity };
  private readonly opts = urlOptions();
  /** width of the frame handed to the model; null = the full video. ?detectWidth wins over setDetectWidth. */
  private detectWidth: number | null = this.opts.detectWidth ?? 640;
  /** presence and tracking confidence (live-tunable) */
  private confidence = 0.3;
  private small: HTMLCanvasElement | null = null;
  private startedAt: number | null = null;
  private badFrames = 0;

  /** Landmark smoothing (live-tunable). */
  setFilter(p: OneEuroParams = LANDMARK_FILTER): void {
    for (const side of ['left', 'right'] as const) this.smoothers[side].setParams(p);
  }

  /** Width of the frame given to the model, px; 0 = the full video. A URL ?detectWidth wins. */
  setDetectWidth(w: number): void {
    if (this.opts.detectWidth) return;
    this.detectWidth = w > 0 ? w : null;
  }

  get detectSize(): string {
    const v = this.video;
    if (!v?.videoWidth) return '';
    return !this.detectWidth || v.videoWidth <= this.detectWidth ? `${v.videoWidth} px` : `${this.detectWidth} px`;
  }

  /** Presence and tracking confidence. Lower keeps hands through fast moves. */
  setConfidence(c: number): void {
    if (Math.abs(c - this.confidence) < 1e-6) return;
    this.confidence = c;
    void this.lm?.setOptions({ minHandPresenceConfidence: c, minTrackingConfidence: c });
  }

  /** Run the model on the CPU even where the GPU works (safe graphics): it then takes nothing
   *  from rendering on the GPU. Reloads the model if it is already loaded the other way. */
  setPreferCpu(on: boolean): void {
    if (on === this.preferCpu) return;
    this.preferCpu = on;
    if (!this.lm && !this.loading) return;
    const video = this.video;
    this.stop();
    const old = this.lm;
    this.lm = null;
    this.loading = null;
    this.state = 'idle';
    void Promise.resolve(old?.close()).catch(() => {});
    if (video) this.start(video);
  }
  private preferCpu = false;

  load(): Promise<void> {
    this.loading ??= this.doLoad();
    return this.loading;
  }

  /** Track this video until stop(). */
  start(video: HTMLVideoElement): void {
    this.stop();
    this.video = video;
    this.startedAt = null;
    void this.load().then(() => this.schedule());
  }

  stop(): void {
    if (this.video && this.rvfc) this.video.cancelVideoFrameCallback?.(this.rvfc);
    this.rvfc = 0;
    this.video = null;
    this.hands = [];
    this.seq++;
  }

  /** Fallback for browsers without requestVideoFrameCallback: call once per rendered frame. */
  tick(nowMs: number): void {
    if (this.video && !this.video.requestVideoFrameCallback) this.detect(nowMs);
  }

  private schedule(): void {
    const v = this.video;
    if (!v?.requestVideoFrameCallback) return;
    this.rvfc = v.requestVideoFrameCallback(() => {
      if (this.video !== v) return;
      try {
        this.detect(performance.now());
      } finally {
        this.schedule(); // keep tracking even if one frame fails
      }
    });
  }

  private async doLoad(): Promise<void> {
    this.state = 'loading';
    try {
      const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
      const base = import.meta.env.BASE_URL + 'mediapipe/';
      const fileset = await FilesetResolver.forVisionTasks(base + 'wasm');
      const make = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: base + 'hand_landmarker.task', delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: this.confidence,
        minTrackingConfidence: this.confidence,
      });
      if (this.opts.delegate === 'CPU' || (this.preferCpu && this.opts.delegate !== 'GPU')) {
        this.lm = await make('CPU');
        this.delegate = 'CPU';
      } else {
        try {
          this.lm = await make('GPU');
          this.delegate = 'GPU';
        } catch {
          this.lm = await make('CPU');
          this.delegate = 'CPU';
        }
      }
      this.state = 'ready';
    } catch (e) {
      this.state = 'error';
      this.error = e instanceof Error ? e.message : String(e);
      this.loading = null;
    }
  }

  /** The video itself, or a downscaled copy (landmarks are normalized, so they don't change). */
  private frameFor(v: HTMLVideoElement): HTMLVideoElement | HTMLCanvasElement {
    if (!this.detectWidth || v.videoWidth <= this.detectWidth) return v;
    const w = this.detectWidth, h = Math.round((w * v.videoHeight) / v.videoWidth);
    this.small ??= document.createElement('canvas');
    if (this.small.width !== w || this.small.height !== h) { this.small.width = w; this.small.height = h; }
    this.small.getContext('2d')!.drawImage(v, 0, 0, w, h);
    return this.small;
  }

  private detect(nowMs: number): void {
    const v = this.video;
    if (!this.lm || !v || v.readyState < v.HAVE_CURRENT_DATA) return;
    this.startedAt ??= v.currentTime;
    if (v.currentTime - this.startedAt < WARMUP_S) return;
    if (nowMs - this.lastRun < MIN_INTERVAL_MS || v.currentTime === this.lastVideoTime) return;
    if (this.lastRun > 0) this.rateHz += (1000 / Math.max(1, nowMs - this.lastRun) - this.rateHz) * 0.1;
    this.lastRun = nowMs;
    this.lastVideoTime = v.currentTime;
    const t0 = performance.now();
    const frame = this.frameFor(v);
    const t1 = performance.now();
    const res = this.lm.detectForVideo(frame, Math.round(nowMs));
    const t2 = performance.now();
    this.lastDetectMs = t2 - t0;

    // drop impossible output; if it persists, VIDEO-mode tracking has locked onto it, so reset
    const keep = res.landmarks.map(isPlausibleHand);
    if (keep.some(k => !k)) {
      if (++this.badFrames >= RESET_AFTER) {
        this.badFrames = 0;
        void this.lm.setOptions({ numHands: 2 }); // rebuilds the graph, which clears tracked hands
      }
    } else {
      this.badFrames = 0;
    }
    const idx = keep.flatMap((k, i) => (k ? [i] : []));
    const dets = idx.map(i => ({
      label: (res.handedness[i]?.[0]?.categoryName === 'Left' ? 'Left' : 'Right') as HandednessLabel,
      score: res.handedness[i]?.[0]?.score ?? 0,
      wristX: res.landmarks[i][0].x,
    }));
    const t = nowMs / 1000;
    this.seq++;
    this.sampleMs = nowMs;
    this.hands = assignSides(dets).map((side, i) => {
      if (nowMs - this.lastSeen[side] > FORGET_MS) this.smoothers[side].reset();
      this.lastSeen[side] = nowMs;
      const pts = res.landmarks[idx[i]].map(p => ({ x: p.x, y: p.y, z: p.z }));
      return { side, score: dets[i].score, landmarks: this.smoothers[side].smooth(pts, t) };
    });
    this.onSample?.(t2 - t1, t1 - t0, this.hands.length);
  }
}
