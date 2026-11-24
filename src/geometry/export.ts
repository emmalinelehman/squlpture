// Export mesh (SPEC.md section 6). Always rebuilt from the shape, never from the display mesh.

import { revolve, type Mesh } from './mesh';
import type { ProfilePoint } from './outline';
import type { PrinterProfile } from './printers';
import { resampleSpline, shapeLimits, shapeOutline, type Shape } from './shape';
import { exportFileName, toBinarySTL } from './stl';

export const EXPORT_SEGMENTS = 256;
/** target row spacing of the export profile, mm */
export const EXPORT_ROW_MM = 0.5;

/** Outer profile resampled with a smooth spline, rows about 0.5 mm apart (at least as many as the shape). */
export function exportProfile(shape: Shape, printer: PrinterProfile): ProfilePoint[] {
  const rows = Math.min(600, Math.max(shape.radii.length, Math.ceil(shape.heightMm / EXPORT_ROW_MM) + 1));
  const { minR, maxR } = shapeLimits(shape, printer);
  // the spline can overshoot slightly between rows; keep it inside the same limits as the shape
  const radii = resampleSpline(shape.radii, rows).map(r => Math.min(maxR, Math.max(minR, r)));
  return radii.map((r, i) => ({ r, y: (i / (rows - 1)) * shape.heightMm }));
}

/** Cross-section for export. Hollow is always open at the top (closedOutline guarantees it). */
export function exportOutline(shape: Shape, printer: PrinterProfile): ProfilePoint[] {
  return shapeOutline(shape, printer.minOpeningMm, exportProfile(shape, printer));
}

export function buildExportMesh(shape: Shape, printer: PrinterProfile, segments = EXPORT_SEGMENTS): Mesh {
  return revolve(exportOutline(shape, printer), segments);
}

export function exportSTL(shape: Shape, printer: PrinterProfile, date = new Date()): { bytes: Uint8Array; fileName: string; mesh: Mesh } {
  const mesh = buildExportMesh(shape, printer);
  return { bytes: toBinarySTL(mesh), fileName: exportFileName(date), mesh };
}
