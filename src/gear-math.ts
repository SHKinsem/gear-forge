// Pure gear geometry & math. Zero dependencies — never imports replicad/three.
// Everything here is unit-testable; the worker turns these 2D contours into 3D solids.

export type GearType = "spur" | "helical" | "rack" | "internal";

export interface GearParams {
  type: GearType;
  mn: number; // normal module
  z: number; // number of teeth
  alphaN: number; // normal pressure angle (radians)
  beta: number; // helix angle (radians); 0 for spur
  x: number; // profile shift coefficient
  b: number; // face width
  haStar: number; // addendum coefficient (typ. 1)
  cStar: number; // clearance coefficient (typ. 0.25)
  rimDiameter?: number; // internal ring: outer rim diameter (optional)
}

export type Point = [number, number];

const inv = (a: number) => Math.tan(a) - a; // involute function

/** Transverse-plane derived dimensions. */
export function derive(p: GearParams) {
  const mt = p.mn / Math.cos(p.beta); // transverse module
  const alphaT = Math.atan(Math.tan(p.alphaN) / Math.cos(p.beta));
  const d = mt * p.z; // pitch diameter
  const db = d * Math.cos(alphaT); // base diameter
  const da = d + 2 * p.mn * (p.haStar + p.x); // addendum (external)
  const df = d - 2 * p.mn * (p.haStar + p.cStar - p.x); // dedendum (external)
  return { mt, alphaT, d, db, da, df };
}

/** Transverse tooth thickness at the pitch circle. Spur reduces to mn(π/2 + 2x·tanα). */
export function pitchToothThickness(p: GearParams): number {
  const { mt, alphaT } = derive(p);
  return (mt * Math.PI) / 2 + 2 * p.x * p.mn * Math.tan(alphaT);
}

/** Helical twist over the face width, in degrees (0 for spur). */
export function helixTwistDeg(p: GearParams): number {
  if (p.beta === 0) return 0;
  const { d } = derive(p);
  return ((p.b * Math.tan(p.beta)) / (d / 2)) * (180 / Math.PI);
}

// ---- Parameter linkage solver ---------------------------------------------
// Core relation: d = mn·z / cos(β). Lock three of {mn, z, d, β}, solve the 4th.

export type SolveFor = "beta" | "d" | "mn" | "z";

export function solveParams(
  known: { mn: number; z: number; d: number; beta: number },
  solveFor: SolveFor
): { value: number; error?: string } {
  const { mn, z, d, beta } = known;
  switch (solveFor) {
    case "beta": {
      const c = (mn * z) / d;
      if (!(c > 0 && c <= 1))
        return { value: NaN, error: "参数无解：mₙ·z 必须 ≤ 节圆直径 d" };
      return { value: Math.acos(c) };
    }
    case "d":
      return { value: (mn * z) / Math.cos(beta) };
    case "mn":
      return { value: (d * Math.cos(beta)) / z };
    case "z": {
      const zi = Math.round((d * Math.cos(beta)) / mn);
      if (zi < 1) return { value: NaN, error: "参数无解：齿数不足 1" };
      return { value: zi };
    }
  }
}

// ---- Engineering metrics ---------------------------------------------------

export interface GearMetrics {
  mt: number; // 端面模数
  alphaTdeg: number; // 端面压力角 (°)
  db: number; // 基圆直径
  da: number; // 齿顶圆直径
  df: number; // 齿根圆直径
  sa: number; // 端面齿顶厚
  pointed: boolean; // 齿顶变尖 (sa<=0)
  saThin: boolean; // 齿顶偏薄 (sa < 0.25 mn)
  zMin: number; // 不根切最少齿数
  undercut: boolean; // z < zMin
  epsBeta: number; // 纵向重合度 (斜齿; 直齿=0)
  epsAlpha?: number; // 端面重合度 (需配对 z2)
  epsGamma?: number; // 总重合度 = εα + εβ
  slide1?: number; // 本齿轮齿根最大滑动率
  slide2?: number; // 配对齿轮齿根最大滑动率
  a?: number; // 中心距 (需配对 z2)
}

/** External-pair layout for meshing display: center distance, gear-2 mesh phase,
 *  and the ω2/ω1 speed ratio. Assumes standard install (x=0), so a tooth space of
 *  gear 2 exactly receives a tooth of gear 1 on the line of centers. */
export function pairLayout(p: GearParams, z2: number) {
  const d1 = derive(p).d;
  const d2 = derive({ ...p, z: z2, x: 0 }).d;
  const a = (d1 + d2) / 2; // 中心距 (external, standard)
  const tau2 = (2 * Math.PI) / z2;
  // gear 1 tooth 0 is centred at angle 0 (facing +x toward gear 2). Rotate gear 2 so
  // one of its tooth *spaces* is centred at angle π (facing gear 1 back along the line).
  const k = Math.round(Math.PI / tau2 - 0.5);
  const phase2 = Math.PI - (k + 0.5) * tau2;
  return { a, tau2, phase2, speedRatio: p.z / z2 }; // ω2 = −ω1 · z1/z2 (opposite sense)
}

/** Engineering metrics for an external spur/helical gear.
 *  Contact ratio & specific sliding need a mate; pass z2 (assumes standard
 *  installation α_w = α_t and a standard mate, x₂ = 0). */
export function gearMetrics(p: GearParams, z2?: number): GearMetrics {
  const { mt, alphaT, d, db, da, df } = derive(p);
  const alphaA = Math.acos(Math.min(1, db / da)); // tip pressure angle
  const s = pitchToothThickness(p);
  const sa = da * (s / d + inv(alphaT) - inv(alphaA)); // 端面齿顶厚
  const zMin = (2 * (p.haStar - p.x)) / Math.sin(alphaT) ** 2; // 不根切
  const epsBeta = p.beta === 0 ? 0 : (p.b * Math.abs(Math.sin(p.beta))) / (Math.PI * p.mn);

  const m: GearMetrics = {
    mt,
    alphaTdeg: (alphaT * 180) / Math.PI,
    db,
    da,
    df,
    sa,
    pointed: sa <= 0,
    saThin: sa < 0.25 * p.mn,
    zMin,
    undercut: p.z < zMin,
    epsBeta,
  };

  if (z2 && z2 >= 1) {
    // ponytail: standard install (α_w = α_t) + standard mate (x₂=0). Exact when x=0.
    const mate = derive({ ...p, z: Math.round(z2), x: 0 });
    const alphaW = alphaT;
    const alphaA2 = Math.acos(Math.min(1, mate.db / mate.da));
    m.epsAlpha =
      (p.z * (Math.tan(alphaA) - Math.tan(alphaW)) +
        Math.round(z2) * (Math.tan(alphaA2) - Math.tan(alphaW))) /
      (2 * Math.PI);
    m.epsGamma = m.epsAlpha + epsBeta;
    // Specific sliding maxima at each gear's root (ρ = curvature radius on line of action).
    const L = ((d + mate.d) / 2) * Math.sin(alphaW); // theoretical line-of-action length
    const rhoA1 = Math.sqrt((da / 2) ** 2 - (db / 2) ** 2); // this gear, tip
    const rhoA2 = Math.sqrt((mate.da / 2) ** 2 - (mate.db / 2) ** 2); // mate, tip
    const i = Math.round(z2) / p.z; // ω1/ω2
    m.slide1 = Math.abs(1 - rhoA2 / (i * (L - rhoA2))); // this gear root (B2)
    m.slide2 = Math.abs(1 - (i * rhoA1) / (L - rhoA1)); // mate gear root (B1)
    m.a = (d + mate.d) / 2; // 中心距
  }
  return m;
}

// ---- Involute tooth contour ------------------------------------------------

interface ContourOpts {
  baseR: number;
  rootR: number; // smaller radius (root for external, plug-root for internal)
  tipR: number; // larger radius
  alphaT: number;
  z: number;
  pitchHalfAngle: number; // half angular tooth thickness at pitch circle
  centerOffset: number; // angular offset of tooth 0
  pointsPerFlank: number;
}

// ponytail: circular-arc/radial root approximation, not a true trochoid.
// Upgrade to a real trochoid fillet only if a customer needs the exact root.
function toothedContour(o: ContourOpts): Point[] {
  const tau = (2 * Math.PI) / o.z;
  const phiB = o.pitchHalfAngle + inv(o.alphaT);
  const startR = Math.max(o.baseR, o.rootR);
  const halfAngleAt = (r: number) => phiB - inv(Math.acos(Math.min(1, o.baseR / r)));
  const n = Math.max(2, o.pointsPerFlank);
  const tipHalf = halfAngleAt(o.tipR);
  const pointed = tipHalf <= 0; // addendum too tall -> pointed tooth
  const pts: Point[] = [];
  const push = (r: number, ang: number) => pts.push([r * Math.cos(ang), r * Math.sin(ang)]);

  // Traverse CCW: right flank up -> tip -> left flank down -> root gap forward.
  for (let k = 0; k < o.z; k++) {
    const c = k * tau + o.centerOffset;
    const dropped = startR > o.rootR + 1e-9;
    if (dropped) push(o.rootR, c - halfAngleAt(startR)); // radial drop, right side
    for (let i = 0; i <= n; i++) {
      const r = startR + ((o.tipR - startR) * i) / n; // right flank up
      push(r, c - halfAngleAt(r));
    }
    if (pointed) {
      push(o.tipR, c);
    } else {
      for (let i = 1; i < 3; i++) push(o.tipR, c - tipHalf + (2 * tipHalf * i) / 3); // tip arc
    }
    for (let i = 0; i <= n; i++) {
      const r = o.tipR - ((o.tipR - startR) * i) / n; // left flank down
      push(r, c + halfAngleAt(r));
    }
    if (dropped) push(o.rootR, c + halfAngleAt(startR)); // radial drop, left side
    // root gap arc forward to next tooth's right-flank root
    const gapStart = c + halfAngleAt(startR);
    const gapEnd = (k + 1) * tau + o.centerOffset - halfAngleAt(startR);
    for (let i = 1; i < 3; i++) push(o.rootR, gapStart + ((gapEnd - gapStart) * i) / 3);
  }
  return pts;
}

/** 2D cross-section for spur/helical/internal gears (transverse plane).
 *  For internal, `points` is the toothed "plug" the worker subtracts from a rim disc. */
export function profile2D(
  p: GearParams,
  pointsPerFlank: number
): { points: Point[]; rimRadius?: number } {
  const { alphaT, d, db } = derive(p);
  const tau = (2 * Math.PI) / p.z;
  const phiP = pitchToothThickness(p) / d; // half tooth angle at pitch circle

  if (p.type === "internal") {
    // Ring tip (inner, small) and root (outer, large); plug = ring space.
    const raInt = (d - 2 * p.mn * (p.haStar - p.x)) / 2;
    const rfInt = (d + 2 * p.mn * (p.haStar + p.cStar + p.x)) / 2;
    const points = toothedContour({
      baseR: db / 2,
      rootR: raInt,
      tipR: rfInt,
      alphaT,
      z: p.z,
      pitchHalfAngle: tau / 2 - phiP, // ring space half-angle
      centerOffset: tau / 2,
      pointsPerFlank,
    });
    const rimRadius = (p.rimDiameter ?? d + 2 * p.mn * (p.haStar + p.cStar + p.x) + 4 * p.mn) / 2;
    return { points, rimRadius };
  }

  const { da, df } = derive(p);
  const points = toothedContour({
    baseR: db / 2,
    rootR: df / 2,
    tipR: da / 2,
    alphaT,
    z: p.z,
    pitchHalfAngle: phiP,
    centerOffset: 0,
    pointsPerFlank,
  });
  return { points };
}

/** Straight rack cross-section (transverse). Helical rack tilt is applied at extrude time. */
export function rackProfile(p: GearParams, teeth: number): Point[] {
  const mt = p.mn / Math.cos(p.beta);
  const pitch = Math.PI * mt;
  const ha = p.mn * p.haStar; // addendum height (above pitch line)
  const hf = p.mn * (p.haStar + p.cStar); // dedendum depth (below pitch line)
  const back = -(hf + 2 * p.mn); // rack back
  const s = pitch / 2; // pitch-line tooth thickness (= space)
  const alphaT = Math.atan(Math.tan(p.alphaN) / Math.cos(p.beta));
  const tanA = Math.tan(alphaT);
  const top: Point[] = [];
  // Build the toothed top edge, one pitch at a time. Tooth centered in each pitch.
  for (let k = 0; k < teeth; k++) {
    const x0 = k * pitch;
    const cx = x0 + pitch / 2; // tooth centre
    const topHalf = s / 2 - ha * tanA; // half top-land
    const spaceHalf = s / 2 - hf * tanA; // half space bottom
    // left space bottom -> up flank -> top land -> down flank -> right space bottom
    top.push([cx - pitch / 2 + spaceHalf, -hf]);
    top.push([cx - topHalf, ha]);
    top.push([cx + topHalf, ha]);
    top.push([cx + pitch / 2 - spaceHalf, -hf]);
  }
  const length = teeth * pitch;
  return [[0, back], ...top, [length, back]];
}
