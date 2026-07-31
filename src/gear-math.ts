// Pure gear geometry & math. Zero dependencies — never imports replicad/three.
// Everything here is unit-testable; the worker turns these 2D contours into 3D solids.

export type GearType = "spur" | "helical" | "rack" | "internal" | "worm" | "wormwheel";

export interface GearParams {
  type: GearType;
  mn: number; // normal module (= axial module mx for worm pairs)
  z: number; // teeth; for worm = number of starts z1, for wormwheel = wheel teeth z2
  alphaN: number; // normal pressure angle (radians)
  beta: number; // helix angle (radians); 0 for spur
  x: number; // profile shift coefficient
  b: number; // face width (= worm length L for worms)
  haStar: number; // addendum coefficient (typ. 1)
  cStar: number; // clearance coefficient (typ. 0.25)
  rhoFP?: number; // 刀具齿根圆角系数 ρ_fP* (of mn); standard hob ≈0.38, default 0.38
  // Tip-shortening coefficient Δy, from the *pair's* angular shift (Σx≠0). Injected by
  // the caller after pairShift() solves the mesh — derive() stays a pure per-gear function
  // instead of reaching for mate data. Absent (single-gear mode) ⇒ 0 ⇒ unchanged geometry.
  dy?: number;
  rimDiameter?: number; // internal ring: outer rim diameter (optional)
  // ---- worm-pair extras (flat & optional; ignored by spur/helical/rack/internal) ----
  variant?: "za" | "zi" | "globoid"; // worm thread form
  q?: number; // worm diameter quotient, d1 = q·mx
  hand?: 1 | -1; // helix hand (1 = right)
  zMate?: number; // the *other* member's tooth count (worm→z2, wormwheel→z1)
}

export type Point = [number, number];

const inv = (a: number) => Math.tan(a) - a; // involute function

/** Inverse involute: solve inv(α)=t for α∈[0,π/2). Newton on f=tanα−α−t, f'=tan²α.
 *  Seed α₀=∛(3t) (the series inv α ≈ α³/3); converges to ~1e-14 in a handful of steps. */
export function invInverse(t: number): number {
  if (!(t > 0)) return 0;
  let a = Math.cbrt(3 * t);
  for (let i = 0; i < 40; i++) {
    const step = (Math.tan(a) - a - t) / Math.tan(a) ** 2;
    a -= step;
    if (Math.abs(step) < 1e-14) break;
  }
  return a;
}

/** Transverse-plane derived dimensions. */
export function derive(p: GearParams) {
  const mt = p.mn / Math.cos(p.beta); // transverse module
  const alphaT = Math.atan(Math.tan(p.alphaN) / Math.cos(p.beta));
  const d = mt * p.z; // pitch diameter
  const db = d * Math.cos(alphaT); // base diameter
  // Δy shortens the tip so an angular-shifted pair keeps its c*·mn tip clearance.
  const da = d + 2 * p.mn * (p.haStar + p.x - (p.dy ?? 0)); // addendum (external)
  const df = d - 2 * p.mn * (p.haStar + p.cStar - p.x); // dedendum (external; hob-cut, no Δy)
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
  a?: number; // 标准中心距 (需配对 z2)
  // ---- profile-shift extras (present whenever a mate is given) ----
  aw?: number; // 工作中心距
  alphaWtDeg?: number; // 啮合角 α_wt (°)
  sumX?: number; // Σx
  y?: number; // 中心距变动系数
  dy?: number; // 齿顶降低系数
  tipClearance?: number; // 实际顶隙 c = a_w − d_a1/2 − d_f2/2 (mm)
}

// ---- Profile-shifted external pair (变位齿轮副) ------------------------------
// Shifting both members changes the mesh: the working pressure angle α_wt opens up,
// the gears sit further apart (a_w > a), and the tips must be shortened by Δy to keep
// the standard c*·mn tip clearance. Σx=0 (standard or "recess-shifted" pair) collapses
// to α_wt = α_t, a_w = a, Δy = 0 — i.e. exactly the previous behaviour.

export interface PairShift {
  sumX: number; // Σx = x₁ + x₂
  alphaT: number; // 端面压力角 (rad)
  alphaWt: number; // 啮合角 / 工作压力角 (rad)
  a: number; // 标准中心距
  aw: number; // 工作中心距
  y: number; // 中心距变动系数 (a_w − a)/mn
  dy: number; // 齿顶降低系数 Σx − y
}

/** Solve the no-backlash mesh for a shifted external pair. The one place α_wt is
 *  computed — pairLayout, gearMetrics and the UI all read it from here. */
export function pairShift(p: GearParams, z2: number, x2: number): PairShift {
  const { mt, alphaT } = derive(p);
  const z1 = p.z;
  const zSum = z1 + Math.round(z2);
  const a = (mt * zSum) / 2;
  const sumX = p.x + x2;
  // 无侧隙啮合方程: inv(α_wt) = inv(α_t) + 2·Σx·cosβ·tanαₙ / (z₁+z₂)
  const invWt = inv(alphaT) + (2 * sumX * Math.cos(p.beta) * Math.tan(p.alphaN)) / zSum;
  const alphaWt = invInverse(invWt);
  const aw = (a * Math.cos(alphaT)) / Math.cos(alphaWt);
  const y = (aw - a) / p.mn;
  return { sumX, alphaT, alphaWt, a, aw, y, dy: sumX - y };
}

/** External-pair layout for meshing display: working centre distance, gear-2 mesh phase,
 *  and the ω2/ω1 speed ratio. x2 defaults to 0 (standard mate). */
export function pairLayout(p: GearParams, z2: number, x2 = 0) {
  const { a, aw } = pairShift(p, z2, x2);
  const tau2 = (2 * Math.PI) / z2;
  // gear 1 tooth 0 is centred at angle 0 (facing +x toward gear 2). Rotate gear 2 so
  // one of its tooth *spaces* is centred at angle π (facing gear 1 back along the line).
  // Shifting changes tooth *thickness*, never tooth-centre spacing, so the phase is
  // independent of x₁/x₂ — as is the ratio, which is pure tooth counts.
  const k = Math.round(Math.PI / tau2 - 0.5);
  const phase2 = Math.PI - (k + 0.5) * tau2;
  return { a, aw, tau2, phase2, speedRatio: p.z / z2 }; // ω2 = −ω1 · z1/z2 (opposite sense)
}

/** Engineering metrics for an external spur/helical gear.
 *  Contact ratio, specific sliding and the shift figures need a mate — pass z2 (and the
 *  mate's shift x2, default 0). The pair is solved for no-backlash mesh, so α_wt, a_w and
 *  the Δy-shortened tips are the real ones, not the standard-install approximation. */
export function gearMetrics(p: GearParams, z2?: number, x2 = 0): GearMetrics {
  const paired = !!z2 && z2 >= 1;
  const z2i = Math.round(z2 ?? 0);
  // Δy comes from the pair; solving it first means da/sa below are already shortened.
  const ps = paired ? pairShift(p, z2i, x2) : null;
  const self: GearParams = ps ? { ...p, dy: ps.dy } : p;

  const { mt, alphaT, d, db, da, df } = derive(self);
  const alphaA = Math.acos(Math.min(1, db / da)); // tip pressure angle
  const s = pitchToothThickness(p);
  const sa = da * (s / d + inv(alphaT) - inv(alphaA)); // 端面齿顶厚
  const zMin = (2 * (p.haStar - p.x)) / Math.sin(alphaT) ** 2; // 不根切 (正变位降低此值)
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

  if (ps) {
    const mate = derive({ ...p, z: z2i, x: x2, dy: ps.dy });
    const alphaW = ps.alphaWt; // real working pressure angle, shift included
    const alphaA2 = Math.acos(Math.min(1, mate.db / mate.da));
    m.epsAlpha =
      (p.z * (Math.tan(alphaA) - Math.tan(alphaW)) +
        z2i * (Math.tan(alphaA2) - Math.tan(alphaW))) /
      (2 * Math.PI);
    m.epsGamma = m.epsAlpha + epsBeta;
    // Specific sliding maxima at each gear's root (ρ = curvature radius on line of action).
    const L = ps.aw * Math.sin(alphaW); // line-of-action length at the working centre distance
    const rhoA1 = Math.sqrt((da / 2) ** 2 - (db / 2) ** 2); // this gear, tip
    const rhoA2 = Math.sqrt((mate.da / 2) ** 2 - (mate.db / 2) ** 2); // mate, tip
    const i = z2i / p.z; // ω1/ω2
    m.slide1 = Math.abs(1 - rhoA2 / (i * (L - rhoA2))); // this gear root (B2)
    m.slide2 = Math.abs(1 - (i * rhoA1) / (L - rhoA1)); // mate gear root (B1)
    m.a = ps.a; // 标准中心距
    m.aw = ps.aw;
    m.alphaWtDeg = (ps.alphaWt * 180) / Math.PI;
    m.sumX = ps.sumX;
    m.y = ps.y;
    m.dy = ps.dy;
    // Actual tip clearance on the gear-1-tip / gear-2-root flank; Δy is what keeps this at c*·mn.
    m.tipClearance = ps.aw - da / 2 - mate.df / 2;
  }
  return m;
}

// ---- Tooth-root bending strength (齿根弯曲强度) ------------------------------
// Two methods. ISO 6336-3 / DIN 3990-3 (default) builds the real root geometry from the
// rack-cutter generation, so the profile shift x affects the result. Lewis (below) is the
// older table estimate kept for comparison — it keys on tooth count alone and therefore
// cannot see x at all.

// Lewis form factor Y (module-based, 20° full-depth involute), keyed by tooth
// number. Linearly interpolated between rows; clamped past both ends. Rack
// (z→∞) tends to ≈0.485. NOTE: the table bakes in x=0 — see bendingStrength().
const LEWIS_Y: [number, number][] = [
  [12, 0.245], [14, 0.277], [16, 0.296], [18, 0.309], [20, 0.322], [25, 0.34],
  [30, 0.358], [40, 0.389], [50, 0.408], [60, 0.421], [80, 0.446], [100, 0.46],
  [150, 0.472], [300, 0.48], [1000, 0.485],
];

/** Lewis form factor Y for a (virtual) tooth number, linearly interpolated. */
export function lewisFormFactor(zv: number): number {
  const first = LEWIS_Y[0];
  const last = LEWIS_Y[LEWIS_Y.length - 1];
  if (zv <= first[0]) return first[1];
  if (zv >= last[0]) return last[1];
  for (let i = 1; i < LEWIS_Y.length; i++) {
    const [z0, y0] = LEWIS_Y[i - 1];
    const [z1, y1] = LEWIS_Y[i];
    if (zv <= z1) return y0 + ((y1 - y0) * (zv - z0)) / (z1 - z0);
  }
  return last[1];
}

export interface BendingInput {
  Ft: number; // 切向力 N (UI 已由扭矩 T 或 功率+转速 换算)
  sigmaFP: number; // 许用弯曲应力 σ_FP (MPa)
  method?: BendingMethod; // 默认 "iso"
}

export type BendingMethod = "iso" | "lewis";

export interface BendingResult {
  method: BendingMethod;
  zv: number; // 当量齿数 (Lewis: z/cos³β; ISO: 虚拟直齿轮齿数 z_n)
  Y: number; // 有效齿形项 (Lewis: Y; ISO: Y_Fa·Y_Sa)
  sigmaF: number; // 齿根弯曲应力 σ_F (MPa)
  SF: number; // 安全系数 = σ_FP / σ_F
  // ---- ISO-only detail (undefined for Lewis) ----
  YFa?: number; // 齿形系数 Y_Fa (载荷作用于齿顶)
  YSa?: number; // 应力修正系数 Y_Sa
  sFn?: number; // 危险截面齿根法向弦厚 (mm)
  hFa?: number; // 弯矩臂 (mm)
  rhoF?: number; // 齿根过渡曲线曲率半径 (mm)
  qs?: number; // 缺口参数 s_Fn/(2ρ_F)
  converged?: boolean; // θ 迭代是否收敛
}

// ---- ISO 6336-3 / DIN 3990-3 tooth form factor (30° tangent method) ---------
// Unlike the Lewis table, this derives the ACTUAL root geometry from the rack-cutter
// generation, so the profile shift x enters directly: positive x thickens the root
// (s_Fn up → Y_Fa down → lower stress), negative x thins it. That is the whole reason
// this path exists — a z-keyed table structurally cannot express shift.
//
// Validated against the published DIN 3990 charts (α=20°, h_fP*=1.25, ρ_fP*=0.38):
// z=20 x=0 → Y_Fa 2.800 / Y_Sa 1.553 (charts ≈2.8 / ≈1.55); z=30 → 2.529 (≈2.6).
// Tip-load variant (Y_Fa/Y_Sa) is used rather than the outer-single-contact-point one
// (Y_F/Y_S) so a single gear with no mate can still be checked — it's the conservative
// choice, and it keeps single and pair mode on the same formula.

export interface IsoFormFactors {
  zn: number; // 虚拟直齿轮齿数
  sFn: number; // 齿根法向弦厚 (×mn)
  hFa: number; // 弯矩臂 (×mn)
  rhoF: number; // 齿根圆角半径 (×mn)
  qs: number; // 缺口参数
  YFa: number;
  YSa: number;
  theta: number; // 30° 切线辅助角 θ (rad)
  converged: boolean;
}

/** Tooth form factor Y_Fa and stress correction Y_Sa per the 30° tangent construction.
 *  All lengths are returned normalised by mn (multiply by p.mn for mm). */
export function isoFormFactors(p: GearParams): IsoFormFactors {
  const aN = p.alphaN;
  const hfStar = p.haStar + p.cStar; // 齿根高系数 h_fP* (= ha* + c*)
  const rhoFP = p.rhoFP ?? 0.38; // 刀具齿根圆角系数
  // Virtual spur gear: helical gears are checked on their normal-section equivalent.
  const betaB = Math.asin(Math.sin(p.beta) * Math.cos(aN)); // base helix angle
  const zn = p.z / (Math.cos(betaB) ** 2 * Math.cos(p.beta));

  // Rack-generated root geometry. E/G/H are the standard auxiliaries; θ solves a
  // transcendental equation by fixed-point iteration (seeded at π/6 = 30°).
  const E = Math.PI / 4 - hfStar * Math.tan(aN) - ((1 - Math.sin(aN)) * rhoFP) / Math.cos(aN);
  const G = rhoFP - hfStar + p.x;
  const H = (2 / zn) * (Math.PI / 2 - E) - Math.PI / 3;
  let theta = Math.PI / 6;
  let converged = false;
  for (let i = 0; i < 200; i++) {
    const next = ((2 * G) / zn) * Math.tan(theta) - H;
    if (!Number.isFinite(next)) break;
    if (Math.abs(next - theta) < 1e-13) { theta = next; converged = true; break; }
    theta = next;
  }

  const sFn = zn * Math.sin(Math.PI / 3 - theta) + Math.sqrt(3) * (G / Math.cos(theta) - rhoFP);
  const rhoF = rhoFP + (2 * G * G) / (Math.cos(theta) * (zn * Math.cos(theta) ** 2 - 2 * G));

  // Load applied at the tooth tip of the virtual spur gear. Δy shortens the tip, which
  // shortens the moment arm too, so read the tip from derive() rather than recomputing.
  const { d, da } = derive(p);
  const dan = zn + (da - d) / p.mn; // virtual tip diameter, in mn units
  const aAn = Math.acos(Math.min(1, (zn * Math.cos(aN)) / dan));
  const gammaA = (0.5 * Math.PI + 2 * p.x * Math.tan(aN)) / zn + inv(aN) - inv(aAn);
  const aFan = aAn - gammaA; // load-application angle at the tip
  const hFa =
    0.5 *
    ((Math.cos(gammaA) - Math.sin(gammaA) * Math.tan(aFan)) * dan -
      zn * Math.cos(Math.PI / 3 - theta) -
      G / Math.cos(theta) +
      rhoFP);

  const YFa = (6 * hFa * Math.cos(aFan)) / (sFn ** 2 * Math.cos(aN));
  // Y_Sa: notch sensitivity. L = s_Fn/h_Fa, q_s = s_Fn/(2ρ_F). Valid for 1 ≤ q_s < 8.
  const L = sFn / hFa;
  const qs = sFn / (2 * rhoF);
  // qs**fractional is NaN for negative qs, which a diverged θ can produce (e.g. x≥3 gives
  // ρ_F<0). A NaN Y_Sa would surface as S_F=Infinity — a broken value that reads as a
  // pass — so refuse it: flag not-converged and leave the factors non-finite for the
  // caller to report. Never let the geometry silently invent a safe-looking answer.
  const valid = converged && rhoF > 0 && qs > 0 && sFn > 0 && hFa > 0;
  const YSa = valid ? (1.2 + 0.13 * L) * qs ** (1 / (1.21 + 2.3 / L)) : NaN;
  return { zn, sFn, hFa, rhoF, qs, YFa, YSa, theta, converged: valid };
}

/** Tooth-root bending stress & safety factor. b, mn in mm → σ in MPa.
 *  method "iso" (default): σ_F = Ft/(b·mn) · Y_Fa · Y_Sa — real root geometry, so the
 *  profile shift x changes the result. method "lewis": σ_F = Ft/(b·mn·Y) — the older
 *  table-based estimate, kept for comparison; it is blind to x by construction. */
export function bendingStrength(p: GearParams, inp: BendingInput): BendingResult {
  const method = inp.method ?? "iso";
  if (method === "lewis") {
    const zv = p.z / Math.cos(p.beta) ** 3; // virtual tooth count (spur: β=0 → z)
    const Y = lewisFormFactor(zv);
    const sigmaF = inp.Ft / (p.b * p.mn * Y); // N / mm² = MPa
    return { method, zv, Y, sigmaF, SF: sigmaF > 0 ? inp.sigmaFP / sigmaF : Infinity };
  }
  const f = isoFormFactors(p);
  const Y = f.YFa * f.YSa;
  const sigmaF = (inp.Ft / (p.b * p.mn)) * Y;
  // A non-finite σ_F means the geometry is outside the method's range (see isoFormFactors).
  // Report S_F as NaN rather than the Infinity that `σ_FP/NaN` guards would let through —
  // the UI shows "超出适用范围" instead of a safety factor that doesn't exist.
  const SF = Number.isFinite(sigmaF) ? (sigmaF > 0 ? inp.sigmaFP / sigmaF : Infinity) : NaN;
  return {
    method,
    zv: f.zn,
    Y,
    sigmaF,
    SF,
    YFa: f.YFa,
    YSa: f.YSa,
    sFn: f.sFn * p.mn,
    hFa: f.hFa * p.mn,
    rhoF: f.rhoF * p.mn,
    qs: f.qs,
    converged: f.converged,
  };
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

// ---- Worm pair (蜗杆副) -----------------------------------------------------
// A worm is a helicoid, so slicing it perpendicular to its axis gives congruent
// transverse sections that differ only by a screw rotation. We loft those sections
// in the worker — exact for ZA/ZI, and the globoid variant just shifts each section's
// radial band outward along the enveloping arc to get the hourglass waist.

const wormStarts = (p: GearParams) => (p.type === "worm" ? Math.round(p.z) : Math.round(p.zMate ?? 1));
const wheelTeeth = (p: GearParams) => (p.type === "worm" ? Math.round(p.zMate ?? 40) : Math.round(p.z));

/** Worm-pair derived dimensions (works for either member). */
export function wormDerive(p: GearParams) {
  const mx = p.mn; // axial module
  const q = p.q ?? 10; // diameter quotient
  const z1 = wormStarts(p);
  const z2 = wheelTeeth(p);
  const d1 = q * mx; // worm reference diameter
  const lead = Math.PI * mx * z1; // axial lead of the helix
  const gamma = Math.atan(z1 / q); // lead angle = atan(lead / (π·d1))
  const da1 = d1 + 2 * p.haStar * mx;
  const df1 = d1 - 2 * (p.haStar + p.cStar) * mx;
  const d2 = mx * z2; // wheel pitch diameter
  const a = (d1 + d2) / 2; // center distance
  return { mx, q, z1, z2, d1, da1, df1, gamma, lead, d2, a };
}

/** One transverse section of the worm at axial station `stationZ` (0..b), plus the
 *  screw rotation to apply before lofting. z1 threads; flank per `variant`. */
export function wormSection(p: GearParams, stationZ: number, ppf: number): { points: Point[]; rot: number } {
  const { z1, d1, da1, df1, lead, d2, a } = wormDerive(p);
  const hand = p.hand ?? 1;
  const variant = p.variant ?? "za";
  const rRef = d1 / 2;

  // globoid: shift the whole radial band outward by the enveloping-arc offset (throat at center).
  let delta = 0;
  if (variant === "globoid") {
    const u = stationZ - p.b / 2; // axial offset from throat
    const Rp = d2 / 2;
    const uc = Math.min(Math.abs(u), Rp * 0.999); // worm length can't exceed wheel Ø
    delta = a - Math.sqrt(Rp * Rp - uc * uc) - rRef;
  }
  const tipR = da1 / 2 + delta;
  const rootR = df1 / 2 + delta;

  const alpha = p.alphaN;
  const halfRef = Math.PI / (2 * z1); // half thread thickness at reference (thickness = space)
  let startR = rootR;
  let halfAngleAt: (r: number) => number;
  if (variant === "zi") {
    // ponytail: transverse flank as involute of base circle rb=rRef·cosα — first-order ZI,
    // not the exact involute helicoid. Visibly involute-curved; good for print scale.
    const rb = rRef * Math.cos(alpha);
    startR = Math.max(rb, rootR);
    const invR = (r: number) => { const c = Math.min(1, rb / r); return Math.tan(Math.acos(c)) - Math.acos(c); };
    const inv0 = invR(rRef);
    halfAngleAt = (r) => halfRef - (invR(Math.max(r, rb)) - inv0);
  } else {
    // ponytail: ZA / globoid flank = Archimedean spiral (θ linear in r), straight in axial section.
    const k = (2 * Math.PI * Math.tan(alpha)) / lead;
    halfAngleAt = (r) => halfRef - k * (r - rRef);
  }

  const pts: Point[] = [];
  const push = (r: number, ang: number) => pts.push([r * Math.cos(ang), r * Math.sin(ang)]);
  const tau = (2 * Math.PI) / z1;
  const n = Math.max(2, ppf);
  const tipHalf = Math.max(0, halfAngleAt(tipR));
  const rootHalf = halfAngleAt(startR);
  const dropped = startR > rootR + 1e-9;

  for (let j = 0; j < z1; j++) {
    const c = j * tau;
    if (dropped) push(rootR, c - rootHalf); // radial drop to root, right side
    for (let i = 0; i <= n; i++) { const r = startR + ((tipR - startR) * i) / n; push(r, c - halfAngleAt(r)); }
    if (tipHalf <= 1e-6) push(tipR, c);
    else for (let i = 1; i < 3; i++) push(tipR, c - tipHalf + (2 * tipHalf * i) / 3);
    for (let i = 0; i <= n; i++) { const r = tipR - ((tipR - startR) * i) / n; push(r, c + halfAngleAt(r)); }
    if (dropped) push(rootR, c + rootHalf);
    const gapStart = c + rootHalf, gapEnd = (j + 1) * tau - rootHalf;
    for (let i = 1; i < 3; i++) push(rootR, gapStart + ((gapEnd - gapStart) * i) / 3);
  }
  return { points: pts, rot: (2 * Math.PI * hand * stationZ) / lead };
}

/** Crossed-axis layout for the worm-wheel pair. speedRatio = z1/z2 (wheel is slow). */
export function wormWheelLayout(p: GearParams, z2: number) {
  const { z1, a } = wormDerive({ ...p, type: "worm", zMate: z2 });
  return { a, speedRatio: z1 / z2, phase: 0 };
}

/** Worm-drive metrics: lead angle, ratio, self-locking flag, rough efficiency. */
export function wormMetrics(p: GearParams, z2: number) {
  const { z1, d1, d2, gamma, lead, a } = wormDerive({ ...p, type: "worm", zMate: z2 });
  const rho = Math.atan(0.1); // ponytail: fixed friction coefficient f≈0.1 (~5.7°); good enough for a warning
  const eta = Math.tan(gamma) / Math.tan(gamma + rho);
  return { gamma, lead, d1, d2, a, i: z2 / z1, selfLocking: gamma < rho, eta };
}
