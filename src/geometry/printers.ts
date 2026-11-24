// Printer profiles (SPEC.md section 6.1). The one place real printer numbers drop in.
// Build volumes are placeholders until the makerspace and home printers are known (SPEC.md section 11).

import type { Mode } from './shape';

export type PrinterId = 'filament' | 'resin';

export type PrinterProfile = {
  id: PrinterId;
  label: string;
  shortLabel: string;
  defaultMode: Mode;
  wallMm: number;
  minWallMm: number;
  floorMm: number;
  /** smallest inner opening, as a diameter */
  minOpeningMm: number;
  /** max overhang from vertical in degrees, or null when the slicer adds supports */
  overhangDeg: number | null;
  /** build volume in mm: x and y are the bed, z is the height */
  build: { x: number; y: number; z: number };
  /** g/cm3, for the weight estimate */
  density: number;
  /** what density refers to, for the readout */
  materialLabel: string;
};

export const PRINTERS: Record<PrinterId, PrinterProfile> = {
  filament: {
    id: 'filament',
    label: 'Filament (makerspace)',
    shortLabel: 'Filament',
    defaultMode: 'solid',
    wallMm: 2.0,
    minWallMm: 1.2,
    floorMm: 2.5,
    minOpeningMm: 8,
    overhangDeg: 45,
    build: { x: 250, y: 250, z: 250 }, // TBD: makerspace printer model
    density: 1.24,
    materialLabel: 'PLA',
  },
  resin: {
    id: 'resin',
    label: 'Resin (home)',
    shortLabel: 'Resin',
    defaultMode: 'hollow',
    wallMm: 1.6,
    minWallMm: 1.0,
    floorMm: 2.0,
    minOpeningMm: 8,
    overhangDeg: null,
    build: { x: 120, y: 68, z: 150 }, // TBD: home resin printer model
    density: 1.1,
    materialLabel: 'resin',
  },
};

export const DEFAULT_PRINTER: PrinterId = 'filament';

/** Smallest radius a solid-mode form may have anywhere: keeps a printable neck. */
export const MIN_SOLID_RADIUS_MM = 3;
/** Height range in mm; the top end is also capped by the build volume. */
export const MIN_HEIGHT_MM = 20;
