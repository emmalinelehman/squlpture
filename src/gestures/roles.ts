// Hand roles (SPEC.md 4.2): by default the left hand spins the wheel and the right hand shapes.
// A setting swaps them. Pure.

import type { Side } from '../tracking/handedness';

export type Role = 'spin' | 'shape';

export function roleOf(side: Side, swapped: boolean): Role {
  return (side === 'left') !== swapped ? 'spin' : 'shape';
}

export function sideFor(role: Role, swapped: boolean): Side {
  return (role === 'spin') !== swapped ? 'left' : 'right';
}
