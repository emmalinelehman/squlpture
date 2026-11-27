// The sculpt worker: the clay engine off the main thread, so shaping 1 mm clay and
// rebuilding its display mesh never hold up a frame.

import { ClayEngine, resultTransfers, type EngineRequest, type EngineResult } from './clayEngine';

// minimal worker scope type (adding lib "webworker" would clash with the DOM types app-wide)
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<EngineRequest>) => void) | null;
  postMessage(msg: EngineResult, transfer: Transferable[]): void;
};

const engine = new ClayEngine();
ctx.onmessage = e => {
  const res = engine.handle(e.data);
  ctx.postMessage(res, resultTransfers(res));
};
