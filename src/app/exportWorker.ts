// Builds the export mesh off the main thread: watertight check (~0.2-0.4 s) and STL bytes.

import { PRINTERS, buildExportMesh, exportFileName, toBinarySTL, watertightCheck, type Check, type PrinterId, type Shape } from '../geometry';

export type ExportRequest = { id: number; shape: Shape; printerId: PrinterId; wantSTL: boolean; time: number };
export type ExportResponse = { id: number; check: Check; stl: ArrayBuffer | null; fileName: string };

// minimal worker scope type (adding lib "webworker" would clash with the DOM types app-wide)
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<ExportRequest>) => void) | null;
  postMessage(msg: ExportResponse, transfer: Transferable[]): void;
};

ctx.onmessage = e => {
  const { id, shape, printerId, wantSTL, time } = e.data;
  const mesh = buildExportMesh(shape, PRINTERS[printerId]);
  const check = watertightCheck(mesh);
  // never hand out an STL that failed the watertight test
  const stl = wantSTL && check.status === 'pass' ? toBinarySTL(mesh).buffer as ArrayBuffer : null;
  const res: ExportResponse = { id, check, stl, fileName: exportFileName(new Date(time)) };
  ctx.postMessage(res, stl ? [stl] : []);
};
