// Web Worker: initialise the OpenCASCADE WASM once, then turn gear params into
// 3D solids — returning either a preview mesh or a STEP blob. Keeping this off the
// main thread means multi-second boolean ops (internal ring, fine tier) don't freeze the UI.
import { setOC, draw, drawCircle } from "replicad";
import opencascade from "replicad-opencascadejs/src/replicad_single.js";
import wasmUrl from "replicad-opencascadejs/src/replicad_single.wasm?url";
import {
  profile2D, rackProfile, helixTwistDeg, wormDerive, wormSection,
  type GearParams, type Point,
} from "./gear-math";

const TIER_POINTS: Record<string, number> = { coarse: 8, standard: 16, fine: 32 };
// Loft stations PER HELIX TURN — a worm twists `b/lead` turns, so station count scales with that.
const TIER_PER_TURN: Record<string, number> = { coarse: 16, standard: 28, fine: 44 };

type V3 = [number, number, number];
// Minimal view of a replicad Shape3D — just the transforms/booleans this worker chains.
interface Solid {
  translateZ(d: number): Solid;
  translate(v: V3): Solid;
  rotate(angle: number, origin?: V3, dir?: V3): Solid;
  cut(tool: Solid): Solid;
  clone(): Solid;
}

let ready: Promise<void> | null = null;
function init() {
  if (!ready) {
    ready = (opencascade as (o: object) => Promise<unknown>)({ locateFile: () => wasmUrl }).then(
      (oc) => {
        setOC(oc as never);
      }
    );
  }
  return ready;
}

function polyline(points: Point[]) {
  // ponytail: straight segments through the sampled involute, not a fitted B-spline.
  // More tier points => smoother flank + bigger STEP, same effect the spec wanted, far more robust.
  let pen = draw(points[0]);
  for (let i = 1; i < points.length; i++) pen = pen.lineTo(points[i]);
  return pen.close();
}

// Stations needed = turns × per-turn resolution, so the twist is finely sampled at any length.
function wormStations(p: GearParams, tier: string): number {
  const { lead } = wormDerive(p);
  const turns = p.b / lead;
  const perTurn = TIER_PER_TURN[tier] ?? 28;
  return Math.max(12, Math.min(600, Math.round(turns * perTurn)));
}

// Worm = loft through N transverse sections, each pre-rotated by its screw angle. `ruled: false`
// fits a SMOOTH B-spline surface through the sections (a real helicoid), not the flat triangular
// facets `ruled: true` chords between them. globoid's hourglass comes from wormSection scaling radii.
function buildWorm(p: GearParams, ppf: number, stations: number): Solid {
  const sketches = [];
  for (let i = 0; i <= stations; i++) {
    const z = (p.b * i) / stations;
    const { points, rot } = wormSection(p, z, ppf);
    const c = Math.cos(rot), s = Math.sin(rot);
    const rotated = points.map(([x, y]) => [x * c - y * s, x * s + y * c] as Point);
    sketches.push(polyline(rotated).sketchOnPlane("XY", z));
  }
  return (sketches[0] as { loftWith(o: unknown, cfg: unknown): Solid }).loftWith(sketches.slice(1), {
    ruled: false,
  });
}

// Worm wheel, cylindrical (non-enveloping) type: a helical gear whose helix angle is the worm's
// lead angle γ, hand-matched. ponytail: no throat cut — subtracting a torus can only *remove* the
// teeth the worm engages (that region IS the throat), it can't shape teeth onto a concave surface;
// real enveloping teeth need hobbing (see buildHobbedWheel, disabled — too slow). A cylindrical
// worm wheel is a standard light-load / printed type and meshes with the worm as-is.
function buildWormWheel(p: GearParams, ppf: number): Solid {
  const { gamma } = wormDerive(p);
  const hand = p.hand ?? 1;
  const hp: GearParams = { ...p, type: "helical", beta: gamma };
  const { points } = profile2D(hp, ppf);
  const twist = helixTwistDeg(hp) * hand;
  const sk = polyline(points).sketchOnPlane("XY");
  const wheel = (twist ? sk.extrude(p.b, { twistAngle: twist }) : sk.extrude(p.b)) as Solid;
  return wheel.translateZ(-p.b / 2); // center on z=0 so it lines up with the worm in pair mode
}

// Simulated hobbing: roll a worm solid past a blank and subtract each snapshot, carving true
// enveloped flanks. DISABLED (HOB=false) — browser OCC took >90s for 16 cuts of a lofted helicoid
// and didn't converge, well past the "tens of seconds" the design assumed, and the enveloping
// refinement is below FDM/SLA print resolution anyway. Flip HOB to experiment (drop K / stations
// first). The cylindrical wheel is the shipped path for every tier.
const HOB = false;
function buildHobbedWheel(p: GearParams, ppf: number): Solid {
  const { a, z1, z2 } = wormDerive(p);
  const da2 = p.mn * z2 + 2 * p.haStar * p.mn;
  let blank = (drawCircle(da2 / 2).sketchOnPlane("XY").extrude(p.b) as Solid).translateZ(-p.b / 2);

  const wormZ = buildWorm(p, ppf, wormStations(p, "coarse")) as Solid;
  const deg = (r: number) => (r * 180) / Math.PI;
  const K = 16, span = (Math.PI / z1) * 1.4; // sweep ≈ 1.4 wheel pitches of worm rotation
  for (let k = 0; k <= K; k++) {
    const phiW = -span + (2 * span * k) / K; // worm rotation
    const phiWheel = (phiW * z1) / z2; // meshed wheel rotation
    const tool = wormZ
      .clone()
      .rotate(deg(phiW), [0, 0, 0], [0, 0, 1]) // spin about worm's own axis
      .rotate(90, [0, 0, 0], [1, 0, 0]) // lay worm along wheel-frame Y
      .translate([a, 0, 0]) // out to the center distance
      .rotate(deg(-phiWheel), [0, 0, 0], [0, 0, 1]); // into the counter-rolled wheel frame
    blank = blank.cut(tool);
  }
  return blank;
}

function buildShape(p: GearParams, ppf: number, tier: string) {
  const twist = helixTwistDeg(p);

  if (p.type === "worm") return buildWorm(p, ppf, wormStations(p, tier));
  if (p.type === "wormwheel") {
    if (HOB && tier === "fine") { try { return buildHobbedWheel(p, ppf); } catch { /* fall through */ } }
    return buildWormWheel(p, ppf); // finer tiers just add teeth points (ppf) for a smoother flank
  }

  if (p.type === "rack") {
    const sketch = polyline(rackProfile(p, p.z)).sketchOnPlane("XY");
    // ponytail: helical rack via a tilted extrusion direction (simple shear), good enough for preview/print.
    const dir: Point | [number, number, number] = p.beta ? [Math.tan(p.beta), 0, 1] : [0, 0, 1];
    return sketch.extrude(p.b, { extrusionDirection: dir as [number, number, number] });
  }

  const { points, rimRadius } = profile2D(p, ppf);
  const toothed = () => {
    const s = polyline(points).sketchOnPlane("XY");
    return twist ? s.extrude(p.b, { twistAngle: twist }) : s.extrude(p.b);
  };

  if (p.type === "internal") {
    const plug = toothed();
    const rim = drawCircle(rimRadius!).sketchOnPlane("XY").extrude(p.b);
    return (rim as { cut(s: unknown): unknown }).cut(plug); // rim disc − toothed plug = ring
  }
  return toothed(); // spur / helical
}

type Req = { id: number; kind: "preview" | "step"; params: GearParams; tier: string };

self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, kind, params, tier } = e.data;
  try {
    await init();
    const shape = buildShape(params, TIER_POINTS[tier] ?? 16, tier) as {
      mesh(c: { tolerance: number; angularTolerance: number }): {
        vertices: number[];
        triangles: number[];
        normals: number[];
      };
      blobSTEP(): Blob;
    };
    if (kind === "step") {
      const blob = shape.blobSTEP();
      self.postMessage({ id, kind, blob });
    } else {
      const { vertices, triangles, normals } = shape.mesh({ tolerance: 0.05, angularTolerance: 20 });
      self.postMessage({ id, kind, vertices, triangles, normals });
    }
  } catch (err) {
    self.postMessage({ id, kind, error: (err as Error).message ?? String(err) });
  }
};
