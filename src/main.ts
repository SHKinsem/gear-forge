import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  solveParams, gearMetrics, pairLayout, wormMetrics, wormWheelLayout, wormDerive,
  derive, bendingStrength, pairShift, profile2D, rackProfile,
  type GearParams, type GearType, type SolveFor, type BendingMethod,
} from "./gear-math";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const DEG = Math.PI / 180;

// ---- three.js scene --------------------------------------------------------
const main = document.querySelector("main")!;
const renderer = (() => {
  try { return new THREE.WebGLRenderer({ antialias: true }); }
  catch {
    const canvas = document.createElement("canvas");
    canvas.hidden = true;
    return { domElement: canvas, setPixelRatio(_pixelRatio: number) {}, setSize(_w: number, _h: number) {}, render(_scene: THREE.Scene, _camera: THREE.Camera) {} };
  }
})();
const webgl = renderer instanceof THREE.WebGLRenderer;
main.classList.toggle("has-cross-section", !webgl);
const section2d = $("section-2d");
renderer.setPixelRatio(devicePixelRatio);
main.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1712);
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
camera.position.set(60, 45, 80);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xf0ead9, 0x111f18, 1.1));
const key = new THREE.DirectionalLight(0xffffff, 1.2);
key.position.set(50, 80, 40);
scene.add(key);
// A gear owns its mesh + material + params + identity. Picking needs a mesh→params
// map, so the loose meshes become Gear instances; each clones its own material so
// selection highlight (emissive) never bleeds onto the other gear.
type Load = { T: number; Ft: number; sigmaFP: number; method: BendingMethod };

class Gear {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  params: GearParams | null = null;
  constructor(readonly slot: 1 | 2, readonly badge: string, color: number, private recenter: boolean) {
    this.material = new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.35 });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.userData.gear = this;
  }
  setParams(p: GearParams) { this.params = p; }
  setGeometry(vertices: number[], triangles: number[], normals: number[]) {
    const g = buildGeometry(vertices, triangles, normals, this.recenter);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }
  worldAnchor(v: THREE.Vector3) { return this.mesh.getWorldPosition(v); }
  setSelected(on: boolean) { this.material.emissive.setHex(on ? (document.documentElement.dataset.gearStyle === "tenny" ? 0x373737 : 0x8a6b1f) : 0x000000); }
  cardTitle(): string {
    const t = this.params ? TYPE_CN[this.params.type] : "齿轮";
    return this.badge ? `${this.badge} ${t}` : t;
  }
  // Identity + core params + S_F (spur/helical only — no Lewis check for worm/rack/internal).
  cardBody(load: Load): string {
    const p = this.params;
    if (!p) return "";
    const worm = isWorm(p.type);
    let h = pcRow(worm ? "mₓ" : "mₙ", fmt(p.mn));
    h += pcRow("z", String(p.z));
    if (worm) {
      const w = wormDerive(p);
      h += pcRow("d", fmt(p.type === "worm" ? w.d1 : w.d2) + " mm");
      if (p.type === "worm") h += pcRow("γ", fmt((w.gamma * 180) / Math.PI) + "°");
    } else if (p.type !== "rack") {
      h += pcRow("d", fmt(derive(p).d) + " mm");
      if (p.type === "helical") h += pcRow("β", fmt((p.beta * 180) / Math.PI) + "°");
      // each gear owns its shift — showing it here is how you tell ① from ② at a glance
      if (p.x !== 0) h += pcRow("x", fmt(p.x));
    }
    h += pcRow("b", fmt(p.b) + " mm");
    if ((p.type === "spur" || p.type === "helical") && Number.isFinite(load.Ft)) {
      const b = bendingStrength(p, { Ft: load.Ft, sigmaFP: load.sigmaFP, method: load.method });
      h += Number.isFinite(b.SF)
        ? pcRow("S_F", fmt(b.SF), sfClass(b.SF))
        : pcRow("S_F", "超范围", "bad"); // ISO geometry out of range — don't fake a number
    }
    return h;
  }
}

// trim trailing zeros: 2 → "2", 40 → "40", 0.567 → "0.567"
const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(3));
const pcRow = (k: string, v: string, cls = "") =>
  `<div class="pc-r"><span class="pc-k">${k}</span><span class="pc-v ${cls}">${v}</span></div>`;
const sfClass = (sf: number) => (sf < 1.25 ? "bad" : sf < 1.5 ? "warn" : "ok"); // matches metrics hi()

// pair mode: two gears in a group (group carries the same -90° x tilt as single)
let mode: "single" | "pair" = "single";
const pairGroup = new THREE.Group();
pairGroup.rotation.x = -Math.PI / 2;
pairGroup.visible = false;
scene.add(pairGroup);

// single-mode gear (recentered, added straight to the scene with the -90° tilt)
const singleGear = new Gear(1, "", 0x5e8fa8, true);
singleGear.mesh.rotation.x = -Math.PI / 2;
scene.add(singleGear.mesh);

// pair-mode gears: pinion in the wormHolder, wheel in the group.
// wormHolder tilts slot-1 90° so a worm's axis crosses the wheel axis (worm drive);
// for spur/helical pairs the holder stays flat and slot-1 behaves as before.
const pinionGear = new Gear(1, "①", 0x5e8fa8, false);
const wheelGear = new Gear(2, "②", 0xdcbb55, false);
const wormHolder = new THREE.Group();
wormHolder.add(pinionGear.mesh);
pairGroup.add(wormHolder, wheelGear.mesh);
// Presentation-only theme: recolor the existing scene without replacing geometry or camera.
function applyPreviewStyle() {
  const quiet = document.documentElement.dataset.gearStyle === "tenny";
  (scene.background as THREE.Color).setHex(quiet ? 0x171717 : 0x0d1712);
  singleGear.material.color.setHex(quiet ? 0xadb2b6 : 0x5e8fa8);
  pinionGear.material.color.setHex(quiet ? 0xadb2b6 : 0x5e8fa8);
  wheelGear.material.color.setHex(quiet ? 0x707477 : 0xdcbb55);
}
document.addEventListener("gear-style-change", applyPreviewStyle);
applyPreviewStyle();
let pair = { phase2: 0, speedRatio: 1 };
let theta = 0, playing = true, speed = 1, last = performance.now();
let reframe = false; // dolly camera to fit the pair on the next layout

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- camera framing --------------------------------------------------------
// Fit the visible gear(s) in view along a chosen direction. Without a direction
// it keeps the current orbit angle (a pure "zoom to fit"). Single mode has no
// other recovery path, so a wild scale jump (Ø200 ring → Ø8 pinion) auto-fits.
const _box = new THREE.Box3();
const _sphere = new THREE.Sphere();
const _dir = new THREE.Vector3();
let lastFitRadius = 0; // baseline for single-mode auto-fit threshold

// standard view directions (camera sits along dir, looking back at the target)
const ISO = new THREE.Vector3(0.7, 0.55, 0.9);
const TOP = new THREE.Vector3(0, 1, 0.0001); // tiny z so OrbitControls keeps an up-vector
const FRONT = new THREE.Vector3(0, 0, 1);

function visibleGearMeshes(): THREE.Mesh[] {
  return (mode === "single" ? [singleGear.mesh] : [pinionGear.mesh, wheelGear.mesh])
    .filter((m) => m.visible && (m.geometry.attributes.position?.count ?? 0) > 0);
}

function contentSphere(): THREE.Sphere | null {
  scene.updateMatrixWorld(true);
  _box.makeEmpty();
  const meshes = visibleGearMeshes();
  if (!meshes.length) return null;
  for (const m of meshes) _box.expandByObject(m);
  if (_box.isEmpty()) return null;
  return _box.getBoundingSphere(_sphere);
}

function fitView(dir?: THREE.Vector3) {
  const s = contentSphere();
  if (!s) return;
  const r = Math.max(s.radius, 1);
  const dist = (r / Math.sin((camera.fov * DEG) / 2)) * 1.2; // pad so it isn't edge-to-edge
  if (dir) _dir.copy(dir).normalize();
  else {
    _dir.copy(camera.position).sub(controls.target);
    if (_dir.lengthSq() < 1e-6) _dir.set(0.7, 0.55, 0.9);
    _dir.normalize();
  }
  camera.position.copy(s.center).addScaledVector(_dir, dist);
  controls.target.copy(s.center);
  camera.near = Math.max(0.1, dist - r * 4);
  camera.far = dist + r * 6;
  camera.updateProjectionMatrix();
  controls.update();
  lastFitRadius = r;
}

// Called after a single-mode preview lands: reframe only when the model's scale
// changed enough that the old framing would leave it tiny or clipped.
function maybeAutoFitSingle() {
  if (mode !== "single") return;
  const s = contentSphere();
  if (!s) return;
  const r = Math.max(s.radius, 1);
  const ratio = lastFitRadius === 0 ? Infinity : Math.max(r / lastFitRadius, lastFitRadius / r);
  if (ratio > 1.4) fitView();
}

function resize() {
  const w = main.clientWidth, h = main.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(main);
resize();
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  const dt = (now - last) / 1000;
  last = now;
  if (mode === "pair" && playing) {
    theta += speed * dt;
    pinionGear.mesh.rotation.z = theta;
    wheelGear.mesh.rotation.z = pair.phase2 - theta * pair.speedRatio; // opposite sense
  } else if (mode === "single" && !reduceMotion && !selected) {
    // ambient slow spin so a single gear reads as a 3D object, not a flat render.
    // Pauses while a gear is selected (steady view for reading the spec card).
    singleGear.mesh.rotation.z += 0.35 * dt;
  }
  controls.update();
  updateCard();
  if (webgl) renderer.render(scene, camera);
}
requestAnimationFrame(loop);

function buildGeometry(vertices: number[], triangles: number[], normals: number[], recenter: boolean) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setIndex(triangles);
  g.computeBoundingSphere();
  if (recenter) {
    const c = g.boundingSphere!.center.clone();
    g.translate(-c.x, -c.y, -c.z);
  }
  return g;
}

// Route worker geometry to the right gear (single = recentered; pair = on-axis).
function applyGeometry(slot: 1 | 2, vertices: number[], triangles: number[], normals: number[]) {
  const g = mode === "single" ? singleGear : slot === 1 ? pinionGear : wheelGear;
  g.setGeometry(vertices, triangles, normals);
}

// ---- worker ----------------------------------------------------------------
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
let reqId = 0;
let previewGen = 0; // bumped every rebuild; stale previews are dropped
let outstanding = 0; // in-flight builds (drives the busy bar / download button)
let stepDone = 0, stepTotal = 0; // STEP export progress across a (possibly 2-file) batch
type Job = { slot: 1 | 2; gen: number; kind: "preview" | "step"; z: number };
const jobs = new Map<number, Job>();
const overlay = $("overlay");
const status = $("status") as HTMLDivElement;
const dlBtn = $("download") as HTMLButtonElement;
const bar = $("bar") as HTMLDivElement;
const busy = (on: boolean) => bar.classList.toggle("on", on);

function post(job: Job, params: GearParams) {
  const id = ++reqId;
  jobs.set(id, job);
  outstanding++;
  busy(true);
  worker.postMessage({ id, kind: job.kind, params, tier: tier() });
}

worker.onmessage = (e: MessageEvent) => {
  const m = e.data;
  const job = jobs.get(m.id);
  jobs.delete(m.id);
  outstanding = Math.max(0, outstanding - 1);
  if (outstanding === 0) busy(false);
  overlay.classList.add("hide");

  if (m.error) {
    setStatus(m.error, true);
    if (job?.kind === "step" && outstanding === 0) dlBtn.disabled = false;
    return;
  }
  if (m.kind === "preview") {
    if (!job || job.gen !== previewGen) return; // ignore stale
    applyGeometry(job.slot, m.vertices, m.triangles, m.normals);
    if (reframe) { fitView(ISO); reframe = false; } // pair/mode-switch: frame once geometry exists
    else maybeAutoFitSingle(); // single-mode scale jump recovery
    setStatus("");
    if (webgl) showPickHintOnce(); // first geometry on screen → nudge that gears are clickable
  } else {
    let name: string;
    if (isWorm(curType)) {
      const variant = sel("variant");
      const asWorm = curType === "worm" && job?.slot !== 2; // pair slot-2 = wheel
      name = asWorm ? `worm_${variant}_z1x${job?.z}.step` : `wormwheel_z${job?.z}.step`;
    } else if (mode === "pair") {
      name = `gear_pair_${job?.slot === 1 ? "pinion" : "wheel"}_z${job?.z}.step`;
    } else {
      name = `gear_${curType}_z${job?.z}.step`;
    }
    const url = URL.createObjectURL(m.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    stepDone++;
    if (outstanding === 0) dlBtn.disabled = false;
    setStatus(stepTotal > 1 ? `已导出 ${stepDone}/${stepTotal} · ${name}` : `已导出 ${name}`);
  }
};

function setStatus(msg: string, err = false) {
  status.textContent = msg;
  status.classList.toggle("err", err);
}

// ---- params + linkage solver ----------------------------------------------
const num = (id: string) => parseFloat(($(id) as HTMLInputElement).value);
let curType: GearType = "spur";

const sel = (id: string) => ($(id) as HTMLSelectElement).value;

function readParams(): GearParams {
  const isHelical = curType === "helical";
  const worm = isWorm(curType);
  return {
    type: curType,
    mn: num("mn"),
    // worm: z = starts z1; wormwheel/others: z = tooth count
    z: worm ? (curType === "worm" ? Math.round(num("z1")) : Math.round(num("z"))) : Math.round(num("z")),
    alphaN: num("alphaN") * DEG,
    beta: isHelical ? num("beta") * DEG : 0,
    x: curType === "rack" || worm ? 0 : num("x"), // rack/worm have no shift input
    b: num("b"),
    haStar: num("haStar"),
    cStar: num("cStar"),
    rhoFP: num("rhofp"),
    rimDiameter: curType === "internal" ? num("rim") : undefined,
    variant: worm ? (sel("variant") as GearParams["variant"]) : undefined,
    q: worm ? num("q") : undefined,
    hand: worm ? (parseInt(sel("hand")) as 1 | -1) : undefined,
    // worm: mate = wheel teeth (z2 field); wormwheel: mate = starts z1
    zMate: worm ? (curType === "worm" ? Math.round(num("z2")) : Math.round(num("z1"))) : undefined,
  };
}

/** Gear ②'s shift coefficient. Only external spur/helical pairs support it. */
const readX2 = () => (shiftablePair() ? num("x2") : 0);
// A shifted pair needs two external involute cylindrical gears — worm drives and
// rack/internal keep x=0 (their mesh equations aren't the ones pairShift solves).
const shiftablePair = () => mode === "pair" && (curType === "spur" || curType === "helical");

/** Both members of a spur/helical pair, with the pair's Δy injected so preview, STEP
 *  and the metrics panel all use the same tip-shortened geometry. */
function pairParams(): { p1: GearParams; p2: GearParams; ps: ReturnType<typeof pairShift> } {
  const base = readParams();
  const z2 = Math.round(num("z2"));
  const x2 = readX2();
  const ps = pairShift(base, z2, x2);
  return {
    p1: { ...base, dy: ps.dy },
    p2: { ...base, z: z2, x: x2, dy: ps.dy, beta: -base.beta },
    ps,
  };
}

// Apply the linkage solver: fill the solved-for field (read-only) from the other three.
function applySolve(): boolean {
  const solveFor = ($("solveFor") as HTMLSelectElement).value as SolveFor | "none";
  const fields: SolveFor[] = ["beta", "d", "mn", "z"];
  for (const f of fields) markReadonly(f, false);
  clearSolveError();
  if (solveFor === "none" || curType === "rack") return true;

  const eff = curType === "helical" ? num("beta") * DEG : 0; // β only applies to helical
  const known = { mn: num("mn"), z: Math.round(num("z")), d: num("d"), beta: eff };
  const r = solveParams(known, solveFor);
  if (r.error) { showSolveError(r.error, solveFor); return false; }
  const el = $(solveFor) as HTMLInputElement;
  el.value = solveFor === "beta" ? (r.value / DEG).toFixed(3)
    : solveFor === "z" ? String(r.value)
    : r.value.toFixed(3);
  markReadonly(solveFor, true);
  return true;
}

// Solver errors are shown twice: inline right under the solve-for control (near
// its cause) with the culprit inputs flagged, and in the bottom status line.
const solveErrEl = $("solve-err");
// which raw inputs feed each solve target — flag them all so the fix is obvious
const SOLVE_INPUTS: Record<SolveFor, string[]> = {
  beta: ["mn", "z", "d"], d: ["mn", "z"], mn: ["d", "z"], z: ["d", "mn"],
};
function showSolveError(msg: string, solveFor: SolveFor) {
  setStatus(msg, true);
  solveErrEl.textContent = msg;
  solveErrEl.classList.remove("hide");
  for (const id of SOLVE_INPUTS[solveFor]) $(id).classList.add("bad");
}
function clearSolveError() {
  solveErrEl.classList.add("hide");
  for (const id of ["mn", "z", "d", "beta"]) $(id).classList.remove("bad");
}

function markReadonly(field: SolveFor, ro: boolean) {
  const el = document.getElementById(field) as HTMLInputElement | null;
  if (el) el.readOnly = ro;
}

// ---- viewport DRO readout --------------------------------------------------
const hudEl = $("hud") as HTMLDivElement;
const TYPE_CN: Record<GearType, string> = {
  spur: "正齿", helical: "斜齿", rack: "齿条", internal: "内齿", worm: "蜗杆", wormwheel: "蜗轮",
};
const isWorm = (t: GearType) => t === "worm" || t === "wormwheel";
const hudRow = (k: string, v: string) => `<span class="hk">${k}</span><span class="hv">${v}</span>`;

function updateHud() {
  const mn = num("mn");
  const z = Math.round(num("z"));
  if (isWorm(curType)) {
    const p = readParams();
    const z2 = curType === "worm" ? Math.round(num("z2")) : z;
    const z1 = curType === "worm" ? p.z : Math.round(num("z1"));
    const w = wormDerive(p);
    hudEl.innerHTML =
      hudRow("mₓ", String(mn)) +
      hudRow("z₁ / z₂", `${z1} / ${z2}`) +
      hudRow("γ", `${((w.gamma * 180) / Math.PI).toFixed(2)}°`) +
      hudRow("a", `${w.a.toFixed(2)} mm`);
    return;
  }
  if (mode === "pair") {
    const z2 = Math.round(num("z2"));
    const L = pairLayout(readParams(), z2, readX2());
    const shifted = Math.abs(readX2() + num("x")) > 1e-9;
    hudEl.innerHTML =
      hudRow("mₙ", String(mn)) +
      hudRow("z₁ / z₂", `${z} / ${z2}`) +
      // a_w ≠ a only when Σx ≠ 0; label it so the number is never ambiguous
      hudRow(shifted ? "a_w" : "a", `${L.aw.toFixed(2)} mm`) +
      hudRow("i", (z2 / z).toFixed(3));
  } else {
    hudEl.innerHTML =
      hudRow("类型", TYPE_CN[curType]) +
      hudRow("mₙ", String(mn)) +
      hudRow("z", String(z)) +
      (curType !== "rack" ? hudRow("d", `${num("d").toFixed(2)} mm`) : "");
  }
}

// ---- per-section derived readouts -----------------------------------------
// Each gear section shows what its own inputs derive to (d / d_a / d_f); the drive
// section shows what the *pair* derives to (a, a_w, α_wt, Δy). Pure display —
// same numbers the metrics panel uses, put where the inputs that cause them are.
const roRow = (k: string, v: string, cls = "") =>
  `<span class="rk">${k}</span><span class="rv ${cls}">${v}</span>`;
const roSep = '<span class="rsep"></span>';
const f2 = (v: number) => v.toFixed(2);

function renderReadouts() {
  const driveRo = $("drive-ro"), g1Ro = $("g1-ro"), g2Ro = $("g2-ro");
  driveRo.innerHTML = g1Ro.innerHTML = g2Ro.innerHTML = "";
  if (isWorm(curType) || curType === "rack") return; // their own metrics panel covers these

  const p = readParams();
  const { d, da, df } = derive(p);

  if (curType === "internal") {
    // An internal ring inverts tip/root: the tip is the *inner* (small) circle. Mirrors
    // the raInt/rfInt formulas profile2D builds the plug from — derive()'s external
    // da/df don't apply here, so compute them rather than print misleading numbers.
    const daInt = d - 2 * p.mn * (p.haStar - p.x);
    const dfInt = d + 2 * p.mn * (p.haStar + p.cStar + p.x);
    g1Ro.innerHTML =
      roRow("d", f2(d)) + roRow("d_a 内", f2(daInt)) + roRow("d_f 外", f2(dfInt));
    return;
  }

  if (mode === "pair") {
    const { p1, p2, ps } = pairParams();
    const m1 = derive(p1), m2 = derive(p2);
    const c = ps.aw - m1.da / 2 - m2.df / 2; // actual tip clearance (Δy keeps this at c*·mn)
    const shifted = Math.abs(ps.sumX) > 1e-9;
    driveRo.innerHTML =
      roRow("Σx", ps.sumX.toFixed(3)) +
      roRow("α_wt", f2((ps.alphaWt * 180) / Math.PI) + "°") +
      roSep +
      roRow("a 标准", f2(ps.a)) +
      roRow("a_w 工作", f2(ps.aw), shifted ? "warn" : "") +
      roRow("y", ps.y.toFixed(4)) +
      roRow("Δy 齿顶降低", ps.dy.toFixed(4)) +
      roRow("顶隙 c", f2(c) + " mm");
    g1Ro.innerHTML =
      roRow("d₁", f2(m1.d)) + roRow("d_a1", f2(m1.da)) + roRow("d_f1", f2(m1.df));
    g2Ro.innerHTML =
      roRow("d₂", f2(m2.d)) + roRow("d_a2", f2(m2.da)) + roRow("d_f2", f2(m2.df));
    return;
  }
  // single mode: only gear ① exists
  g1Ro.innerHTML = roRow("d", f2(d)) + roRow("d_a", f2(da)) + roRow("d_f", f2(df));
}

// ---- engineering metrics panel (pure math, instant, no worker) -------------
const metricsEl = $("metrics") as HTMLDivElement;

// Load = gear ①'s torque T₁ → common mesh force Ft = 2000·T₁/d₁ (shared by both gears),
// plus the allowable σ_FP. Computed once from the pinion; reused by the metrics panel and
// the pick card so both agree on the same Ft. Recomputed on every schedule().
let currentLoad: Load = { T: 0, Ft: 0, sigmaFP: 0, method: "iso" };
function computeLoad(pinion: GearParams): Load {
  const d = derive(pinion).d;
  const T = sel("loadMode") === "power"
    ? (9550 * num("power")) / Math.max(1e-9, num("rpm")) // T = 9550·P[kW]/n[rpm]
    : num("torque");
  return {
    T,
    Ft: (2000 * T) / Math.max(1e-9, d),
    sigmaFP: num("sfp"),
    method: sel("bendMethod") as BendingMethod,
  };
}

const mrow = (k: string, v: string, note = "", status = "") =>
  `<div class="m ${status}"><span class="mk">${k}</span>` +
  `<span class="mv">${v}${note ? `<i class="mn">${note}</i>` : ""}</span></div>`;

// Legend for the value colouring — appended whenever coloured metrics are shown.
const METRICS_LEGEND =
  `<div class="legend"><span><i class="lo"></i>合格</span>` +
  `<span><i class="lw"></i>注意</span><span><i class="lb"></i>超限</span></div>`;

function renderWormMetrics() {
  const p = readParams();
  const z2 = curType === "worm" ? Math.round(num("z2")) : Math.round(num("z"));
  const m = wormMetrics(p, z2);
  const { d1, da1, df1 } = wormDerive(p);
  const f = (v: number) => v.toFixed(3);
  let h = "<h4>蜗杆副 worm drive</h4>";
  h += mrow("蜗杆分度圆 d₁", f(d1) + " mm");
  h += mrow("蜗杆齿顶/根 d_a1·d_f1", `${f(da1)} · ${f(df1)}`);
  h += mrow("导程角 γ", f((m.gamma * 180) / Math.PI) + "°");
  h += mrow("导程 p_z", f(m.lead) + " mm");
  h += mrow("中心距 a", f(m.a) + " mm");
  h += mrow("传动比 i = z₂/z₁", f(m.i));
  h += mrow("估算效率 η", (m.eta * 100).toFixed(1) + "%", "f≈0.1 粗估", m.eta < 0.5 ? "warn" : "ok");
  h += mrow("自锁 self-locking", m.selfLocking ? "是" : "否", "γ<~5.7° 自锁", m.selfLocking ? "warn" : "ok");
  metricsEl.innerHTML = h + METRICS_LEGEND;
}

function renderMetrics() {
  if (isWorm(curType)) { renderWormMetrics(); return; }
  // Clean external-gear formulas only apply to spur/helical; hide otherwise.
  if (curType !== "spur" && curType !== "helical") { metricsEl.innerHTML = ""; return; }
  const p = readParams();
  const paired = mode === "pair";
  const x2 = readX2();
  const m = gearMetrics(p, paired ? Math.round(num("z2")) : undefined, x2);
  const f = (v: number) => v.toFixed(3);
  // note = recommended range; status colours the value pass(ok)/caution(warn)/fail(bad).
  const row = (k: string, v: string, note = "", status = "") =>
    `<div class="m ${status}"><span class="mk">${k}</span>` +
    `<span class="mv">${v}${note ? `<i class="mn">${note}</i>` : ""}</span></div>`;
  const hi = (v: number, warn: number, bad: number) => (v < bad ? "bad" : v < warn ? "warn" : "ok"); // higher better
  const lo = (v: number, warn: number, bad: number) => (v > bad ? "bad" : v > warn ? "warn" : "ok"); // lower better

  let h = "<h4>几何 geometry · 齿轮①</h4>";
  h += row("端面模数 mₜ", f(m.mt));
  h += row("端面压力角 αₜ", f(m.alphaTdeg) + "°");
  h += row("基圆 d_b", f(m.db));
  h += row("齿顶圆 d_a", f(m.da), m.dy ? "已减齿顶降低 Δy" : "");
  h += row("齿根圆 d_f", f(m.df));
  h += row("端面齿顶厚 s_a", m.pointed ? "变尖!" : f(m.sa), "建议 ≥0.4mₙ",
    m.pointed ? "bad" : m.saThin ? "warn" : "ok");
  h += row("不根切最少齿数", m.zMin.toFixed(1),
    m.undercut ? "当前已根切! 可增大 x" : p.x > 0 ? "正变位已降低此值" : "z 需 ≥ 此值",
    m.undercut ? "bad" : "ok");
  if (curType === "helical") h += row("纵向重合度 ε_β", f(m.epsBeta), "越大轴向越平稳");

  // ---- profile shift (变位) — pair only; the shift is a property of the mesh ----
  if (m.sumX !== undefined) {
    const cRef = p.cStar * p.mn;
    const c = m.tipClearance!;
    const angular = Math.abs(m.sumX) > 1e-9;
    h += "<h4>变位 profile shift</h4>";
    h += row("变位系数 x₁ / x₂", `${f(p.x)} / ${f(x2)}`,
      angular ? "角变位 (Σx≠0)" : "高度变位 (Σx=0)");
    h += row("变位系数和 Σx", f(m.sumX!));
    h += row("啮合角 α_wt", f(m.alphaWtDeg!) + "°", angular ? "≠ αₜ,因 Σx≠0" : "= αₜ");
    h += row("标准中心距 a", f(m.a!) + " mm");
    h += row("工作中心距 a_w", f(m.aw!) + " mm", angular ? "装配按此值" : "与 a 相同",
      angular ? "warn" : "");
    h += row("中心距变动系数 y", m.y!.toFixed(4));
    h += row("齿顶降低系数 Δy", m.dy!.toFixed(4), m.dy! > 1e-9 ? "已计入齿顶圆" : "");
    // Δy is *defined* as Σx−y, which makes c ≡ c*·mn identically — this row is a
    // build-check that Δy really reached the geometry, not a pass/fail metric.
    // The real large-shift limits are ε_α→1 (mesh continuity) and s_a→0 (pointed tip).
    h += row("实际顶隙 c", f(c) + " mm", `= c*·mₙ ${f(cRef)},由 Δy 保证`);
  }

  if (m.epsAlpha !== undefined) {
    h += "<h4>啮合 mesh · 配 z₂</h4>";
    h += row("传动比 i = z₂/z₁", f(Math.round(num("z2")) / p.z));
    h += row("端面重合度 ε_α", f(m.epsAlpha), "须 >1,建议 ≥1.2", hi(m.epsAlpha, 1.2, 1.0));
    h += row("总重合度 ε_γ", f(m.epsGamma!), "越大越平稳", hi(m.epsGamma!, 1.3, 1.0));
    h += row("①齿根最大滑动率", f(m.slide1!), "≤2 佳,可增齿/变位降低", lo(m.slide1!, 2, 4));
    h += row("②齿根最大滑动率", f(m.slide2!), "≤2 佳", lo(m.slide2!, 2, 4));
  }

  // ---- tooth-root bending strength ----------------------------------------
  const loadMode = sel("loadMode");
  const { T, Ft, sigmaFP, method } = currentLoad; // T is gear ①'s torque; Ft the common mesh force
  if (Number.isFinite(Ft) && Number.isFinite(sigmaFP)) {
    const iso = method === "iso";
    h += `<h4>齿根弯曲强度 bending · ${iso ? "ISO 6336" : "Lewis"}</h4>`;
    h += row("齿轮① 扭矩 T₁", f(T) + " N·m", loadMode === "power" ? "由 P·n 换算" : "");
    h += row("切向力 F_t", f(Ft) + " N", "啮合公共力");
    h += row("许用应力 σ_FP", f(sigmaFP) + " MPa", "两轮同材料");
    const inp = { Ft, sigmaFP, method };
    // Per-gear detail rows. ISO exposes the root geometry it derived (which is what makes
    // the shift visible); Lewis only has a table lookup to show.
    const detail = (tag: string, g: GearParams) => {
      const b = bendingStrength(g, inp);
      let s = "";
      if (iso) {
        // Out of the method's range (θ diverged / ρ_F ≤ 0). Say so instead of printing a
        // NaN or a fake S_F — an invented safety factor is worse than a blank one.
        if (b.converged === false) {
          s += row(`${tag} 几何超出适用范围`, "无法校核",
            "30° 切线法不收敛,请减小 |x| 或增大齿数", "bad");
          return s;
        }
        s += row(`${tag} 齿形系数 Y_Fa`, f(b.YFa!), `x=${f(g.x)} → 齿根厚 ${f(b.sFn!)}mm`);
        s += row(`${tag} 应力修正 Y_Sa`, f(b.YSa!), `ρ_F=${f(b.rhoF!)}mm · q_s=${f(b.qs!)}`);
        if (b.qs! < 1 || b.qs! >= 8)
          s += row(`${tag} q_s 超范围`, f(b.qs!), "Y_Sa 公式适用 1≤q_s<8,结果仅供参考", "warn");
      } else {
        s += row(`${tag} 当量齿数 z_v`, f(b.zv), curType === "helical" ? "z/cos³β" : "");
        s += row(`${tag} 齿形系数 Y`, f(b.Y), "查表值,与变位无关");
      }
      s += row(`${tag} 齿根应力 σ_F`, f(b.sigmaF) + " MPa");
      s += row(`${tag} 安全系数 S_F`, f(b.SF), "建议 ≥1.25~1.5", hi(b.SF, 1.5, 1.25));
      return s;
    };
    if (mode === "pair") {
      // Same Ft, b, mn, σ_FP. Under ISO the two gears differ by BOTH tooth count and
      // their own shift; under Lewis only by tooth count.
      const { p1, p2 } = paired && (curType === "spur" || curType === "helical")
        ? pairParams()
        : { p1: p, p2: { ...p, z: Math.round(num("z2")) } };
      h += detail(`①(z=${p1.z})`, p1);
      h += detail(`②(z=${p2.z})`, p2);
    } else {
      h += detail("", p);
    }
    if (!iso)
      h += row("提示", "Lewis 未计入变位", "正变位偏保守,负变位偏危险;建议用 ISO", "warn");
  }
  metricsEl.innerHTML = h + METRICS_LEGEND;
}

// ---- UI wiring -------------------------------------------------------------
function updateVisibility() {
  const show = (id: string, on: boolean) => ($(id).style.display = on ? "" : "none");
  const txt = (id: string, s: string) => (($(id) as HTMLElement).textContent = s);
  const pairMode = mode === "pair";
  const worm = isWorm(curType);
  // Pair = external spur/helical or a worm drive (worm + its wheel). Hide rack/internal/wheel buttons.
  show("t-rack", !pairMode);
  show("t-internal", !pairMode);
  show("t-wheel", !pairMode); // the wheel is the *driven* member, not a pair's slot-1
  ($("z-label") as HTMLElement).textContent = pairMode && !worm ? "z₁" : "z";

  // worm-specific inputs
  show("r-variant", worm);
  show("r-z1", worm);
  show("r-q", worm);
  show("r-hand", worm);
  show("r-z", !(curType === "worm")); // worm uses z₁; wormwheel/others keep the z row

  // rows that only make sense for involute cylindrical gears
  show("r-beta", curType === "helical");
  show("r-rim", !pairMode && curType === "internal");
  show("r-d", curType !== "rack" && !worm);
  show("r-x", curType !== "rack" && !worm); // gear ① shift: single AND pair
  show("r-solve", curType !== "rack" && !worm);
  // gear ②: a shiftable pair gets z₂ + x₂; a worm drive needs only its wheel's tooth count
  const shiftable = shiftablePair();
  show("sec-gear2", pairMode || curType === "worm");
  show("r-x2", shiftable);
  show("r-anim", pairMode);
  // gear-① section header reads "齿轮 ①" in pair mode, plain "齿轮" when alone
  txt("g1-tt", pairMode ? "齿轮 ①" : "齿轮");
  txt("g1-en", pairMode ? "Gear 1" : "Gear");
  ($("x-label") as HTMLElement).textContent = pairMode ? "x₁" : "x";

  // load check: bending only applies to spur/helical cylindrical gears
  const cylindrical = curType === "spur" || curType === "helical";
  show("sec-load", cylindrical);
  // ρ_fP* only feeds the ISO root geometry — hide it when Lewis is selected or the
  // type has no bending check at all.
  show("r-rhofp", cylindrical && sel("bendMethod") === "iso");
  const power = sel("loadMode") === "power";
  show("r-torque", !power);
  show("r-power", power);
  show("r-rpm", power);
  // σ_FP source: derive from flexural strength (σ_b × φ) vs. direct fatigue-limit entry
  const deriveSfp = sel("sfpMode") === "derive";
  show("r-flex", cylindrical && deriveSfp);
  show("r-phi", cylindrical && deriveSfp);
  ($("sfp") as HTMLInputElement).readOnly = deriveSfp; // computed field in derive mode

  // relabels
  txt("mn-em", worm ? "轴向模数 mₓ" : "法向模数");
  txt("b-em", worm ? "蜗杆长度 mm" : "齿宽 mm");
  txt("z-em", curType === "wormwheel" ? "蜗轮齿数 z₂" : "齿数");
  txt("z2-em", curType === "worm" ? "蜗轮齿数 z₂" : "齿数");
  if (curType === "worm")
    txt("mate-hint", "蜗轮由蜗杆参数派生 (mₓ · z₁ · q · α · 旋向)，此处仅设蜗轮齿数 z₂。");
  else if (shiftable)
    txt("mate-hint", "齿轮②与①共用传动段参数,自身只有齿数 z₂ 与变位系数 x₂。Σx≠0 时为角变位,工作中心距 a_w 随之改变。");
  else txt("mate-hint", "");
  txt("drive-hint", pairMode
    ? "mₙ · αₙ · β 为两轮共有 — 啮合的必要条件。各轮的齿数与变位系数在下方分别设定。"
    : "");

  updateDownloadLabel();
}

// The Download button states its payload so a pair's two-file export (which some
// browsers gate behind a "allow multiple downloads" prompt) is never a surprise.
function updateDownloadLabel() {
  const btn = dlBtn;
  if (mode === "pair") {
    const pieces = curType === "worm" ? "蜗杆 + 蜗轮" : "齿轮副 ①②";
    btn.textContent = `下载 STEP · ${pieces} (2 件)`;
  } else {
    btn.textContent = "下载 STEP";
  }
}

// Mate: for a worm drive the slot-2 is the derived wheel; otherwise gear ②, which shares
// the drive's mₙ/αₙ/ha*/c*/b, mirrors β, and carries its own z₂ and x₂ (plus the pair's Δy).
function gear2Params(): GearParams {
  const p = readParams();
  if (p.type === "worm")
    return { ...p, type: "wormwheel", z: p.zMate!, zMate: p.z, beta: wormDerive(p).gamma };
  if (shiftablePair()) return pairParams().p2;
  return { ...p, z: Math.round(num("z2")), beta: -p.beta, x: 0 };
}

// Position the two gears at their center distance and (optionally) frame the camera.
// worm=true tilts slot-1 so the worm axis crosses the wheel axis at 90°.
function layoutPair(a: number, b1: number, worm: boolean) {
  wheelGear.mesh.position.x = a;
  if (worm) {
    wormHolder.rotation.x = -Math.PI / 2; // worm axis: group Z → group Y
    pinionGear.mesh.position.set(0, 0, -b1 / 2); // center the worm on the holder origin
    pairGroup.position.set(-a / 2, 0, 0); // both members already centered on z=0
  } else {
    wormHolder.rotation.x = 0;
    pinionGear.mesh.position.set(0, 0, 0);
    pairGroup.position.set(-a / 2, -b1 / 2, 0);
  }
  // Framing is deferred to the preview handler (fitView needs the built geometry,
  // which the worker hasn't returned yet at layout time). `reframe` stays set.
}

// ---- pick a 3D gear → anchored floating card -------------------------------
const raycaster = new THREE.Raycaster();
const pickCard = $("pick-card");
const pickLine = document.getElementById("pick-line") as unknown as SVGLineElement;
const pcTitle = $("pc-title");
const pcBody = $("pc-body");
let selected: Gear | null = null;
const _anchor = new THREE.Vector3(); // scratch, reused each frame

// Which gears can be clicked right now (must be visible in the current mode).
const pickable = () => (mode === "single" ? [singleGear] : [pinionGear, wheelGear]);

function select(g: Gear) {
  if (selected && selected !== g) selected.setSelected(false);
  selected = g;
  g.setSelected(true);
  refreshCard();
}
function deselect() {
  if (selected) selected.setSelected(false);
  selected = null;
  pickCard.classList.add("hide");
  pickLine.style.display = "none";
}
// Re-render the open card's HTML from its gear's current params (call after edits).
function refreshCard() {
  if (!selected || !selected.params) return;
  pcTitle.textContent = selected.cardTitle();
  pcBody.innerHTML = selected.cardBody(currentLoad);
}

// Each frame: project the selected gear's world anchor to screen, place the card
// beside it (clamped to the viewport) and draw the leader line. Hide when behind camera.
function updateCard() {
  if (!selected) return;
  if (!selected.mesh.visible) { deselect(); return; }
  selected.worldAnchor(_anchor).project(camera);
  const w = main.clientWidth, h = main.clientHeight;
  if (_anchor.z > 1) { pickCard.classList.add("hide"); pickLine.style.display = "none"; return; }
  const ax = (_anchor.x * 0.5 + 0.5) * w;
  const ay = (-_anchor.y * 0.5 + 0.5) * h;
  // card sits up-and-right of the anchor, clamped so it never leaves the viewport
  const cw = pickCard.offsetWidth || 190, ch = pickCard.offsetHeight || 120;
  const cx = Math.min(Math.max(ax + 28, 8), w - cw - 8);
  const cy = Math.min(Math.max(ay - ch - 20, 8), h - ch - 8);
  pickCard.style.left = `${cx}px`;
  pickCard.style.top = `${cy}px`;
  pickCard.classList.remove("hide");
  // leader: anchor → nearest bottom corner of the card
  pickLine.style.display = "";
  pickLine.setAttribute("x1", String(ax));
  pickLine.setAttribute("y1", String(ay));
  pickLine.setAttribute("x2", String(Math.min(Math.max(ax, cx), cx + cw)));
  pickLine.setAttribute("y2", String(cy + ch));
}

// pointerdown/up with a small drag threshold so orbiting the camera doesn't count as a click.
let downX = 0, downY = 0;
renderer.domElement.addEventListener("pointerdown", (e: PointerEvent) => { downX = e.clientX; downY = e.clientY; });
renderer.domElement.addEventListener("pointerup", (e: PointerEvent) => {
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return; // a drag, not a click
  const hit = pickAt(e.clientX, e.clientY);
  if (hit) { select(hit); dismissPickHint(); }
  else deselect();
});
$("pc-x").addEventListener("click", deselect);

// Raycast the pickable gears at a screen point; returns the hit Gear or null.
function pickAt(clientX: number, clientY: number): Gear | null {
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(pickable().map((g) => g.mesh), false)[0];
  return hit ? (hit.object.userData.gear as Gear) : null;
}

// Hover affordance: pointer cursor over a clickable gear (skipped mid-drag/orbit).
let hovering = false;
renderer.domElement.addEventListener("pointermove", (e: PointerEvent) => {
  if (e.buttons) return; // dragging/orbiting — don't thrash the cursor
  const over = !!pickAt(e.clientX, e.clientY);
  if (over !== hovering) {
    hovering = over;
    renderer.domElement.classList.toggle("over-gear", over);
  }
});

// One-time "click a gear" nudge: shows after the first preview, auto-hides on
// the first pick or after a while. Suppressed once the user has dismissed it.
const pickHint = $("pick-hint");
let pickHintDone = localStorage.getItem("gf-pick-hint") === "done";
let pickHintTimer: number | undefined;
function showPickHintOnce() {
  if (pickHintDone) return;
  pickHint.classList.add("show");
  clearTimeout(pickHintTimer);
  pickHintTimer = window.setTimeout(dismissPickHint, 6000);
}
function dismissPickHint() {
  if (pickHintDone) return;
  pickHintDone = true;
  localStorage.setItem("gf-pick-hint", "done");
  pickHint.classList.remove("show");
  clearTimeout(pickHintTimer);
}

// ---- camera control cluster ------------------------------------------------
$("cam-fit").addEventListener("click", () => fitView());
$("cam-iso").addEventListener("click", () => fitView(ISO));
$("cam-top").addEventListener("click", () => fitView(TOP));
$("cam-front").addEventListener("click", () => fitView(FRONT));

// The same transverse contour used by the CAD worker, when WebGL is unavailable.
function showSection2D(one: GearParams, two?: GearParams, centerDistance = 0, phase = 0) {
  if (webgl) return;
  const svg = section2d.querySelector("svg")!;
  svg.replaceChildren();
  if (isWorm(one.type)) return;
  const points2d = (p: GearParams) => p.type === "rack"
    ? { points: rackProfile(p, Math.min(p.z, 100)), rimRadius: undefined }
    : profile2D(p, 12);
  let x0=Infinity, y0=Infinity, x1=-Infinity, y1=-Infinity;
  function add(p: GearParams, dx: number, angle: number, mate: boolean) {
    const {points, rimRadius} = points2d(p);
    if (!points.length) return;
    const c=Math.cos(angle), sn=Math.sin(angle);
    const xy=points.map(([x,y])=>[dx+x*c-y*sn, -(x*sn+y*c)]);
    const grow=(x:number,y:number)=>{x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);};
    for(const [x,y] of xy) grow(x,y);
    let d="M"+xy.map(([x,y])=>x.toFixed(4)+" "+y.toFixed(4)).join(" L")+" Z";
    if(rimRadius) {
      const r=rimRadius;
      grow(dx-r,-r); grow(dx+r,r);
      d+=` M${dx-r} 0 a${r} ${r} 0 1 0 ${2*r} 0 a${r} ${r} 0 1 0 ${-2*r} 0 Z`;
    }
    const path=document.createElementNS("http://www.w3.org/2000/svg","path");
    path.setAttribute("d",d);
    path.setAttribute("fill-rule","evenodd");
    path.setAttribute("vector-effect","non-scaling-stroke");
    if(mate) path.classList.add("mate");
    svg.append(path);
  }
  add(one,0,0,false);
  if(two) add(two,centerDistance,phase,true);
  if(Number.isFinite(x0) && x1>x0 && y1>y0) {
    const pad=Math.max(x1-x0,y1-y0)*.15;
    svg.setAttribute("viewBox",`${x0-pad} ${y0-pad} ${x1-x0+2*pad} ${y1-y0+2*pad}`);
  }
}
let timer: number | undefined;
// In derive mode σ_FP (σ_Flim) is computed from flexural strength × φ; keep #sfp synced.
function applySfp() {
  if (sel("sfpMode") !== "derive") return;
  const v = num("flex") * num("phi");
  if (Number.isFinite(v)) ($("sfp") as HTMLInputElement).value = v.toFixed(1);
}
function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (!applySolve()) return;
    applySfp(); // sync σ_Flim from σ_b·φ before load/metrics read #sfp
    currentLoad = computeLoad(readParams()); // pinion/single torque → common Ft; used by metrics + card
    renderMetrics();
    renderReadouts();
    updateHud();
    previewGen++;
    if (mode === "pair") {
      const p = readParams();
      if (p.type === "worm") {
        const g2 = gear2Params();
        pinionGear.setParams(p);
        wheelGear.setParams(g2);
        const L = wormWheelLayout(p, p.zMate!);
        pair = { phase2: 0, speedRatio: L.speedRatio };
        layoutPair(L.a, p.b, true);
        post({ slot: 1, gen: previewGen, kind: "preview", z: p.z }, p);
        post({ slot: 2, gen: previewGen, kind: "preview", z: g2.z }, g2);
      } else {
        // Shifted pair: p1/p2 carry the pair's Δy, and the members sit at a_w (not a).
        const { p1, p2 } = shiftablePair()
          ? pairParams()
          : { p1: p, p2: gear2Params() };
        pinionGear.setParams(p1);
        wheelGear.setParams(p2);
        const L = pairLayout(p1, p2.z, p2.x);
        pair = { phase2: L.phase2, speedRatio: L.speedRatio };
        layoutPair(L.aw, p1.b, false);
        showSection2D(p1,p2,L.aw,L.phase2);
        post({ slot: 1, gen: previewGen, kind: "preview", z: p1.z }, p1);
        post({ slot: 2, gen: previewGen, kind: "preview", z: p2.z }, p2);
      }
    } else {
      const p = readParams();
      singleGear.setParams(p);
      showSection2D(p);
      post({ slot: 1, gen: previewGen, kind: "preview", z: p.z }, p);
    }
    refreshCard(); // reflect edited params in an open pick card
  }, 300);
}

const tier = () => ($("tier") as HTMLSelectElement).value;

$("modes").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (!btn) return;
  mode = btn.dataset.mode as "single" | "pair";
  $("modes").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
  // Pair does external spur/helical or a worm drive — snap off rack/internal/wheel.
  if (mode === "pair" && !["spur", "helical", "worm"].includes(curType)) {
    curType = "spur";
    $("types").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("on", (b as HTMLElement).dataset.type === "spur")
    );
  }
  singleGear.mesh.visible = mode === "single";
  pairGroup.visible = mode === "pair";
  reframe = mode === "pair";
  deselect();
  updateVisibility();
  schedule();
});

$("types").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (!btn) return;
  curType = btn.dataset.type as GearType;
  // A worm is a long screw — the gear default b=10 shows under one turn and looks stubby.
  if (curType === "worm" && num("b") <= 15) ($("b") as HTMLInputElement).value = "30";
  $("types").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
  deselect();
  updateVisibility();
  schedule();
});

// Rebuild on any param edit — except the animation speed slider (no rebuild needed).
document.querySelectorAll("aside input, aside select").forEach((el) => {
  if (el.id === "speed") return;
  el.addEventListener("input", schedule);
});

// Collapsible title-block sections. State persists per-section in localStorage so
// a machinist who works with Load collapsed keeps it that way across reloads.
document.querySelectorAll<HTMLElement>(".sec-h[data-toggle]").forEach((h) => {
  const id = h.dataset.toggle!;
  const sec = $(id);
  if (localStorage.getItem("gf-collapsed-" + id) === "1") sec.classList.add("collapsed");
  h.addEventListener("click", () => {
    const collapsed = sec.classList.toggle("collapsed");
    localStorage.setItem("gf-collapsed-" + id, collapsed ? "1" : "0");
  });
});

// Load mode toggle: swap torque ⇄ power/rpm rows.
$("loadMode").addEventListener("change", updateVisibility);
// Bending method toggle: ISO exposes ρ_fP*, Lewis doesn't. Re-render either way.
$("bendMethod").addEventListener("change", () => {
  updateVisibility();
  schedule();
});
// σ_FP source toggle: show/hide σ_b·φ rows, lock/unlock σ_Flim, resync.
$("sfpMode").addEventListener("change", () => {
  updateVisibility();
  applySfp();
  schedule();
});
// Material preset: fill σ_Flim / flexural strength / φ from the option's data-* (blank = keep, e.g. 自定义).
$("material").addEventListener("change", () => {
  const opt = ($("material") as HTMLSelectElement).selectedOptions[0];
  const set = (id: string, v?: string) => { if (v) ($(id) as HTMLInputElement).value = v; };
  set("sfp", opt?.dataset.sfp);
  set("flex", opt?.dataset.flex);
  set("phi", opt?.dataset.phi);
  applySfp(); // derive mode: σ_b·φ overrides the sfp we just set
  schedule();
});

// ---- changelog modal -------------------------------------------------------
const CHANGELOG = [
  { v: "v0.4", date: "2026-07-31", items: [
    "齿轮副支持变位:两轮各自独立的变位系数 x₁ x₂",
    "变位联动全链路 — 啮合角 α_wt、工作中心距 a_w、中心距变动系数 y 同步计算",
    "角变位 (Σx≠0) 自动应用齿顶降低系数 Δy,保证顶隙恒为 c*·mₙ,预览与 STEP 一致",
    "重合度与滑动率改用真实啮合角,不再假设标准安装",
    "弯曲强度改用 ISO 6336 齿形系数 (30° 切线法) — 变位系数现已影响 σ_F,并计入齿根应力集中 Y_Sa;可切回 Lewis 对比",
    "新增刀具齿根圆角系数 ρ_fP* 输入 (影响齿根圆角与缺口敏感度)",
    "面板按齿轮属性重组:传动段 (两轮共有) + 齿轮① + 齿轮②,各段附派生尺寸读数",
  ] },
  { v: "v0.3", date: "2026-07-30", items: [
    "新增齿根弯曲强度校核 (Lewis 简化式),支持安全系数上色",
    "载荷支持 扭矩 T / 功率+转速 两种输入",
    "材料许用应力预设 (3D 打印 PLA·PETG·ABS,铝 6061·7075,304 不锈钢,45 钢),可覆盖",
    "σ_FP 正名为齿根弯曲疲劳极限,支持由抗弯强度×折算系数 φ 换算",
    "新增更新日志入口",
  ] },
  { v: "v0.2", date: "2026-07-19", items: [
    "齿轮副模式、工程指标 (重合度·滑动率)、machinist 风格 UI 改版",
  ] },
  { v: "v0.1", date: "2026-07-19", items: [
    "浏览器渐开线齿轮生成器 + STEP 导出",
  ] },
];
const APP_VERSION = CHANGELOG[0].v;

($("changelog-btn") as HTMLButtonElement).textContent = `${APP_VERSION} · 更新日志`;
$("changelog-body").innerHTML = CHANGELOG.map((c) =>
  `<div class="cl-v"><div class="cl-tag"><span class="cl-ver">${c.v}</span>` +
  `<span class="cl-date">${c.date}</span></div><ul>` +
  c.items.map((i) => `<li>${i}</li>`).join("") + "</ul></div>"
).join("");

const changelogEl = $("changelog");
const openChangelog = () => changelogEl.classList.remove("hide");
const closeChangelog = () => changelogEl.classList.add("hide");
$("changelog-btn").addEventListener("click", openChangelog);
$("changelog-x").addEventListener("click", closeChangelog);
changelogEl.addEventListener("click", (e) => { if (e.target === changelogEl) closeChangelog(); });
addEventListener("keydown", (e: KeyboardEvent) => { if (e.key === "Escape") closeChangelog(); });

$("play").addEventListener("click", () => {
  playing = !playing;
  ($("play") as HTMLButtonElement).textContent = playing ? "⏸" : "▶";
});
$("speed").addEventListener("input", () => {
  speed = parseFloat(($("speed") as HTMLInputElement).value);
});

dlBtn.addEventListener("click", () => {
  if (!applySolve()) return;
  dlBtn.disabled = true;
  stepDone = 0;
  stepTotal = mode === "pair" ? 2 : 1;
  setStatus(stepTotal > 1 ? "正在生成 STEP… (2 件)" : "正在生成 STEP…");
  if (mode === "pair") {
    // Same params the preview used (Δy included) so the STEP matches what's on screen.
    const p = readParams();
    const { p1, p2 } = p.type !== "worm" && shiftablePair()
      ? pairParams()
      : { p1: p, p2: gear2Params() };
    post({ slot: 1, gen: previewGen, kind: "step", z: p1.z }, p1);
    post({ slot: 2, gen: previewGen, kind: "step", z: p2.z }, p2);
  } else {
    const p = readParams();
    post({ slot: 1, gen: previewGen, kind: "step", z: p.z }, p);
  }
});

updateVisibility();
schedule();
