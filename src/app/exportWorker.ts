// Builds the export mesh off the main thread: the clay's surface, the watertight check and
// the STL bytes. Always rebuilt from the clay, never from the display mesh.

import { clayMesh, exportFileName, toBinarySTL, watertightCheck, type Check, type Clay } from '../geometry';

export type ExportRequest = { id: number; clay: Clay; wantSTL: boolean; time: number };
export type ExportResponse = { id: number; check: Check; stl: ArrayBuffer | null; fileName: string };

// minimal worker scope type (adding lib "webworker" would clash with the DOM types app-wide)
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<ExportRequest>) => void) | null;
  postMessage(msg: ExportResponse, transfer: Transferable[]): void;
};

ctx.onmessage = e => {
  const { id, clay, wantSTL, time } = e.data;
  const mesh = clayMesh(clay);
  const check: Check = mesh.indices.length === 0
    ? { id: 'watertight', label: 'Watertight', status: 'fail', detail: 'There is no clay left to print' }
    : watertightCheck(mesh);
  // never hand out an STL that failed the watertight test
  const stl = wantSTL && check.status === 'pass' ? toBinarySTL(mesh).buffer as ArrayBuffer : null;
  const res: ExportResponse = { id, check, stl, fileName: exportFileName(new Date(time)) };
  ctx.postMessage(res, stl ? [stl] : []);
};
