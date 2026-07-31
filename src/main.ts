import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  solveParams, gearMetrics, pairLayout, wormMetrics, wormWheelLayout, wormDerive,
  derive, bendingStrength,
  type GearParams, type GearType, type SolveFor,
} from "./gear-math";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const DEG = Math.PI / 180;

// ---- three.js scene --------------------------------------------------------
const main = document.querySelector("main")!;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
main.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e1116);
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
camera.position.set(60, 45, 80);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x202830, 1.1));
const key = new THREE.DirectionalLight(0xffffff, 1.2);
key.position.set(50, 80, 40);
scene.add(key);
// A gear owns its mesh + material + params + identity. Picking needs a mesh→params
// map, so the loose meshes become Gear instances; each clones its own material so
// selection highlight (emissive) never bleeds onto the other gear.
type Load = { T: number; Ft: number; sigmaFP: number };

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
  setSelected(on: boolean) { this.material.emissive.setHex(on ? 0x4a3407 : 0x000000); }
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
    }
    h += pcRow("b", fmt(p.b) + " mm");
    if ((p.type === "spur" || p.type === "helical") && Number.isFinite(load.Ft)) {
      const b = bendingStrength(p, { Ft: load.Ft, sigmaFP: load.sigmaFP });
      h += pcRow("S_F", fmt(b.SF), sfClass(b.SF));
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
const singleGear = new Gear(1, "", 0x9fb3c8, true);
singleGear.mesh.rotation.x = -Math.PI / 2;
scene.add(singleGear.mesh);

// pair-mode gears: pinion in the wormHolder, wheel in the group.
// wormHolder tilts slot-1 90° so a worm's axis crosses the wheel axis (worm drive);
// for spur/helical pairs the holder stays flat and slot-1 behaves as before.
const pinionGear = new Gear(1, "①", 0x9fb3c8, false);
const wheelGear = new Gear(2, "②", 0xc8a97a, false);
const wormHolder = new THREE.Group();
wormHolder.add(pinionGear.mesh);
pairGroup.add(wormHolder, wheelGear.mesh);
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
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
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
  renderer.render(scene, camera);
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
    showPickHintOnce(); // first geometry on screen → nudge that gears are clickable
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
    x: curType === "rack" || worm || mode === "pair" ? 0 : num("x"), // pair/worm force x=0
    b: num("b"),
    haStar: num("haStar"),
    cStar: num("cStar"),
    rimDiameter: curType === "internal" ? num("rim") : undefined,
    variant: worm ? (sel("variant") as GearParams["variant"]) : undefined,
    q: worm ? num("q") : undefined,
    hand: worm ? (parseInt(sel("hand")) as 1 | -1) : undefined,
    // worm: mate = wheel teeth (z2 field); wormwheel: mate = starts z1
    zMate: worm ? (curType === "worm" ? Math.round(num("z2")) : Math.round(num("z1"))) : undefined,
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
    const L = pairLayout(readParams(), z2);
    hudEl.innerHTML =
      hudRow("mₙ", String(mn)) +
      hudRow("z₁ / z₂", `${z} / ${z2}`) +
      hudRow("a", `${L.a.toFixed(2)} mm`) +
      hudRow("i", (z2 / z).toFixed(3));
  } else {
    hudEl.innerHTML =
      hudRow("类型", TYPE_CN[curType]) +
      hudRow("mₙ", String(mn)) +
      hudRow("z", String(z)) +
      (curType !== "rack" ? hudRow("d", `${num("d").toFixed(2)} mm`) : "");
  }
}

// ---- engineering metrics panel (pure math, instant, no worker) -------------
const metricsEl = $("metrics") as HTMLDivElement;

// Load = gear ①'s torque T₁ → common mesh force Ft = 2000·T₁/d₁ (shared by both gears),
// plus the allowable σ_FP. Computed once from the pinion; reused by the metrics panel and
// the pick card so both agree on the same Ft. Recomputed on every schedule().
let currentLoad: Load = { T: 0, Ft: 0, sigmaFP: 0 };
function computeLoad(pinion: GearParams): Load {
  const d = derive(pinion).d;
  const T = sel("loadMode") === "power"
    ? (9550 * num("power")) / Math.max(1e-9, num("rpm")) // T = 9550·P[kW]/n[rpm]
    : num("torque");
  return { T, Ft: (2000 * T) / Math.max(1e-9, d), sigmaFP: num("sfp") };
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
  const m = gearMetrics(p, mode === "pair" ? Math.round(num("z2")) : undefined);
  const f = (v: number) => v.toFixed(3);
  // note = recommended range; status colours the value pass(ok)/caution(warn)/fail(bad).
  const row = (k: string, v: string, note = "", status = "") =>
    `<div class="m ${status}"><span class="mk">${k}</span>` +
    `<span class="mv">${v}${note ? `<i class="mn">${note}</i>` : ""}</span></div>`;
  const hi = (v: number, warn: number, bad: number) => (v < bad ? "bad" : v < warn ? "warn" : "ok"); // higher better
  const lo = (v: number, warn: number, bad: number) => (v > bad ? "bad" : v > warn ? "warn" : "ok"); // lower better

  let h = "<h4>几何 geometry</h4>";
  h += row("端面模数 mₜ", f(m.mt));
  h += row("端面压力角 αₜ", f(m.alphaTdeg) + "°");
  h += row("基圆 d_b", f(m.db));
  h += row("齿顶圆 d_a", f(m.da));
  h += row("齿根圆 d_f", f(m.df));
  h += row("端面齿顶厚 s_a", m.pointed ? "变尖!" : f(m.sa), "建议 ≥0.4mₙ",
    m.pointed ? "bad" : m.saThin ? "warn" : "ok");
  h += row("不根切最少齿数", m.zMin.toFixed(1), m.undercut ? "当前已根切!" : "z 需 ≥ 此值",
    m.undercut ? "bad" : "ok");
  if (curType === "helical") h += row("纵向重合度 ε_β", f(m.epsBeta), "越大轴向越平稳");

  if (m.epsAlpha !== undefined) {
    h += "<h4>啮合 mesh · 配 z₂ (标准安装)</h4>";
    h += row("中心距 a", f(m.a!) + " mm");
    h += row("传动比 i = z₂/z₁", f(Math.round(num("z2")) / p.z));
    h += row("端面重合度 ε_α", f(m.epsAlpha), "须 >1,建议 ≥1.2", hi(m.epsAlpha, 1.2, 1.0));
    h += row("总重合度 ε_γ", f(m.epsGamma!), "越大越平稳", hi(m.epsGamma!, 1.3, 1.0));
    h += row("本轮齿根最大滑动率", f(m.slide1!), "≤2 佳,可增齿/变位降低", lo(m.slide1!, 2, 4));
    h += row("配轮齿根最大滑动率", f(m.slide2!), "≤2 佳", lo(m.slide2!, 2, 4));
  }

  // ---- tooth-root bending strength (Lewis) --------------------------------
  const loadMode = sel("loadMode");
  const { T, Ft, sigmaFP } = currentLoad; // T is gear ①'s torque; Ft the common mesh force
  if (Number.isFinite(Ft) && Number.isFinite(sigmaFP)) {
    h += "<h4>齿根弯曲强度 bending · Lewis</h4>";
    h += row("齿轮① 扭矩 T₁", f(T) + " N·m", loadMode === "power" ? "由 P·n 换算" : "");
    h += row("切向力 F_t", f(Ft) + " N", "啮合公共力");
    h += row("许用应力 σ_FP", f(sigmaFP) + " MPa", "两轮同材料");
    if (mode === "pair") {
      // Same Ft, b, mn, σ_FP; only the tooth count (→ Y) differs. Fewer teeth = weaker.
      const z2 = Math.round(num("z2"));
      const p2 = { ...p, z: z2 };
      const b1 = bendingStrength(p, { Ft, sigmaFP });
      const b2 = bendingStrength(p2, { Ft, sigmaFP });
      const bendRow = (tag: string, z: number, b: typeof b1) =>
        row(`${tag} z=${z}`, `σ_F ${f(b.sigmaF)} · S_F ${f(b.SF)}`,
          `Y=${f(b.Y)}`, hi(b.SF, 1.5, 1.25));
      h += bendRow("齿轮①", p.z, b1);
      h += bendRow("齿轮②", z2, b2);
    } else {
      const bend = bendingStrength(p, { Ft, sigmaFP });
      h += row("当量齿数 z_v", f(bend.zv), curType === "helical" ? "z/cos³β" : "");
      h += row("齿形系数 Y", f(bend.Y));
      h += row("齿根应力 σ_F", f(bend.sigmaF) + " MPa");
      h += row("安全系数 S_F", f(bend.SF), "建议 ≥1.25~1.5", hi(bend.SF, 1.5, 1.25));
    }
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
  show("r-x", !pairMode && curType !== "rack" && !worm);
  show("r-solve", curType !== "rack" && !worm);
  // mate (z₂): pairs, plus a single worm (needs its wheel's tooth count for a, ratio, throat)
  show("sec-mate", pairMode || curType === "worm");
  show("r-anim", pairMode);

  // load check: Lewis bending only applies to spur/helical cylindrical gears
  const cylindrical = curType === "spur" || curType === "helical";
  show("sec-load", cylindrical);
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
  txt("z2-em", curType === "worm" ? "蜗轮齿数 z₂" : "配对齿数");
  if (curType === "worm")
    txt("mate-hint", "蜗轮由蜗杆参数派生 (mₓ · z₁ · q · α · 旋向)，此处仅设蜗轮齿数 z₂。");
  else txt("mate-hint", "mₙ · αₙ · β 与主齿轮相同 — 啮合的必要条件,故此处只设齿数。");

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

// Mate: for a worm drive the slot-2 is the derived wheel; otherwise a mate gear
// (same module/pressure/helix, own tooth count, opposite hand, x=0).
function gear2Params(): GearParams {
  const p = readParams();
  if (p.type === "worm")
    return { ...p, type: "wormwheel", z: p.zMate!, zMate: p.z, beta: wormDerive(p).gamma };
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
    updateHud();
    previewGen++;
    if (mode === "pair") {
      const p = readParams();
      const g2 = gear2Params();
      pinionGear.setParams(p);
      wheelGear.setParams(g2);
      if (p.type === "worm") {
        const L = wormWheelLayout(p, p.zMate!);
        pair = { phase2: 0, speedRatio: L.speedRatio };
        layoutPair(L.a, p.b, true);
        post({ slot: 1, gen: previewGen, kind: "preview", z: p.z }, p);
        post({ slot: 2, gen: previewGen, kind: "preview", z: g2.z }, g2);
      } else {
        const z2 = Math.round(num("z2"));
        const L = pairLayout(p, z2);
        pair = { phase2: L.phase2, speedRatio: L.speedRatio };
        layoutPair(L.a, p.b, false);
        post({ slot: 1, gen: previewGen, kind: "preview", z: p.z }, p);
        post({ slot: 2, gen: previewGen, kind: "preview", z: z2 }, g2);
      }
    } else {
      const p = readParams();
      singleGear.setParams(p);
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
    const p = readParams();
    const g2 = gear2Params();
    post({ slot: 1, gen: previewGen, kind: "step", z: p.z }, p);
    post({ slot: 2, gen: previewGen, kind: "step", z: g2.z }, g2);
  } else {
    const p = readParams();
    post({ slot: 1, gen: previewGen, kind: "step", z: p.z }, p);
  }
});

updateVisibility();
schedule();
