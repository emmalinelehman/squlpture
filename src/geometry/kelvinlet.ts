// Regularized Kelvinlets (de Goes and James, "Regularized Kelvinlets: Sculpting Brushes based
// on Fundamental Solutions of Elasticity", 2017). Pure TS.
//
// A Kelvinlet is how an elastic solid that fills all of space moves when a small ball of
// radius eps in it is pushed. It is a closed formula, and with Poisson's ratio 0.5 the motion
// keeps volume exactly: what is pushed in at one place comes out around it. For a force f at
// the origin, with r_e = sqrt(|r|^2 + eps^2):
//   u(r) = [ (a - b) / r_e + a eps^2 / (2 r_e^3) ] f + [ b / r_e^3 ] r (r . f)
//   a = 1 / (4 pi mu),  b = a / (4 (1 - nu))
// One Kelvinlet fades as 1 / r, far too slowly for a fingertip. The difference of three with
// radii eps, 1.1 eps and 1.21 eps, weighted so their far fields cancel (the paper's tri-scale
// brush), fades as 1 / r^5 and is still a solution, so it still keeps volume.
//
// Here the brush is scaled so the clay at its center moves by exactly the vector asked for,
// and it ends at REACH radii: it fades out over the last 30% of that. Cut off there, it would
// lose clay: a fifth of what flows back out around a dent does so further away than that,
// very thinly. So the brush also lifts everything within its reach against the push by just
// enough (about 1.5% of the push at the center) that as much comes out as goes in, through a
// flat surface square to the push.

export type Kelvinlet = {
  /** the three radii, their weights, and b (a is 1) */
  e: [number, number, number];
  w: [number, number, number];
  b: number;
  /** scales the sum so the center moves by the vector given */
  norm: number;
  /** beyond this distance the brush moves nothing */
  reach: number;
  /** how much it lifts its surroundings against the push, as a fraction of the push */
  back: number;
};

/** The brush's reach in radii. */
export const REACH = 3;

/** the brush's strength at a distance, as a fraction of its reach: full to 0.7, then fading
 *  to nothing at its end, so the edge of what a brush moves is smooth */
function fade(t: number): number {
  if (t <= 0.7) return 1;
  if (t >= 1) return 0;
  const u = (1 - t) / 0.3;
  return u * u * (3 - 2 * u);
}

/** the lift against the push at a distance, as a fraction of its reach: a wide soft bump */
const bump = (t: number) => (t >= 1 ? 0 : (1 - t * t) * (1 - t * t));

/** the lift that balances a brush, per Poisson's ratio (it is the same for every radius) */
const backOf = new Map<number, number>();

/** A brush of radius `eps`; `nu`: Poisson's ratio, 0.5 keeps volume, 0 lets the clay compress. */
export function kelvinlet(eps: number, nu: number): Kelvinlet {
  nu = Math.min(0.5, Math.max(0, nu));
  const e1 = eps, e2 = 1.1 * eps, e3 = 1.21 * eps;
  const w2 = -(e3 * e3 - e1 * e1) / (e3 * e3 - e2 * e2), w3 = (e2 * e2 - e1 * e1) / (e3 * e3 - e2 * e2);
  const b = 1 / (4 * (1 - nu));
  const center = (1.5 - b) * (1 / e1 + w2 / e2 + w3 / e3);
  const k: Kelvinlet = { e: [e1, e2, e3], w: [1, w2, w3], b, norm: 1 / center, reach: REACH * eps, back: 0 };
  if (!backOf.has(nu) && eps !== 1) kelvinlet(1, nu); // worked out once, on a unit brush
  let back = backOf.get(nu);
  if (back === undefined) {
    // through the plane square to a unit push at the center of a unit brush: what goes in
    // less what comes out within reach, over what the bump would lift
    const unit = k, out = [0, 0, 0];
    let flux = 0, lift = 0;
    const n = 3000, dr = REACH / n;
    for (let q = 0; q < n; q++) {
      const r = (q + 0.5) * dr;
      kelvinletAt(unit, 0, r, 0, 1, 0, 0, out);
      flux += out[0] * r * dr;
      lift += bump(r / REACH) * r * dr;
    }
    // (a brush that lets the clay compress keeps less: in proportion)
    back = (flux / lift) * (nu / 0.5);
    backOf.set(nu, back);
  }
  k.back = back;
  return k;
}

/** How the clay at offset (rx, ry, rz) from the brush's center moves when the center moves
 *  by (dx, dy, dz): written to out[0..2]. Nothing beyond the brush's reach. */
export function kelvinletAt(k: Kelvinlet, rx: number, ry: number, rz: number, dx: number, dy: number, dz: number, out: Float64Array | number[]): void {
  const r2 = rx * rx + ry * ry + rz * rz;
  if (r2 >= k.reach * k.reach) { out[0] = out[1] = out[2] = 0; return; }
  const rd = rx * dx + ry * dy + rz * dz, t = Math.sqrt(r2) / k.reach;
  let A = 0, B = 0;
  for (let n = 0; n < 3; n++) {
    const e2 = k.e[n] * k.e[n], re = Math.sqrt(r2 + e2), re3 = re * re * re;
    A += k.w[n] * ((1 - k.b) / re + e2 / (2 * re3));
    B += k.w[n] * (k.b / re3);
  }
  const f = fade(t) * k.norm;
  A = A * f - k.back * bump(t);
  B *= f * rd;
  out[0] = A * dx + B * rx;
  out[1] = A * dy + B * ry;
  out[2] = A * dz + B * rz;
}
