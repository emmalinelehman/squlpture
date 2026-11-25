// Printability checks and readouts for free-form clay (SPEC.md 6.2). Warnings never block a
// download; a watertight failure is a bug.

import { strokeVolume, type AirStroke, type StrokeStatus } from './airStroke';
import type { Check, Report } from './checks';
import { ISO, clayVolume, type Clay } from './clay';
import type { PrinterProfile } from './printers';
import { solidBox } from './solid';

const fmt = (x: number) => x.toFixed(0);

/** Area of the form standing on the bed, mm^2. */
export function baseArea(c: Clay): number {
  let n = 0;
  const { nx, ny, nz, data } = c;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) if (data[i + nx * (1 + ny * k)] > ISO) n++;
  return n * c.cell ** 2;
}

/** Everything except watertightness, which needs the export mesh (the worker checks it).
 *  `strokes` and `statuses`: the drawn strokes and which of them print; only those that
 *  print count toward the size and volume. */
export function runClayChecks(clay: Clay, printer: PrinterProfile, watertight: Check, strokes: AirStroke[] = [], statuses: StrokeStatus[] = []): Report {
  const printing = strokes.filter((_, i) => statuses[i]?.valid);
  const b = solidBox(clay, printing);
  const checks: Check[] = [watertight];
  const width = b ? b.max[0] - b.min[0] : 0, depth = b ? b.max[2] - b.min[2] : 0, height = b ? b.max[1] : 0;
  const bed = printer.build;
  // the form can be turned on the bed, so compare its long and short sides with the bed's
  const fits = Math.max(width, depth) <= Math.max(bed.x, bed.y) + 1e-6 && Math.min(width, depth) <= Math.min(bed.x, bed.y) + 1e-6 && height <= bed.z + 1e-6;
  checks.push({
    id: 'fits', label: 'Fits the printer', status: fits ? 'pass' : 'warn',
    detail: `${fmt(width)} × ${fmt(depth)} × ${fmt(height)} mm in ${bed.x} × ${bed.y} × ${bed.z}`,
  });
  const area = baseArea(clay), across = 2 * Math.sqrt(area / Math.PI);
  const widest = Math.max(width, depth);
  const baseOk = across >= 10 && across >= 0.3 * widest;
  checks.push({
    id: 'base', label: 'Flat base', status: baseOk ? 'pass' : 'warn',
    detail: area === 0 ? 'Nothing touches the bed: it needs supports or a flat spot'
      : baseOk ? `About ${fmt(across)} mm across, on the bed` : `Small base (about ${fmt(across)} mm across): may tip or come loose`,
  });
  if (strokes.length > 0) {
    const left = statuses.filter(s => !s.valid);
    checks.push({
      id: 'strokes', label: 'Strokes join the form', status: left.length ? 'warn' : 'pass',
      detail: left.length === 0 ? `All ${strokes.length} ${strokes.length === 1 ? 'stroke prints' : 'strokes print'}, merged with the form`
        : `${left.length} of ${strokes.length} left out of the print: ${[...new Set(left.map(s => s.reason))].join('; ')}`,
    });
  }
  // overlaps with the form are counted twice: a slight overestimate
  const volumeCm3 = (clayVolume(clay) + printing.reduce((v, s) => v + strokeVolume(s), 0)) / 1000;
  return {
    checks,
    readouts: { heightMm: height, maxWidthMm: widest, wallMm: null, volumeCm3, grams: volumeCm3 * printer.density, materialLabel: printer.materialLabel },
  };
}
