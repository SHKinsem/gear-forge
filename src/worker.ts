// Web Worker: initialise the OpenCASCADE WASM once, then turn gear params into
// 3D solids — returning either a preview mesh or a STEP blob. Keeping this off the
// main thread means multi-second boolean ops (internal ring, fine tier) don't freeze the UI.
import { setOC, draw, drawCircle } from "replicad";
import opencascade from "replicad-opencascadejs/src/replicad_single.js";
import wasmUrl from "replicad-opencascadejs/src/replicad_single.wasm?url";
import { profile2D, rackProfile, helixTwistDeg, type GearParams, type Point } from "./gear-math";

const TIER_POINTS: Record<string, number> = { coarse: 8, standard: 16, fine: 32 };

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

function buildShape(p: GearParams, ppf: number) {
  const twist = helixTwistDeg(p);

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
    const shape = buildShape(params, TIER_POINTS[tier] ?? 16) as {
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
