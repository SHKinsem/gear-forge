import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { solveParams, gearMetrics, pairLayout, type GearParams, type GearType, type SolveFor } from "./gear-math";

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
const mat = new THREE.MeshStandardMaterial({ color: 0x9fb3c8, metalness: 0.6, roughness: 0.35 });
const mat2 = new THREE.MeshStandardMaterial({ color: 0xc8a97a, metalness: 0.6, roughness: 0.35 });
let mesh: THREE.Mesh | null = null; // single mode

// pair mode: two gears in a group (group carries the same -90° x tilt as single)
let mode: "single" | "pair" = "single";
const pairGroup = new THREE.Group();
pairGroup.rotation.x = -Math.PI / 2;
pairGroup.visible = false;
scene.add(pairGroup);
const mesh1 = new THREE.Mesh(new THREE.BufferGeometry(), mat);
const mesh2 = new THREE.Mesh(new THREE.BufferGeometry(), mat2);
pairGroup.add(mesh1, mesh2);
let pair = { phase2: 0, speedRatio: 1 };
let theta = 0, playing = true, speed = 1, last = performance.now();
let reframe = false; // dolly camera to fit the pair on the next layout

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
    mesh1.rotation.z = theta;
    mesh2.rotation.z = pair.phase2 - theta * pair.speedRatio; // opposite sense
  }
  controls.update();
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

// Single mode: one recentered mesh.
function setGeometry(vertices: number[], triangles: number[], normals: number[]) {
  const g = buildGeometry(vertices, triangles, normals, true);
  if (mesh) { mesh.geometry.dispose(); mesh.geometry = g; }
  else { mesh = new THREE.Mesh(g, mat); mesh.rotation.x = -Math.PI / 2; scene.add(mesh); }
}

// Pair mode: keep geometry on its gear axis (centered in XY, spins about local Z).
function setPairMesh(slot: 1 | 2, vertices: number[], triangles: number[], normals: number[]) {
  const g = buildGeometry(vertices, triangles, normals, false);
  const m = slot === 1 ? mesh1 : mesh2;
  m.geometry.dispose();
  m.geometry = g;
}

// ---- worker ----------------------------------------------------------------
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
let reqId = 0;
let previewGen = 0; // bumped every rebuild; stale previews are dropped
let outstanding = 0; // in-flight builds (drives the busy bar / download button)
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
    if (mode === "single") setGeometry(m.vertices, m.triangles, m.normals);
    else setPairMesh(job.slot, m.vertices, m.triangles, m.normals);
    setStatus("");
  } else {
    const name =
      mode === "pair"
        ? `gear_pair_${job?.slot === 1 ? "pinion" : "wheel"}_z${job?.z}.step`
        : `gear_${readParams().type}_z${job?.z}.step`;
    const url = URL.createObjectURL(m.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    if (outstanding === 0) dlBtn.disabled = false;
    setStatus("已导出 STEP");
  }
};

function setStatus(msg: string, err = false) {
  status.textContent = msg;
  status.classList.toggle("err", err);
}

// ---- params + linkage solver ----------------------------------------------
const num = (id: string) => parseFloat(($(id) as HTMLInputElement).value);
let curType: GearType = "spur";

function readParams(): GearParams {
  const isHelical = curType === "helical";
  return {
    type: curType,
    mn: num("mn"),
    z: Math.round(num("z")),
    alphaN: num("alphaN") * DEG,
    beta: isHelical ? num("beta") * DEG : 0,
    x: curType === "rack" || mode === "pair" ? 0 : num("x"), // pair forces x=0 for clean meshing

    b: num("b"),
    haStar: num("haStar"),
    cStar: num("cStar"),
    rimDiameter: curType === "internal" ? num("rim") : undefined,
  };
}

// Apply the linkage solver: fill the solved-for field (read-only) from the other three.
function applySolve(): boolean {
  const solveFor = ($("solveFor") as HTMLSelectElement).value as SolveFor | "none";
  const fields: SolveFor[] = ["beta", "d", "mn", "z"];
  for (const f of fields) markReadonly(f, false);
  if (solveFor === "none" || curType === "rack") return true;

  const eff = curType === "helical" ? num("beta") * DEG : 0; // β only applies to helical
  const known = { mn: num("mn"), z: Math.round(num("z")), d: num("d"), beta: eff };
  const r = solveParams(known, solveFor);
  if (r.error) { setStatus(r.error, true); return false; }
  const el = $(solveFor) as HTMLInputElement;
  el.value = solveFor === "beta" ? (r.value / DEG).toFixed(3)
    : solveFor === "z" ? String(r.value)
    : r.value.toFixed(3);
  markReadonly(solveFor, true);
  return true;
}

function markReadonly(field: SolveFor, ro: boolean) {
  const el = document.getElementById(field) as HTMLInputElement | null;
  if (el) el.readOnly = ro;
}

// ---- viewport DRO readout --------------------------------------------------
const hudEl = $("hud") as HTMLDivElement;
const TYPE_CN: Record<GearType, string> = { spur: "正齿", helical: "斜齿", rack: "齿条", internal: "内齿" };
const hudRow = (k: string, v: string) => `<span class="hk">${k}</span><span class="hv">${v}</span>`;

function updateHud() {
  const mn = num("mn");
  const z = Math.round(num("z"));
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

function renderMetrics() {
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
  metricsEl.innerHTML = h;
}

// ---- UI wiring -------------------------------------------------------------
function updateVisibility() {
  const show = (id: string, on: boolean) => ($(id).style.display = on ? "" : "none");
  const pairMode = mode === "pair";
  // Pair supports external spur/helical only — hide rack/internal type buttons.
  show("t-rack", !pairMode);
  show("t-internal", !pairMode);
  ($("z-label") as HTMLElement).textContent = pairMode ? "z₁" : "z";

  show("r-beta", curType === "helical");
  show("r-rim", !pairMode && curType === "internal");
  show("r-d", curType !== "rack");
  show("r-x", !pairMode && curType !== "rack"); // pair forces x=0
  show("r-solve", curType !== "rack");
  show("sec-mate", pairMode); // mate gear (z₂) only meaningful with a pair
  show("r-anim", pairMode);
}

// Mate gear: same module/pressure/helix, own tooth count, opposite hand, x=0.
function gear2Params(): GearParams {
  const p = readParams();
  return { ...p, z: Math.round(num("z2")), beta: -p.beta, x: 0 };
}

// Position the two gears at their center distance and (optionally) frame the camera.
function layoutPair(a: number, b: number) {
  mesh2.position.x = a;
  pairGroup.position.set(-a / 2, -b / 2, 0); // center the pair on the origin
  if (reframe) {
    const dist = (a + 40) * 1.8;
    camera.position.set(dist * 0.55, dist * 0.45, dist * 0.75);
    controls.target.set(0, 0, 0);
    reframe = false;
  }
}

let timer: number | undefined;
function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (!applySolve()) return;
    renderMetrics();
    updateHud();
    previewGen++;
    if (mode === "pair") {
      const p = readParams();
      const z2 = Math.round(num("z2"));
      const L = pairLayout(p, z2);
      pair = { phase2: L.phase2, speedRatio: L.speedRatio };
      layoutPair(L.a, p.b);
      post({ slot: 1, gen: previewGen, kind: "preview", z: p.z }, p);
      post({ slot: 2, gen: previewGen, kind: "preview", z: z2 }, gear2Params());
    } else {
      const p = readParams();
      post({ slot: 1, gen: previewGen, kind: "preview", z: p.z }, p);
    }
  }, 300);
}

const tier = () => ($("tier") as HTMLSelectElement).value;

$("modes").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (!btn) return;
  mode = btn.dataset.mode as "single" | "pair";
  $("modes").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
  // Pair only does external spur/helical — snap off rack/internal.
  if (mode === "pair" && curType !== "spur" && curType !== "helical") {
    curType = "spur";
    $("types").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("on", (b as HTMLElement).dataset.type === "spur")
    );
  }
  if (mesh) mesh.visible = mode === "single";
  pairGroup.visible = mode === "pair";
  reframe = mode === "pair";
  updateVisibility();
  schedule();
});

$("types").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (!btn) return;
  curType = btn.dataset.type as GearType;
  $("types").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
  updateVisibility();
  schedule();
});

// Rebuild on any param edit — except the animation speed slider (no rebuild needed).
document.querySelectorAll("aside input, aside select").forEach((el) => {
  if (el.id === "speed") return;
  el.addEventListener("input", schedule);
});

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
  setStatus("正在生成 STEP…");
  if (mode === "pair") {
    const p = readParams();
    post({ slot: 1, gen: previewGen, kind: "step", z: p.z }, p);
    post({ slot: 2, gen: previewGen, kind: "step", z: Math.round(num("z2")) }, gear2Params());
  } else {
    const p = readParams();
    post({ slot: 1, gen: previewGen, kind: "step", z: p.z }, p);
  }
});

updateVisibility();
schedule();
