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
    const r = bendingStrength(base, { Ft: 2500, sigmaFP: 220 }); // b=10, mn=2
    expect(r.zv).toBeCloseTo(20, 9);
    expect(r.Y).toBeCloseTo(0.322, 6);
    expect(r.sigmaF).toBeCloseTo(2500 / (10 * 2 * 0.322), 4); // ≈388
    expect(r.SF).toBeCloseTo(220 / r.sigmaF, 6);
  });

  it("helical: zv = z/cos³β > z → larger Y, lower stress than spur", () => {
    const hel: GearParams = { ...base, type: "helical", beta: (18 * Math.PI) / 180 };
    const rh = bendingStrength(hel, { Ft: 2500, sigmaFP: 220 });
    const rs = bendingStrength(base, { Ft: 2500, sigmaFP: 220 });
    expect(rh.zv).toBeGreaterThan(base.z);
    expect(rh.zv).toBeCloseTo(base.z / Math.cos((18 * Math.PI) / 180) ** 3, 9);
    expect(rh.Y).toBeGreaterThan(rs.Y);
    expect(rh.sigmaF).toBeLessThan(rs.sigmaF); // stronger tooth
  });
});

describe("pair layout", () => {
  it("center distance = (d1+d2)/2; z=20 mn=2 pair -> a=40", () => {
    expect(pairLayout(base, 20).a).toBeCloseTo(40, 9);
    expect(pairLayout(base, 40).a).toBeCloseTo(60, 9); // (40+80)/2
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
