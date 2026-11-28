// Project files (SPEC.md 7): a .squlpture.json with the clay, the drawn strokes and settings, for Save project /
// Open project and the localStorage autosave. Pure: no DOM.

import {
  DEFAULT_PRESET, DEFAULT_PRINTER, PRESETS, PRINTERS, PRESET_WALL_MM, clayFromShape, packClay, packStroke, unpackClay, unpackStroke,
  type AirStroke, type Clay, type PresetId, type PrinterId, type Shape,
} from '../geometry';
import { validLook, type Look } from '../render/looks';

/** 5: the clay as a signed distance field in bricks. 4: 8-bit density bricks on a 1 mm grid
 *  (converted on open). 3: clay (every sample of a 2 mm grid, resampled on
 *  open) and air strokes. 2: free-form clay, no strokes. 1: a round shape (one radius per
 *  height), still opened by converting it. */
export const PROJECT_VERSION = 5;
export const PROJECT_EXT = 'squlpture.json';

export type Project = { clay: Clay; strokes: AirStroke[]; printer: PrinterId; preset: PresetId; look: Look };

export function serializeProject(p: Project, date = new Date()): string {
  return JSON.stringify({ app: 'squlpture', version: PROJECT_VERSION, savedAt: date.toISOString(), printer: p.printer, preset: p.preset, look: p.look, clay: packClay(p.clay), strokes: p.strokes.map(packStroke) });
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A version 1 shape as clay, or null if it is damaged. */
function clayFromV1(s: Partial<Shape> | undefined, minOpeningMm: number): Clay | null {
  const radiiOk = Array.isArray(s?.radii) && s.radii.length >= 2 && s.radii.length <= 5000 && s.radii.every(r => num(r) && r > 0);
  if (!s || !radiiOk || !num(s.heightMm) || !(s.heightMm > 0) || !num(s.wallMm) || !(s.wallMm > 0) || !num(s.floorMm) || !(s.floorMm > 0)
    || (s.mode !== 'hollow' && s.mode !== 'solid')) return null;
  // thin walls can't be held by the grid: use the vessel presets' wall, and keep the floor under the rim
  const wallMm = Math.max(PRESET_WALL_MM, s.wallMm);
  const shape: Shape = { heightMm: s.heightMm, radii: s.radii!.slice(), wallMm, floorMm: Math.min(Math.max(PRESET_WALL_MM, s.floorMm), s.heightMm / 2), mode: s.mode };
  try { return clayFromShape(shape, minOpeningMm); } catch { return null; }
}

/** Read a project file. Anything unusable gives an error message instead of a broken form. */
export function parseProject(text: string): { ok: true; project: Project } | { ok: false; error: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'This file is not a squlpture project.' }; }
  const o = raw as { app?: unknown; version?: unknown; shape?: Partial<Shape>; clay?: unknown; strokes?: unknown; printer?: unknown; preset?: unknown; look?: unknown } | null;
  if (!o || typeof o !== 'object' || o.app !== 'squlpture') return { ok: false, error: 'This file is not a squlpture project.' };
  if (!num(o.version) || o.version > PROJECT_VERSION) return { ok: false, error: 'This project was saved by a newer version of squlpture.' };
  const printer: PrinterId = typeof o.printer === 'string' && o.printer in PRINTERS ? (o.printer as PrinterId) : DEFAULT_PRINTER;
  const preset: PresetId = typeof o.preset === 'string' && o.preset in PRESETS ? (o.preset as PresetId) : DEFAULT_PRESET;
  const clay = o.version >= 2 ? unpackClay(o.clay) : clayFromV1(o.shape, PRINTERS[printer].minOpeningMm);
  if (!clay) return { ok: false, error: 'The shape in this project is damaged.' };
  let strokes: AirStroke[] = [];
  if (o.version >= 3) {
    if (!Array.isArray(o.strokes) || o.strokes.length > 2000) return { ok: false, error: 'The strokes in this project are damaged.' };
    const read = o.strokes.map(unpackStroke);
    if (read.some(s => !s)) return { ok: false, error: 'The strokes in this project are damaged.' };
    strokes = read as AirStroke[];
  }
  return { ok: true, project: { clay, strokes, printer, preset, look: validLook(o.look) } };
}
