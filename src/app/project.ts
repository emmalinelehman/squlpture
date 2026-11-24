// Project files (SPEC.md 7): a small .squlpture.json with the shape and settings, for
// Save project / Open project and the localStorage autosave. Pure: no DOM.

import {
  DEFAULT_PRESET, DEFAULT_PRINTER, PRESETS, PRINTERS, ROWS, clampShape, resampleSpline, shapeLimits,
  type PresetId, type PrinterId, type Shape,
} from '../geometry';
import { validLook, type Look } from '../render/looks';

export const PROJECT_VERSION = 1;
export const PROJECT_EXT = 'squlpture.json';
/** the wall slider's top end, mm */
export const MAX_WALL_MM = 6;

export type Project = { shape: Shape; printer: PrinterId; preset: PresetId; look: Look };

export function serializeProject(p: Project, date = new Date()): string {
  const shape = { ...p.shape, radii: p.shape.radii.map(r => Math.round(r * 1000) / 1000) };
  return JSON.stringify({ app: 'squlpture', version: PROJECT_VERSION, savedAt: date.toISOString(), ...p, shape });
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Read a project file. Anything unusable gives an error message instead of a broken shape;
 *  the shape is resampled to the app's rows and clamped to the printer, so it always exports. */
export function parseProject(text: string): { ok: true; project: Project } | { ok: false; error: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'This file is not a squlpture project.' }; }
  const o = raw as { app?: unknown; version?: unknown; shape?: Partial<Shape>; printer?: unknown; preset?: unknown; look?: unknown } | null;
  if (!o || typeof o !== 'object' || o.app !== 'squlpture') return { ok: false, error: 'This file is not a squlpture project.' };
  if (!num(o.version) || o.version > PROJECT_VERSION) return { ok: false, error: 'This project was saved by a newer version of squlpture.' };
  const s = o.shape;
  const radiiOk = Array.isArray(s?.radii) && s.radii.length >= 2 && s.radii.length <= 5000 && s.radii.every(r => num(r) && r > 0);
  if (!s || !radiiOk || !num(s.heightMm) || !(s.heightMm > 0) || !num(s.wallMm) || !(s.wallMm > 0) || !num(s.floorMm) || !(s.floorMm > 0)
    || (s.mode !== 'hollow' && s.mode !== 'solid')) {
    return { ok: false, error: 'The shape in this project is damaged.' };
  }
  const printer: PrinterId = typeof o.printer === 'string' && o.printer in PRINTERS ? (o.printer as PrinterId) : DEFAULT_PRINTER;
  const preset: PresetId = typeof o.preset === 'string' && o.preset in PRESETS ? (o.preset as PresetId) : DEFAULT_PRESET;
  const profile = PRINTERS[printer];
  const radii = s.radii!.length === ROWS ? s.radii!.slice() : resampleSpline(s.radii!, ROWS);
  const sized: Shape = { heightMm: s.heightMm, radii, wallMm: Math.min(MAX_WALL_MM, Math.max(profile.minWallMm, s.wallMm)), floorMm: s.floorMm, mode: s.mode };
  const clamped = clampShape(sized, shapeLimits(sized, profile));
  // the floor must stay below the rim, whatever the file says
  const shape: Shape = { ...clamped, floorMm: Math.min(clamped.floorMm, clamped.heightMm / 2) };
  return { ok: true, project: { shape, printer, preset, look: validLook(o.look) } };
}
