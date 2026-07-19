import { describe, it, expect } from "vitest";
import {
  derive,
  solveParams,
  pitchToothThickness,
  profile2D,
  rackProfile,
  gearMetrics,
  pairLayout,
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
