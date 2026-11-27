// The app's side of the sculpt engine: sends it the clay and each step of sculpting, and
// hands back its results in order. The engine runs in a worker; if the worker can't start
// (or with ?sculpt=main) it runs here, one request per task, with the same messages.

import { clayToBlob, type Clay } from '../geometry';
import { ClayEngine, type EngineRequest, type EngineResult } from './clayEngine';

type FrameRequest = Omit<Extract<EngineRequest, { type: 'frame' }>, 'type'>;

export class SculptClient {
  private worker: Worker | null = null;
  private local: ClayEngine | null = null;
  /** requests sent and not yet answered */
  private outstanding = 0;
  private epoch = 0;
  /** 'worker' or 'main', for the perf report */
  readonly where: 'worker' | 'main';

  constructor(private readonly onResult: (r: EngineResult) => void, forceMain = false) {
    if (!forceMain && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./sculptWorker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (e: MessageEvent<EngineResult>) => this.receive(e.data);
        this.worker.onerror = () => this.fallBack();
      } catch { this.worker = null; }
    }
    if (!this.worker) this.local = new ClayEngine();
    this.where = this.worker ? 'worker' : 'main';
  }

  /** True while a request is on its way: frames wait, so they never pile up. */
  get busy(): boolean {
    return this.outstanding > 0;
  }

  /** Replace the engine's clay. Results of anything sent before this are dropped. */
  load(clay: Clay, overhangDeg: number | null): void {
    this.send({ type: 'load', clay: clayToBlob(clay), epoch: ++this.epoch, overhangDeg });
  }

  remesh(overhangDeg: number | null): void {
    this.send({ type: 'remesh', overhangDeg });
  }

  /** One step of sculpting. Returns false (and sends nothing) while the engine is busy. */
  frame(f: FrameRequest): boolean {
    if (this.busy) return false;
    this.send({ type: 'frame', ...f });
    return true;
  }

  private send(req: EngineRequest): void {
    this.outstanding++;
    if (this.worker) { this.worker.postMessage(req); return; }
    const engine = this.local!;
    setTimeout(() => this.receive(engine.handle(req)), 0);
  }

  private receive(r: EngineResult): void {
    this.outstanding = Math.max(0, this.outstanding - 1);
    if (r.epoch !== this.epoch) return; // from before the last load
    this.onResult(r);
  }

  /** The worker failed: carry on here, from the clay it was last given (the app's copy is
   *  the same or newer; the app reloads it on its next change of model). */
  private fallBack(): void {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    this.local = new ClayEngine();
    this.outstanding = 0;
    (this as { where: string }).where = 'main';
    this.onFallBack?.();
  }

  /** called when the worker failed and the engine moved to the main thread: load the clay again */
  onFallBack: (() => void) | null = null;
}
