// Starting shapes (SPEC.md section 7). Radius functions of u in [0, 1], base to rim, in mm.

import { clayFromShape, type Clay } from './clay';
import { shapeFromFunction, type Shape } from './shape';

export type PresetId = 'lump' | 'cup' | 'bowl' | 'vase' | 'budVase';

type Preset = { label: string; heightMm: number; radius: (u: number) => number };

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** gaussian bump, 1 at u = c */
const bump = (u: number, c: number, w: number) => Math.exp(-(((u - c) / w) ** 2));

export const PRESETS: Record<PresetId, Preset> = {
  // a centered lump of clay: wide, short, slightly domed shoulders
  lump: { label: 'Lump', heightMm: 70, radius: u => 33 + 4 * Math.sin(Math.PI * u * 0.8) - 12 * u ** 3 },
  // straight-ish cup with a gentle flare
  cup: { label: 'Cup', heightMm: 90, radius: u => 30 + 6 * u + 2 * Math.sin(Math.PI * u) },
  // open bowl, sides stay under 45 degrees from vertical
  bowl: { label: 'Bowl', heightMm: 65, radius: u => 30 + 40 * Math.sin((Math.PI / 2) * u) },
  // belly, shoulder, neck, lip; built from smooth terms so the profile has no kinks
  vase: {
    label: 'Vase',
    heightMm: 180,
    radius: u => 24 + 26 * bump(u, 0.33, 0.24) - 4 * smoothstep(0.6, 0.85, u) + 8 * smoothstep(0.85, 1, u) ** 2,
  },
  // round belly that pinches to a narrow neck, small lip
  budVase: {
    label: 'Bud vase',
    heightMm: 130,
    radius: u => 8 + 24 * bump(u, 0.3, 0.26) + 4 * smoothstep(0.86, 1, u),
  },
};

export const DEFAULT_PRESET: PresetId = 'lump';

export function presetShape(id: PresetId, rest: Pick<Shape, 'wallMm' | 'floorMm' | 'mode'>): Shape {
  const p = PRESETS[id];
  return shapeFromFunction(p.heightMm, p.radius, rest);
}

/** Wall and floor of the vessel presets as clay, mm: two cells, the least the grid holds well. */
export const PRESET_WALL_MM = 4;

/** A preset as free-form clay: the lump is solid, the others are open vessels. */
export function presetClay(id: PresetId, minOpeningMm: number): Clay {
  const shape = presetShape(id, { wallMm: PRESET_WALL_MM, floorMm: PRESET_WALL_MM, mode: id === 'lump' ? 'solid' : 'hollow' });
  return clayFromShape(shape, minOpeningMm);
}
