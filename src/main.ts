import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { solveParams, type GearParams, type GearType, type SolveFor } from "./gear-math";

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
let mesh: THREE.Mesh | null = null;

function resize() {
  const w = main.clientWidth, h = main.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
resize();
(function loop() {
  requestAnimationFrame(loop);
  controls.update();
  renderer.render(scene, camera);
})();

function setGeometry(vertices: number[], triangles: number[], normals: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setIndex(triangles);
  g.computeBoundingSphere();
  const c = g.boundingSphere!.center.clone();
  g.translate(-c.x, -c.y, -c.z); // recenter on origin
  if (mesh) { mesh.geometry.dispose(); mesh.geometry = g; }
  else { mesh = new THREE.Mesh(g, mat); mesh.rotation.x = -Math.PI / 2; scene.add(mesh); }
}

// ---- worker ----------------------------------------------------------------
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
let reqId = 0;
let previewId = 0;
const overlay = $("overlay");
const status = $("status") as HTMLDivElement;
const dlBtn = $("download") as HTMLButtonElement;

worker.onmessage = (e: MessageEvent) => {
  const m = e.data;
  overlay.classList.add("hide");
  if (m.error) {
    setStatus(m.error, true);
    if (m.kind === "step") dlBtn.disabled = false;
    return;
  }
  if (m.kind === "preview") {
    if (m.id !== previewId) return; // ignore stale
    setGeometry(m.vertices, m.triangles, m.normals);
    setStatus("");
  } else {
    const url = URL.createObjectURL(m.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gear_${readParams().type}_z${($("z") as HTMLInputElement).value}.step`;
    a.click();
    URL.revokeObjectURL(url);
    dlBtn.disabled = false;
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
    x: curType === "rack" ? 0 : num("x"),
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

// ---- UI wiring -------------------------------------------------------------
function updateVisibility() {
  const show = (id: string, on: boolean) => ($(id).style.display = on ? "" : "none");
  show("r-beta", curType === "helical");
  show("r-rim", curType === "internal");
  show("r-d", curType !== "rack");
  show("r-x", curType !== "rack");
  show("r-solve", curType !== "rack");
}

let timer: number | undefined;
function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (!applySolve()) return;
    previewId = ++reqId;
    worker.postMessage({ id: previewId, kind: "preview", params: readParams(), tier: tier() });
  }, 300);
}

const tier = () => ($("tier") as HTMLSelectElement).value;

$("types").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (!btn) return;
  curType = btn.dataset.type as GearType;
  $("types").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
  updateVisibility();
  schedule();
});

document.querySelectorAll("aside input, aside select").forEach((el) =>
  el.addEventListener("input", schedule)
);

dlBtn.addEventListener("click", () => {
  if (!applySolve()) return;
  dlBtn.disabled = true;
  setStatus("正在生成 STEP…");
  worker.postMessage({ id: ++reqId, kind: "step", params: readParams(), tier: tier() });
});

updateVisibility();
schedule();
