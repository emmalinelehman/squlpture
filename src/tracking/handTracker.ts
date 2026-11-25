// MediaPipe HandLandmarker, at most ~30 Hz. Video frames are processed in this page and never
// leave the browser.
//
// By default the model runs in a Web Worker (handWorker.ts, prompts/05 Step 1): each camera
// frame is shrunk on the GPU with createImageBitmap and handed over, so a detection (about
// 40 ms with two hands on an Intel Iris Plus Mac, perf report 2026-11-25) no longer blocks
// rendering. One frame is in flight at a time. If the worker can't start, or with
// ?tracker=main, the model runs on the main thread as before, scheduled per camera frame with
// requestVideoFrameCallback.
//
// An earlier worker try (2026-11-24) measured 250-290 ms per detection, but in a headless
// Chrome on the GPU with a fake camera and full 1280x720 frames (52 ms just to make each
// bitmap); not in a real browser, so it said nothing about a worker as such.

import type { HandLandmarker } from '@mediapipe/tasks-vision';
import { assignSides, isPlausibleHand } from './hands';
import type { HandednessLabel, Side } from './handedness';
import type { HandWorkerRequest, HandWorkerResponse, RawHand } from './handWorker';
import { landmarkerOptions, type Delegate } from './landmarkerOptions';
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
/** with no hand in view: palm detection alone, a few times a second (prompts/05 Step 1). It
 *  still costs about 21 ms of GPU or CPU time each on an Intel Iris Plus Mac. */
export const IDLE_HZ = 8;
/** after the last hand is lost, stay at the full rate this long, so a hand that drops out for
 *  a moment (a fast move, a hand turning) is found again at once */
export const IDLE_AFTER_MS = 1000;

/** Time between detections: the full rate while hands are tracked or were just lost, IDLE_HZ
 *  once none has been seen for IDLE_AFTER_MS. Pure. */
export function trackingIntervalMs(nowMs: number, lastHandMs: number): number {
  return nowMs - lastHandMs < IDLE_AFTER_MS ? MIN_INTERVAL_MS : 1000 / IDLE_HZ;
}
/** a hand unseen this long starts fresh, so it doesn't glide in from where it left */
const FORGET_MS = 300;
/** don't detect until the camera has played this long: earlier frames can reach the model blank */
const WARMUP_S = 0.25;
/** consecutive frames of impossible output before the tracking graph is reset */
const RESET_AFTER = 3;
/** a frame in the worker this long is lost (the worker hung or was busy loading): send another */
const IN_FLIGHT_GIVE_UP_MS = 2000;

/** Diagnostics overrides from the page URL: ?delegate=cpu|gpu&detectWidth=480&tracker=main|worker */
function urlOptions(): { delegate: Delegate | null; detectWidth: number | null; tracker: 'main' | 'worker' | null } {
  const q = new URLSearchParams(location.search);
  const d = q.get('delegate')?.toUpperCase();
  const w = Number(q.get('detectWidth'));
  const t = q.get('tracker');
  return {
    delegate: d === 'GPU' || d === 'CPU' ? d : null,
    detectWidth: w >= 64 && w <= 1920 ? w : null,
    tracker: t === 'main' || t === 'worker' ? t : null,
  };
}

function workerSupported(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function';
}

type VideoWithRvfc = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (h: number) => void };

export class HandTracker {
  state: TrackerState = 'idle';
  error = '';
  hands: TrackedHand[] = [];
  delegate: Delegate | null = null;
  /** where the model runs */
  mode: 'worker' | 'main' = 'main';
  /** last detection duration, ms (with the worker: the model's time there) */
  lastDetectMs = 0;
  /** detections per second, smoothed */
  rateHz = 0;
  /** counts tracking frames: changes whenever `hands` is refreshed */
  seq = 0;
  /** time of the latest tracking frame, ms (performance.now clock): when its camera frame was taken */
  sampleMs = 0;
  /** called after each detection (the perf report): model ms, camera frame copy ms, hands
   *  found, and ms from taking the camera frame to having its landmarks */
  onSample: ((detectMs: number, copyMs: number, hands: number, latencyMs: number) => void) | null = null;

  private lm: HandLandmarker | null = null;
  private worker: Worker | null = null;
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
  private preferCpu = false;
  /** when a hand was last tracked */
  private lastHandMs = -Infinity;
  /** the worker frame in flight: when it was sent, and how long making its bitmap took */
  private inFlight: { ts: number; copyMs: number; gen: number } | null = null;
  /** bumped by start and stop, so a late worker result for an old session is dropped */
  private gen = 0;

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
    this.post({ type: 'confidence', value: c });
  }

  /** Run the model on the CPU even where the GPU works (safe graphics): it then takes nothing
   *  from rendering on the GPU. Reloads the model if it is already loaded the other way. */
  setPreferCpu(on: boolean): void {
    if (on === this.preferCpu) return;
    this.preferCpu = on;
    if (!this.lm && !this.worker && !this.loading) return;
    const video = this.video;
    this.stop();
    const old = this.lm;
    this.lm = null;
    this.worker?.terminate();
    this.worker = null;
    this.loading = null;
    this.state = 'idle';
    void Promise.resolve(old?.close()).catch(() => {});
    if (video) this.start(video);
  }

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
    this.inFlight = null;
    this.gen++;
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

  private wantedDelegate(): Delegate | 'auto' {
    return this.opts.delegate === 'CPU' || (this.preferCpu && this.opts.delegate !== 'GPU') ? 'CPU' : 'auto';
  }

  private async doLoad(): Promise<void> {
    this.state = 'loading';
    const base = new URL(import.meta.env.BASE_URL + 'mediapipe/', location.href).href;
    if (this.opts.tracker !== 'main' && workerSupported()) {
      try {
        this.delegate = await this.loadWorker(base);
        this.mode = 'worker';
        this.state = 'ready';
        return;
      } catch {
        this.worker?.terminate();
        this.worker = null; // fall back to the main thread
      }
    }
    try {
      const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
      const fileset = await FilesetResolver.forVisionTasks(base + 'wasm');
      const make = (d: Delegate) => HandLandmarker.createFromOptions(fileset, landmarkerOptions(base, d, this.confidence));
      const want = this.wantedDelegate();
      if (want === 'CPU') {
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
      this.mode = 'main';
      this.state = 'ready';
    } catch (e) {
      this.state = 'error';
      this.error = e instanceof Error ? e.message : String(e);
      this.loading = null;
    }
  }

  /** Start the worker and wait until its model is loaded. Resolves with the delegate it got. */
  private loadWorker(base: string): Promise<Delegate> {
    const w = new Worker(new URL('./handWorker.ts', import.meta.url), { type: 'module' });
    this.worker = w;
    return new Promise((resolve, reject) => {
      w.onerror = e => { e.preventDefault(); reject(new Error(e.message || 'the tracking worker failed to start')); };
      w.onmessage = (e: MessageEvent<HandWorkerResponse>) => {
        const msg = e.data;
        if (msg.type === 'ready') {
          w.onmessage = ev => this.onWorkerMessage(ev.data as HandWorkerResponse);
          w.onerror = ev => { ev.preventDefault(); this.inFlight = null; };
          resolve(msg.delegate);
        } else if (msg.type === 'error') {
          reject(new Error(msg.message));
        }
      };
      this.post({ type: 'init', base, delegate: this.wantedDelegate(), confidence: this.confidence });
    });
  }

  private post(msg: HandWorkerRequest, transfer: Transferable[] = []): void {
    this.worker?.postMessage(msg, transfer);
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

  /** This camera frame is due for tracking: not too soon, not a repeat, not in warm-up. */
  private due(v: HTMLVideoElement, nowMs: number): boolean {
    if (v.readyState < v.HAVE_CURRENT_DATA) return false;
    this.startedAt ??= v.currentTime;
    if (v.currentTime - this.startedAt < WARMUP_S) return false;
    if (nowMs - this.lastRun < trackingIntervalMs(nowMs, this.lastHandMs) || v.currentTime === this.lastVideoTime) return false;
    if (this.lastRun > 0) this.rateHz += (1000 / Math.max(1, nowMs - this.lastRun) - this.rateHz) * 0.1;
    this.lastRun = nowMs;
    this.lastVideoTime = v.currentTime;
    return true;
  }

  private detect(nowMs: number): void {
    const v = this.video;
    if (!v) return;
    if (this.mode === 'worker') { this.send(v, nowMs); return; }
    if (!this.lm || !this.due(v, nowMs)) return;
    const t0 = performance.now();
    const frame = this.frameFor(v);
    const t1 = performance.now();
    const res = this.lm.detectForVideo(frame, Math.round(nowMs));
    const t2 = performance.now();
    this.lastDetectMs = t2 - t0;
    const raw: RawHand[] = res.landmarks.map((pts, i) => ({
      label: res.handedness[i]?.[0]?.categoryName === 'Left' ? 'Left' : 'Right',
      score: res.handedness[i]?.[0]?.score ?? 0,
      landmarks: pts,
    }));
    this.accept(raw, nowMs);
    this.onSample?.(t2 - t1, t1 - t0, this.hands.length, t2 - nowMs);
  }

  /** Worker mode: shrink this camera frame on the GPU and hand it to the worker. */
  private send(v: HTMLVideoElement, nowMs: number): void {
    if (!this.worker) return;
    if (this.inFlight) {
      if (nowMs - this.inFlight.ts < IN_FLIGHT_GIVE_UP_MS) return;
      this.inFlight = null;
    }
    if (!this.due(v, nowMs)) return;
    const gen = this.gen;
    const flight = { ts: nowMs, copyMs: 0, gen };
    this.inFlight = flight;
    const scaled = this.detectWidth && v.videoWidth > this.detectWidth
      ? { resizeWidth: this.detectWidth, resizeHeight: Math.round((this.detectWidth * v.videoHeight) / v.videoWidth), resizeQuality: 'low' as const }
      : undefined;
    const t0 = performance.now();
    (scaled ? createImageBitmap(v, scaled) : createImageBitmap(v)).then(
      bitmap => {
        if (this.inFlight !== flight || this.gen !== gen) { bitmap.close(); return; }
        flight.copyMs = performance.now() - t0;
        this.post({ type: 'frame', bitmap, ts: nowMs }, [bitmap]);
      },
      () => { if (this.inFlight === flight) this.inFlight = null; },
    );
  }

  private onWorkerMessage(msg: HandWorkerResponse): void {
    if (msg.type !== 'result' && msg.type !== 'dropped') return;
    const flight = this.inFlight;
    if (!flight || flight.ts !== msg.ts) return; // from a frame given up on, or before a stop
    this.inFlight = null;
    if (msg.type === 'dropped' || flight.gen !== this.gen || !this.video) return;
    this.lastDetectMs = msg.detectMs;
    this.accept(msg.hands, msg.ts);
    this.onSample?.(msg.detectMs, flight.copyMs, this.hands.length, performance.now() - msg.ts);
    // a detection takes longer than a camera frame: send the newest frame now rather than wait
    // up to a frame for the next one (lifts the rate, same work per detection)
    this.send(this.video, performance.now());
  }

  /** Turn one frame's raw detections into the user's smoothed left and right hands.
   *  `sampleMs`: when the camera frame was taken. */
  private accept(raw: RawHand[], sampleMs: number): void {
    // drop impossible output; if it persists, VIDEO-mode tracking has locked onto it, so reset
    const keep = raw.map(h => isPlausibleHand(h.landmarks));
    if (keep.some(k => !k)) {
      if (++this.badFrames >= RESET_AFTER) {
        this.badFrames = 0;
        // rebuilds the graph, which clears tracked hands
        if (this.lm) void this.lm.setOptions({ numHands: 2 });
        else this.post({ type: 'reset' });
      }
    } else {
      this.badFrames = 0;
    }
    const idx = keep.flatMap((k, i) => (k ? [i] : []));
    const dets = idx.map(i => ({
      label: raw[i].label as HandednessLabel,
      score: raw[i].score,
      wristX: raw[i].landmarks[0].x,
    }));
    const t = sampleMs / 1000;
    if (idx.length) this.lastHandMs = sampleMs;
    this.seq++;
    this.sampleMs = sampleMs;
    this.hands = assignSides(dets).map((side, i) => {
      if (sampleMs - this.lastSeen[side] > FORGET_MS) this.smoothers[side].reset();
      this.lastSeen[side] = sampleMs;
      const pts = raw[idx[i]].landmarks.map(p => ({ x: p.x, y: p.y, z: p.z }));
      return { side, score: dets[i].score, landmarks: this.smoothers[side].smooth(pts, t) };
    });
  }
}
