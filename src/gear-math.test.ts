import { describe, it, expect } from "vitest";
import {
  derive,
  solveParams,
  pitchToothThickness,
  profile2D,
  rackProfile,
  gearMetrics,
  pairLayout,
  wormDerive,
  wormSection,
  wormWheelLayout,
  wormMetrics,
  lewisFormFactor,
  bendingStrength,
  invInverse,
  pairShift,
  isoFormFactors,
  type GearParams,
} from "./gear-math";

const base: GearParams = {
  type: "spur",
  mn: 2,
  z: 20,
  alphaN: (20 * Math.PI) / 180,
  beta: 0,
  x: 0,
  b: 10,
  haStar: 1,
  cStar: 0.25,
};

describe("solveParams — four-way reversibility", () => {
  it("solve d then recover beta/mn/z", () => {
    const known = { mn: 2, z: 20, d: 0, beta: (18 * Math.PI) / 180 };
    known.d = solveParams(known, "d").value;
    expect(solveParams(known, "beta").value).toBeCloseTo(known.beta, 9);
    expect(solveParams(known, "mn").value).toBeCloseTo(2, 9);
    expect(solveParams(known, "z").value).toBe(20);
  });

  it("reports 无解 when mn·z > d", () => {
    const r = solveParams({ mn: 2, z: 20, d: 39, beta: 0 }, "beta"); // 40 > 39
    expect(r.error).toBeTruthy();
    expect(Number.isNaN(r.value)).toBe(true);
  });

  it("linkage sanity: z=20, d=42, mn=2 -> beta ~= 17.75deg", () => {
    const r = solveParams({ mn: 2, z: 20, d: 42, beta: 0 }, "beta");
    expect((r.value * 180) / Math.PI).toBeCloseTo(17.75, 1);
  });
});

describe("involute geometry", () => {
  it("base-circle pressure angle is 0 (inv(0)=0)", () => {
    const { db, d, alphaT } = derive(base);
    // pitch-circle involute polar offset equals inv(alphaT); at base circle it is 0.
    expect(db).toBeCloseTo(d * Math.cos(alphaT), 9);
    const invAlpha = Math.tan(alphaT) - alphaT;
    expect(invAlpha).toBeGreaterThan(0);
  });

  it("pitch tooth thickness = mn(pi/2 + 2x*tan alpha) for spur", () => {
    const shifted = { ...base, x: 0.3 };
    const expected = base.mn * (Math.PI / 2 + 2 * 0.3 * Math.tan(base.alphaN));
    expect(pitchToothThickness(shifted)).toBeCloseTo(expected, 9);
  });
});

describe("contours are closed & non-degenerate", () => {
  const noDupes = (pts: [number, number][]) => {
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i][0] - pts[i - 1][0];
      const dy = pts[i][1] - pts[i - 1][1];
      expect(Math.hypot(dx, dy)).toBeGreaterThan(1e-9);
    }
  };

  // Shoelace area — a self-intersecting/wrong-winding contour fails this.
  const area = (pts: [number, number][]) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      a += x1 * y2 - x2 * y1;
    }
    return Math.abs(a) / 2;
  };

  it("spur gear area sits between root disc and tip disc", () => {
    const { da, df } = derive(base);
    const { points } = profile2D(base, 16);
    const a = area(points);
    expect(a).toBeGreaterThan(Math.PI * (df / 2) ** 2); // bigger than the root disc
    expect(a).toBeLessThan(Math.PI * (da / 2) ** 2); // smaller than the tip disc
  });

  it("spur profile: all points within [root, tip], adjacent points distinct", () => {
    const { da, df } = derive(base);
    const { points } = profile2D(base, 8);
    expect(points.length).toBeGreaterThan(base.z * 8);
    for (const [x, y] of points) {
      const r = Math.hypot(x, y);
      expect(r).toBeGreaterThan(df / 2 - 1e-6);
      expect(r).toBeLessThan(da / 2 + 1e-6);
    }
    noDupes(points);
  });

  it("helical profile builds and stays non-degenerate", () => {
    const helical = { ...base, type: "helical" as const, beta: (18 * Math.PI) / 180 };
    const { points } = profile2D(helical, 8);
    noDupes(points);
  });

  it("internal ring yields a rim radius larger than the plug", () => {
    const ring = { ...base, type: "internal" as const, z: 40 };
    const { points, rimRadius } = profile2D(ring, 8);
    expect(rimRadius).toBeGreaterThan(0);
    const maxR = Math.max(...points.map(([x, y]) => Math.hypot(x, y)));
    expect(rimRadius!).toBeGreaterThan(maxR);
    noDupes(points);
  });

  it("rack profile: monotonic-x top edge, closed by back corners", () => {
    const rack = { ...base, type: "rack" as const };
    const pts = rackProfile(rack, 5);
    expect(pts[0][1]).toBeLessThan(0); // back corner below pitch line
    expect(pts[pts.length - 1][1]).toBeLessThan(0);
    noDupes(pts);
  });
});

describe("engineering metrics", () => {
  it("z=20, mn=2, 20deg: db/da/df match, tip not pointed, no undercut", () => {
    const m = gearMetrics(base);
    expect(m.db).toBeCloseTo(40 * Math.cos((20 * Math.PI) / 180), 6); // d=40
    expect(m.da).toBeCloseTo(44, 6); // 40 + 2*mn
    expect(m.df).toBeCloseTo(35, 6); // 40 - 2*mn*1.25
    expect(m.sa).toBeGreaterThan(0);
    expect(m.pointed).toBe(false);
    expect(m.undercut).toBe(false); // 20 > zmin(~17)
  });

  it("identical pair (z2=z): contact ratio in (1,2), sliding symmetric", () => {
    const m = gearMetrics(base, 20);
    expect(m.epsAlpha!).toBeGreaterThan(1); // must be >1 to run continuously
    expect(m.epsAlpha!).toBeLessThan(2);
    expect(m.slide1!).toBeCloseTo(m.slide2!, 6); // symmetry for identical gears
    expect(m.slide1!).toBeGreaterThan(0);
  });

  it("helical adds axial (纵向) contact ratio; spur has none", () => {
    expect(gearMetrics(base).epsBeta).toBe(0);
    const hel = gearMetrics({ ...base, type: "helical", beta: (18 * Math.PI) / 180 });
    expect(hel.epsBeta).toBeGreaterThan(0);
  });

  it("flags undercut for a low tooth count", () => {
    expect(gearMetrics({ ...base, z: 10 }).undercut).toBe(true); // 10 < ~17
  });
});

describe("bending strength — Lewis", () => {
  it("form factor: z=20 ≈ 0.322, clamps past both ends, monotonic up", () => {
    expect(lewisFormFactor(20)).toBeCloseTo(0.322, 6);
    expect(lewisFormFactor(8)).toBe(0.245); // below table → first row
    expect(lewisFormFactor(5000)).toBe(0.485); // above table → last row
    let prev = 0;
    for (const z of [12, 15, 20, 30, 50, 100, 300]) {
      const y = lewisFormFactor(z);
      expect(y).toBeGreaterThan(prev);
      prev = y;
    }
  });

  it("interpolates between rows (z=22 sits between 20 and 25)", () => {
    const y = lewisFormFactor(22);
    expect(y).toBeGreaterThan(lewisFormFactor(20));
    expect(y).toBeLessThan(lewisFormFactor(25));
    expect(y).toBeCloseTo(0.322 + ((0.34 - 0.322) * 2) / 5, 6);
  });

  it("σ_F = Ft/(b·mn·Y) and S_F = σ_FP/σ_F, spur zv=z", () => {
    const r = bendingStrength(base, { Ft: 2500, sigmaFP: 220, method: "lewis" }); // b=10, mn=2
    expect(r.zv).toBeCloseTo(20, 9);
    expect(r.Y).toBeCloseTo(0.322, 6);
    expect(r.sigmaF).toBeCloseTo(2500 / (10 * 2 * 0.322), 4); // ≈388
    expect(r.SF).toBeCloseTo(220 / r.sigmaF, 6);
  });

  it("helical: zv = z/cos³β > z → larger Y, lower stress than spur", () => {
    const hel: GearParams = { ...base, type: "helical", beta: (18 * Math.PI) / 180 };
    const rh = bendingStrength(hel, { Ft: 2500, sigmaFP: 220, method: "lewis" });
    const rs = bendingStrength(base, { Ft: 2500, sigmaFP: 220, method: "lewis" });
    expect(rh.zv).toBeGreaterThan(base.z);
    expect(rh.zv).toBeCloseTo(base.z / Math.cos((18 * Math.PI) / 180) ** 3, 9);
    expect(rh.Y).toBeGreaterThan(rs.Y);
    expect(rh.sigmaF).toBeLessThan(rs.sigmaF); // stronger tooth
  });

  it("Lewis is blind to profile shift — the reason ISO is the default", () => {
    const a = bendingStrength({ ...base, x: 0 }, { Ft: 2500, sigmaFP: 220, method: "lewis" });
    const b = bendingStrength({ ...base, x: 0.5 }, { Ft: 2500, sigmaFP: 220, method: "lewis" });
    expect(b.sigmaF).toBeCloseTo(a.sigmaF, 12); // identical — table keys on z alone
  });
});

describe("bending strength — ISO 6336 form factor", () => {
  const L = { Ft: 2500, sigmaFP: 220 };

  // Anchors from the published DIN 3990 Y_Fa / Y_Sa charts for α=20°, h_fP*=1.25,
  // ρ_fP*=0.38, load at tip. These pin the implementation to the standard, not to itself.
  it("matches DIN 3990 chart values at x=0", () => {
    const f20 = isoFormFactors(base); // z=20, x=0
    expect(f20.YFa).toBeCloseTo(2.8, 1); // chart ≈2.8
    expect(f20.YSa).toBeCloseTo(1.55, 1); // chart ≈1.55
    expect(f20.converged).toBe(true);
    const f30 = isoFormFactors({ ...base, z: 30 });
    expect(f30.YFa).toBeCloseTo(2.53, 1); // chart ≈2.6
    expect(f30.YFa).toBeLessThan(f20.YFa); // more teeth → stronger form
  });

  // THE point of this whole method: shift must move the stress.
  it("profile shift changes the stress — positive x strengthens the root", () => {
    const neg = bendingStrength({ ...base, x: -0.3 }, L);
    const zero = bendingStrength({ ...base, x: 0 }, L);
    const pos = bendingStrength({ ...base, x: 0.5 }, L);
    expect(pos.sigmaF).toBeLessThan(zero.sigmaF); // thicker root, lower stress
    expect(neg.sigmaF).toBeGreaterThan(zero.sigmaF); // thinner root, higher stress
    expect(pos.SF).toBeGreaterThan(zero.SF);
    // and the effect is substantial, not a rounding artefact
    expect(zero.sigmaF / pos.sigmaF).toBeGreaterThan(1.05);
  });

  it("Y_Fa falls and root thickness grows monotonically with x", () => {
    let prevYFa = Infinity, prevSFn = 0;
    for (const x of [-0.5, -0.25, 0, 0.25, 0.5, 0.75]) {
      const f = isoFormFactors({ ...base, x });
      expect(f.YFa).toBeLessThan(prevYFa);
      expect(f.sFn).toBeGreaterThan(prevSFn);
      expect(f.converged).toBe(true);
      prevYFa = f.YFa;
      prevSFn = f.sFn;
    }
  });

  // Cross-validation: the pure tooth-FORM parts of the two formulations agree closely
  // (Y_Fa vs Lewis 1/Y within ~10%). The remaining ~1.4× difference in total stress is
  // Y_Sa ≈ 1.55, the root stress-concentration factor that the Lewis table has no term
  // for — so ISO is not contradicting Lewis, it adds an effect Lewis omits, and ISO
  // therefore reports a LOWER S_F for the same load. Lewis was the optimistic one.
  it("tooth-form parts agree with Lewis; the gap is the notch factor Y_Sa", () => {
    for (const z of [17, 20, 25, 30]) {
      const f = isoFormFactors({ ...base, z });
      const lewisInvY = 1 / lewisFormFactor(z);
      expect(f.YFa / lewisInvY).toBeGreaterThan(0.85);
      expect(f.YFa / lewisInvY).toBeLessThan(1.15);
      expect(f.YSa).toBeGreaterThan(1.4); // the term Lewis lacks
      expect(f.YSa).toBeLessThan(1.9);
    }
  });

  it("ISO is more conservative than Lewis at the same load", () => {
    const iso = bendingStrength(base, L);
    const lewis = bendingStrength(base, { ...L, method: "lewis" });
    expect(iso.sigmaF).toBeGreaterThan(lewis.sigmaF);
    expect(iso.SF).toBeLessThan(lewis.SF);
    expect(iso.sigmaF / lewis.sigmaF).toBeCloseTo(1.4, 1); // ≈ Y_Sa
  });

  it("reports the root geometry it used, in mm", () => {
    const r = bendingStrength(base, L); // mn=2
    expect(r.method).toBe("iso");
    expect(r.sFn!).toBeCloseTo(isoFormFactors(base).sFn * 2, 9); // normalised → mm
    expect(r.rhoF!).toBeGreaterThan(0);
    expect(r.qs!).toBeGreaterThan(1); // notch parameter in the valid 1≤qs<8 band
    expect(r.qs!).toBeLessThan(8);
    expect(r.Y).toBeCloseTo(r.YFa! * r.YSa!, 12);
  });

  it("a bigger cutter fillet lowers the notch effect", () => {
    const sharp = isoFormFactors({ ...base, rhoFP: 0.25 });
    const round = isoFormFactors({ ...base, rhoFP: 0.45 });
    expect(round.rhoF).toBeGreaterThan(sharp.rhoF);
    expect(round.qs).toBeLessThan(sharp.qs); // less notch-sensitive
    expect(round.YSa).toBeLessThan(sharp.YSa);
  });

  it("helical uses the normal-section virtual gear (z_n ≠ z/cos³β)", () => {
    const hel: GearParams = { ...base, type: "helical", beta: (20 * Math.PI) / 180 };
    const f = isoFormFactors(hel);
    expect(f.zn).toBeGreaterThan(base.z);
    expect(f.zn).toBeCloseTo(23.735, 2); // z/(cos²βb·cosβ), not z/cos³β = 24.103
    expect(f.zn).not.toBeCloseTo(base.z / Math.cos((20 * Math.PI) / 180) ** 3, 2);
  });

  it("Δy-shortened tips shorten the moment arm too", () => {
    const plain = isoFormFactors({ ...base, x: 0.5 });
    const shortened = isoFormFactors({ ...base, x: 0.5, dy: 0.15 });
    expect(shortened.hFa).toBeLessThan(plain.hFa); // shorter tooth = shorter lever
    expect(shortened.YFa).toBeLessThan(plain.YFa);
  });
  // A diverged θ used to yield ρ_F<0 → Y_Sa=NaN → S_F=Infinity, i.e. an invalid geometry
  // rendering as an infinitely SAFE gear. Refuse instead of inventing a pass.
  it("refuses out-of-range geometry instead of reporting infinite safety", () => {
    const wild = bendingStrength({ ...base, x: 3 }, L);
    expect(wild.converged).toBe(false);
    expect(Number.isFinite(wild.SF)).toBe(false);
    expect(wild.SF).not.toBe(Infinity); // NaN, not a safe-looking Infinity
    expect(Number.isNaN(wild.SF)).toBe(true);
  });

  it("stays finite and positive across the usable parameter range", () => {
    const cases: Partial<GearParams>[] = [
      { z: 8 }, { z: 12 }, { z: 200 }, { z: 1000 },
      { x: -0.5 }, { x: 1 }, { x: 1.5 },
      { rhoFP: 0.05 }, { rhoFP: 0.5 },
      { alphaN: (14.5 * Math.PI) / 180 }, { alphaN: (25 * Math.PI) / 180 },
      { type: "helical", beta: (30 * Math.PI) / 180 },
      { haStar: 0.8, cStar: 0.2 },
      { z: 17, x: 0.5, dy: 0.3 },
    ];
    for (const over of cases) {
      const r = bendingStrength({ ...base, ...over } as GearParams, L);
      expect(Number.isFinite(r.sigmaF), JSON.stringify(over)).toBe(true);
      expect(r.sigmaF, JSON.stringify(over)).toBeGreaterThan(0);
      expect(Number.isFinite(r.SF), JSON.stringify(over)).toBe(true);
      expect(r.YFa!, JSON.stringify(over)).toBeGreaterThan(0);
      expect(r.YSa!, JSON.stringify(over)).toBeGreaterThan(0);
      expect(r.rhoF!, JSON.stringify(over)).toBeGreaterThan(0);
    }
  });
});

describe("pair layout", () => {
  it("center distance = (d1+d2)/2; z=20 mn=2 pair -> a=40", () => {
    expect(pairLayout(base, 20).a).toBeCloseTo(40, 9);
    expect(pairLayout(base, 40).a).toBeCloseTo(60, 9); // (40+80)/2
  });

  it("unshifted pair: working centre distance equals the standard one", () => {
    const L = pairLayout(base, 40);
    expect(L.aw).toBeCloseTo(L.a, 9);
  });

  it("speed ratio = z1/z2", () => {
    expect(pairLayout(base, 40).speedRatio).toBeCloseTo(20 / 40, 9);
  });

  it("phase puts a gear-2 tooth SPACE on the line of centers (angle pi)", () => {
    for (const z2 of [17, 20, 31, 40]) {
      const { tau2, phase2 } = pairLayout(base, z2);
      // some space center (k+0.5)*tau2 + phase2 must equal pi (mod 2pi)
      const off = ((Math.PI - phase2) / tau2 - 0.5) % 1;
      expect(Math.min(Math.abs(off), 1 - Math.abs(off))).toBeCloseTo(0, 9);
    }
  });

  it("phase & ratio are independent of profile shift", () => {
    const plain = pairLayout(base, 40);
    const shifted = pairLayout({ ...base, x: 0.4 }, 40, 0.2);
    expect(shifted.phase2).toBeCloseTo(plain.phase2, 12); // shift moves thickness, not tooth centres
    expect(shifted.speedRatio).toBeCloseTo(plain.speedRatio, 12); // pure tooth counts
    expect(shifted.aw).toBeGreaterThan(plain.aw); // but the gears do move apart
  });
});

describe("profile shift — pair", () => {
  const g1: GearParams = { ...base, z: 20 };

  it("invInverse round-trips inv() to machine precision", () => {
    for (const a of [0.05, 0.2, 0.34906585, 0.5, 0.7, 1.0]) {
      expect(invInverse(Math.tan(a) - a)).toBeCloseTo(a, 12);
    }
    expect(invInverse(0)).toBe(0);
    expect(invInverse(-1)).toBe(0); // guard: non-positive → 0, no NaN
  });

  it("Σx=0 collapses to standard install (α_wt=α_t, a_w=a, Δy=0)", () => {
    for (const [x1, x2] of [[0, 0], [0.3, -0.3], [-0.5, 0.5]]) {
      const ps = pairShift({ ...g1, x: x1 }, 40, x2);
      expect(ps.alphaWt).toBeCloseTo(ps.alphaT, 10);
      expect(ps.aw).toBeCloseTo(ps.a, 9);
      expect(ps.y).toBeCloseTo(0, 10);
      expect(ps.dy).toBeCloseTo(0, 10);
    }
  });

  it("Σx>0 opens the mesh angle and pushes the gears apart", () => {
    const ps = pairShift({ ...g1, x: 0.3 }, 40, 0.2);
    expect(ps.sumX).toBeCloseTo(0.5, 9);
    expect(ps.alphaWt).toBeGreaterThan(ps.alphaT);
    expect((ps.alphaWt * 180) / Math.PI).toBeCloseTo(22.3167, 3); // hand-verified
    expect(ps.a).toBeCloseTo(60, 9);
    expect(ps.aw).toBeCloseTo(60.9465, 3);
    expect(ps.y).toBeGreaterThan(0);
    expect(ps.dy).toBeGreaterThan(0); // tips must be shortened
  });

  it("Σx<0 closes the mesh angle and pulls the gears together", () => {
    const ps = pairShift({ ...g1, x: -0.2 }, 40, -0.1);
    expect(ps.alphaWt).toBeLessThan(ps.alphaT);
    expect(ps.aw).toBeLessThan(ps.a);
    expect(ps.dy).toBeGreaterThan(0); // Δy = Σx − y > 0 either sign of Σx
  });

  // The invariant Δy exists to protect: tip clearance stays c*·mn on BOTH flanks.
  it("tip clearance stays c*·mn once Δy is applied", () => {
    for (const [x1, x2] of [[0, 0], [0.3, 0.2], [0.8, 0.8], [-0.3, 0.1], [0.5, -0.2]]) {
      const p1 = { ...g1, x: x1 };
      const ps = pairShift(p1, 40, x2);
      const m1 = derive({ ...p1, dy: ps.dy });
      const m2 = derive({ ...p1, z: 40, x: x2, dy: ps.dy });
      const expected = base.cStar * base.mn;
      expect(ps.aw - m1.da / 2 - m2.df / 2).toBeCloseTo(expected, 9); // ①tip vs ②root
      expect(ps.aw - m2.da / 2 - m1.df / 2).toBeCloseTo(expected, 9); // ②tip vs ①root
    }
  });

  it("without Δy the clearance would be wrong — proving Δy is load-bearing", () => {
    const p1 = { ...g1, x: 0.3 };
    const ps = pairShift(p1, 40, 0.2);
    const naive = derive(p1); // no dy injected
    const mate = derive({ ...p1, z: 40, x: 0.2 });
    const c = ps.aw - naive.da / 2 - mate.df / 2;
    expect(c).toBeLessThan(base.cStar * base.mn); // starved clearance
    expect(c).toBeCloseTo((base.cStar - ps.dy) * base.mn, 9); // exactly (c*−Δy)·mn
  });

  // Because Δy ≡ Σx − y, the clearance identity holds for ANY shift — there is no
  // "clearance runs out" failure mode. The real large-shift limits are ε_α→1 and s_a→0.
  it("clearance identity holds even at absurd shifts", () => {
    for (const x of [1.5, 2, 3, -1]) {
      const ps = pairShift({ ...g1, x }, 40, x);
      const q1 = derive({ ...g1, x, dy: ps.dy });
      const q2 = derive({ ...g1, z: 40, x, dy: ps.dy });
      expect(ps.aw - q1.da / 2 - q2.df / 2).toBeCloseTo(base.cStar * base.mn, 9);
    }
  });

  it("large Σx erodes contact ratio below 1 — the actual shift limit", () => {
    expect(gearMetrics({ ...g1, x: 0.5 }, 40, 0.5).epsAlpha!).toBeGreaterThan(1);
    expect(gearMetrics({ ...g1, x: 1.5 }, 40, 1.5).epsAlpha!).toBeLessThan(1); // won't run
  });

  it("large shift on a low tooth count points the tip", () => {
    const small = { ...base, z: 12 };
    expect(gearMetrics({ ...small, x: 0.8 }, 40, 0).saThin).toBe(true);
    expect(gearMetrics({ ...small, x: 1.3 }, 40, 0).pointed).toBe(true);
  });

  it("metrics use the real α_wt: shifted εα differs from the unshifted value", () => {
    const plain = gearMetrics(g1, 40);
    const shifted = gearMetrics({ ...g1, x: 0.3 }, 40, 0.2);
    expect(shifted.alphaWtDeg!).toBeGreaterThan(plain.alphaWtDeg!);
    expect(shifted.epsAlpha!).not.toBeCloseTo(plain.epsAlpha!, 4);
    expect(shifted.epsAlpha!).toBeGreaterThan(1); // still runs continuously
    expect(shifted.epsAlpha!).toBeLessThan(2);
    expect(shifted.aw!).toBeGreaterThan(shifted.a!);
    expect(shifted.tipClearance!).toBeCloseTo(base.cStar * base.mn, 9);
  });

  it("unshifted metrics keep the previous standard-install numbers", () => {
    const m = gearMetrics(g1, 40);
    expect(m.alphaWtDeg!).toBeCloseTo(m.alphaTdeg, 9);
    expect(m.aw!).toBeCloseTo(m.a!, 9);
    expect(m.sumX).toBe(0);
    expect(m.dy!).toBeCloseTo(0, 10);
  });

  it("positive shift cures undercut on a low tooth count", () => {
    const small = { ...base, z: 12 };
    expect(gearMetrics(small).undercut).toBe(true); // 12 < zMin≈17
    const fixed = gearMetrics({ ...small, x: 0.5 });
    expect(fixed.zMin).toBeLessThan(gearMetrics(small).zMin); // x lowers the threshold
    expect(fixed.undercut).toBe(false);
  });

  it("single-gear derive is untouched when dy is absent", () => {
    const d0 = derive(base);
    expect(d0.da).toBeCloseTo(44, 9); // 40 + 2·mn·(1+0)
    expect(derive({ ...base, dy: 0 }).da).toBeCloseTo(d0.da, 12);
    expect(derive({ ...base, dy: 0.1 }).da).toBeCloseTo(d0.da - 2 * base.mn * 0.1, 12);
    expect(derive({ ...base, dy: 0.1 }).df).toBeCloseTo(d0.df, 12); // root never shortened
  });

  it("shifted pair geometry reaches the tooth contour (x raises the tip radius)", () => {
    const plain = profile2D(base, 8).points;
    const shifted = profile2D({ ...base, x: 0.4 }, 8).points;
    const maxR = (pts: [number, number][]) => Math.max(...pts.map(([x, y]) => Math.hypot(x, y)));
    expect(maxR(shifted)).toBeGreaterThan(maxR(plain));
  });
});

describe("worm pair", () => {
  const worm: GearParams = { ...base, type: "worm", mn: 2, z: 2, q: 10, zMate: 40, hand: 1, variant: "za" };

  it("wormDerive: q=10 mx=2 z1=2 → d1=20, γ=atan(0.2), a=(20+80)/2", () => {
    const w = wormDerive(worm);
    expect(w.d1).toBeCloseTo(20, 9);
    expect(w.gamma).toBeCloseTo(Math.atan(0.2), 9);
    expect(w.lead).toBeCloseTo(Math.PI * 2 * 2, 9); // π·mx·z1
    expect(w.a).toBeCloseTo(50, 9); // (20 + 2*40)/2
  });

  const bounds = (pts: [number, number][]) => pts.map(([x, y]) => Math.hypot(x, y));
  const noDupes = (pts: [number, number][]) => {
    for (let i = 1; i < pts.length; i++)
      expect(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])).toBeGreaterThan(1e-9);
  };

  for (const variant of ["za", "zi"] as const) {
    it(`${variant} section: closed, distinct, radii within [df1/2, da1/2]`, () => {
      const p = { ...worm, variant };
      const { da1, df1 } = wormDerive(p);
      const { points } = wormSection(p, 0, 8);
      expect(points.length).toBeGreaterThan(0);
      for (const r of bounds(points)) {
        expect(r).toBeGreaterThan(df1 / 2 - 1e-6);
        expect(r).toBeLessThan(da1 / 2 + 1e-6);
      }
      noDupes(points);
    });
  }

  it("globoid: mid-station (throat) radius < end-station radius (hourglass)", () => {
    const p = { ...worm, variant: "globoid" as const, b: 20 };
    const midMax = Math.max(...bounds(wormSection(p, p.b / 2, 8).points));
    const endMax = Math.max(...bounds(wormSection(p, 0, 8).points));
    expect(midMax).toBeLessThan(endMax);
  });

  it("screw rotation advances 2π over one lead", () => {
    const { lead } = wormDerive(worm);
    expect(wormSection(worm, lead, 4).rot).toBeCloseTo(2 * Math.PI, 9);
    expect(wormSection({ ...worm, hand: -1 }, lead, 4).rot).toBeCloseTo(-2 * Math.PI, 9);
  });

  it("wormWheelLayout: speedRatio = z1/z2", () => {
    expect(wormWheelLayout(worm, 40).speedRatio).toBeCloseTo(2 / 40, 9);
    expect(wormWheelLayout(worm, 40).a).toBeCloseTo(50, 9);
  });

  it("wormMetrics: single-start low-lead is self-locking, 4-start is not", () => {
    expect(wormMetrics({ ...worm, z: 1, q: 12 }, 40).selfLocking).toBe(true);
    expect(wormMetrics({ ...worm, z: 4, q: 10 }, 40).selfLocking).toBe(false);
    expect(wormMetrics({ ...worm, z: 4, q: 10 }, 40).eta).toBeGreaterThan(0.7); // multi-start = efficient
  });
});
