// MediaPipe HandLandmarker off the main thread (prompts/05 Step 1), so a detection never
// blocks rendering, sculpting or input. Frames arrive as ImageBitmaps from this page and go
// nowhere else; only landmarks go back.

import type { HandLandmarker } from '@mediapipe/tasks-vision';
import { landmarkerOptions, type Delegate } from './landmarkerOptions';

export type HandWorkerRequest =
  | { type: 'init'; base: string; delegate: Delegate | 'auto'; confidence: number }
  | { type: 'frame'; bitmap: ImageBitmap; ts: number }
  | { type: 'confidence'; value: number }
  /** rebuild the graph: drops hands VIDEO-mode tracking has locked onto */
  | { type: 'reset' };

export type RawHand = { label: 'Left' | 'Right'; score: number; landmarks: { x: number; y: number; z: number }[] };

export type HandWorkerResponse =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'error'; message: string }
  /** `ts` echoes the frame's; detectMs is the model's time in the worker */
  | { type: 'result'; ts: number; hands: RawHand[]; detectMs: number }
  | { type: 'dropped'; ts: number };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<HandWorkerRequest>) => void) | null;
  postMessage(msg: HandWorkerResponse): void;
};

let lm: HandLandmarker | null = null;
let lastTs = -1;

async function init(base: string, want: Delegate | 'auto', confidence: number): Promise<void> {
  try {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    // the ES module build: module workers have no importScripts
    const fileset = await FilesetResolver.forVisionTasks(base + 'wasm', true);
    const make = (d: Delegate) => HandLandmarker.createFromOptions(fileset, landmarkerOptions(base, d, confidence));
    let delegate: Delegate = want === 'CPU' ? 'CPU' : 'GPU';
    try {
      lm = await make(delegate);
    } catch (e) {
      if (delegate === 'CPU') throw e;
      delegate = 'CPU';
      lm = await make('CPU');
    }
    scope.postMessage({ type: 'ready', delegate });
  } catch (e) {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

scope.onmessage = e => {
  const msg = e.data;
  if (msg.type === 'init') { void init(msg.base, msg.delegate, msg.confidence); return; }
  if (msg.type === 'confidence') { void lm?.setOptions({ minHandPresenceConfidence: msg.value, minTrackingConfidence: msg.value }); return; }
  if (msg.type === 'reset') { void lm?.setOptions({ numHands: 2 }); return; }
  const { bitmap, ts } = msg;
  try {
    if (!lm) { scope.postMessage({ type: 'dropped', ts }); return; }
    // detectForVideo needs strictly increasing timestamps
    const t = Math.max(Math.round(ts), lastTs + 1);
    lastTs = t;
    const t0 = performance.now();
    const res = lm.detectForVideo(bitmap, t);
    const detectMs = performance.now() - t0;
    const hands: RawHand[] = res.landmarks.map((pts, i) => ({
      label: res.handedness[i]?.[0]?.categoryName === 'Left' ? 'Left' : 'Right',
      score: res.handedness[i]?.[0]?.score ?? 0,
      landmarks: pts.map(p => ({ x: p.x, y: p.y, z: p.z })),
    }));
    scope.postMessage({ type: 'result', ts, hands, detectMs });
  } catch {
    scope.postMessage({ type: 'dropped', ts });
  } finally {
    bitmap.close();
  }
};
