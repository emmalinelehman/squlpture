// Material presets and tints as plain data (SPEC.md 5), without Three.js, so save files and
// tests can read them. The materials themselves are built in materials.ts.

export type MaterialId = 'resin' | 'petg' | 'silk' | 'glaze';

export const MATERIALS: Record<MaterialId, { label: string; short: string; note: string; translucent: boolean }> = {
  resin: { label: 'Frosted resin', short: 'Resin', note: 'Semi-translucent with a soft glow at thin edges. Closest to a clear or tinted resin print.', translucent: true },
  petg: { label: 'Clear PETG', short: 'PETG', note: 'Glassy and see-through, color comes from depth. Closest to translucent PETG filament.', translucent: true },
  silk: { label: 'Silk', short: 'Silk', note: 'Shiny satin sheen that shifts as it turns. Closest to silk PLA.', translucent: false },
  glaze: { label: 'Glazed', short: 'Glazed', note: 'Solid color under a glossy coat. Closest to gloss PLA or glazed ceramic.', translucent: false },
};

export const TINTS: { name: string; hex: string }[] = [
  { name: 'Ice', hex: '#cfe2ff' },
  { name: 'Amber', hex: '#ffb15a' },
  { name: 'Rose', hex: '#ff8ea4' },
  { name: 'Violet', hex: '#b49cff' },
  { name: 'Graphite', hex: '#6b717c' },
  { name: 'White', hex: '#f4f4f2' },
];

export type Look = { material: MaterialId; tint: string };
/** Semi-transparent rose resin: soft against a webcam image. */
export const DEFAULT_LOOK: Look = { material: 'resin', tint: '#ff8ea4' };
/** The default before it changed (hard white-blue). A saved look equal to it was never chosen,
 *  so it moves to the new default. */
const OLD_DEFAULT_TINT = '#cfe2ff';

/** A saved look, or the default if it names a material or tint we don't have. */
export function validLook(v: unknown): Look {
  const o = (v ?? {}) as Partial<Look>;
  if (o.material === 'resin' && o.tint === OLD_DEFAULT_TINT) return { ...DEFAULT_LOOK };
  return {
    material: typeof o.material === 'string' && o.material in MATERIALS ? o.material : DEFAULT_LOOK.material,
    tint: TINTS.some(t => t.hex === o.tint) ? (o.tint as string) : DEFAULT_LOOK.tint,
  };
}
