# GearForge · 在线齿轮生成器

Browser-side gear modeler. Generates spur / helical / rack / internal-ring gears
and exports **true B-rep STEP** — no backend. Live 3D preview via three.js;
CAD kernel is OpenCASCADE compiled to WASM ([replicad](https://replicad.xyz)).

## Dev
```bash
npm install
npm run dev     # http://localhost:5173
npm test        # gear-math unit tests
npm run build   # -> dist/
```

## How it works
- `src/gear-math.ts` — pure geometry: transverse conversions, the `{mₙ,z,d,β}`
  linkage solver, and the involute tooth contour. Fully unit-tested.
- `src/worker.ts` — Web Worker; turns contours into 3D solids and STEP blobs
  off the main thread (OCCT boolean ops can block seconds).
- `src/main.ts` — UI, three.js preview, debounced rebuilds.

Precision tier = involute points per flank (8 / 16 / 32): more points → smoother
flank, larger STEP.

Deployed to GitHub Pages via `.github/workflows/deploy.yml`.
