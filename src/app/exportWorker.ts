// Builds the export mesh off the main thread: the clay and every stroke that prints merged
// into one solid (geometry/solid.ts), the watertight check and the STL bytes. Always rebuilt
// from the clay and the stroke data, never from the display mesh.

import { clayFromBlob, emptyClay, exportFileName, solidMesh, toBinarySTL, watertightCheck, type AirStroke, type Check, type ClayBlob } from '../geometry';

/** `strokes`: only the strokes that print. */
/** `clay`: as plain buffers (clayToBlob). */
export type ExportRequest = { id: number; clay: ClayBlob; strokes: AirStroke[]; wantSTL: boolean; time: number };
export type ExportResponse = { id: number; check: Check; stl: ArrayBuffer | null; fileName: string };

// minimal worker scope type (adding lib "webworker" would clash with the DOM types app-wide)
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<ExportRequest>) => void) | null;
  postMessage(msg: ExportResponse, transfer: Transferable[]): void;
};

ctx.onmessage = e => {
  const { id, strokes, wantSTL, time } = e.data;
  const clay = clayFromBlob(e.data.clay) ?? emptyClay();
  const mesh = solidMesh(clay, strokes);
  const check: Check = mesh.indices.length === 0
    ? { id: 'watertight', label: 'Watertight', status: 'fail', detail: 'There is no clay left to print' }
    : watertightCheck(mesh);
  // never hand out an STL that failed the watertight test
  const stl = wantSTL && check.status === 'pass' ? toBinarySTL(mesh).buffer as ArrayBuffer : null;
  const res: ExportResponse = { id, check, stl, fileName: exportFileName(new Date(time)) };
  ctx.postMessage(res, stl ? [stl] : []);
};
