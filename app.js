import * as THREE from './three.js';
import { prepareOffline, showOfflineReady } from './offline.js';

/* ---------------- 狀態 ---------------- */
let oc = null;              // OpenCascade 實例
let shapeA = null, shapeB = null;
let pending = { A: null, B: null };   // OpenCascade 尚未就緒時排隊的檔案

const statusEl = document.getElementById('status');
function setStatus(msg, isErr = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle('err', isErr);
}
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

/* ---------------- 3D 視窗（永遠以原點為中心旋轉/縮放） ---------------- */
class Viewer {
  constructor(el, emptyEl) {
    this.el = el;
    this.emptyEl = emptyEl;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.insertBefore(this.renderer.domElement, el.firstChild);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xeef1f4);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 1e9);  // 正交投影，無景深
    this.root = new THREE.Group();          // 幾何放在這裡，位移使其中心在原點
    this.scene.add(this.root);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x556677, 1.1));
    const d1 = new THREE.DirectionalLight(0xffffff, 1.4); d1.position.set(1, 2, 3); this.scene.add(d1);
    const d2 = new THREE.DirectionalLight(0xffffff, 0.5); d2.position.set(-2, -1, -2); this.scene.add(d2);

    this.theta = 0.7; this.phi = 1.0;
    this.radius = 1; this.halfH = 1.1;            // halfH：可視範圍的半高（正交縮放用）
    this.minHalfH = 0.1; this.maxHalfH = 10;
    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    const loop = () => { this.draw(); requestAnimationFrame(loop); };
    loop();
  }

  resize() {
    const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.aspect = w / h;
    this.updateFrustum();
  }

  /** objs: THREE.Object3D[]，會把它們的包圍盒中心移到原點 */
  setObjects(objs) {
    this.root.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    this.root.clear();
    objs.forEach(o => this.root.add(o));
    this.root.position.set(0, 0, 0);
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) {
      this.radius = 1;
      this.emptyEl.style.display = 'flex';
    } else {
      const c = box.getCenter(new THREE.Vector3());
      this.root.position.copy(c).negate();
      this.radius = Math.max(1e-6, box.getSize(new THREE.Vector3()).length() / 2);
      this.emptyEl.style.display = 'none';
    }
    this.resetView();
  }

  resetView() {
    this.theta = 0.7; this.phi = 1.0;
    this.halfH = this.radius * 1.1;
    this.minHalfH = this.radius * 0.1;
    this.maxHalfH = this.radius * 10;
  }

  bindEvents() {
    const c = this.renderer.domElement;
    // 支援單指旋轉、雙指捏合縮放（手機），滑鼠拖曳同樣可旋轉
    const pts = new Map();
    let lastPinch = 0;
    const pinchDist = () => {
      const [a, b] = [...pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    c.addEventListener('pointerdown', e => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      c.setPointerCapture(e.pointerId);
      if (pts.size === 2) lastPinch = pinchDist();
    });
    c.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId);
      const cur = { x: e.clientX, y: e.clientY };
      pts.set(e.pointerId, cur);
      if (pts.size === 1) {
        this.theta -= (cur.x - prev.x) * 0.008;
        this.phi = Math.min(Math.PI - 0.02, Math.max(0.02, this.phi - (cur.y - prev.y) * 0.008));
      } else if (pts.size === 2) {
        const d = pinchDist();
        if (lastPinch > 0 && d > 0) {
          this.halfH = Math.min(this.maxHalfH, Math.max(this.minHalfH, this.halfH * lastPinch / d));
        }
        lastPinch = d;
      }
    });
    const up = e => {
      pts.delete(e.pointerId);
      lastPinch = pts.size === 2 ? pinchDist() : 0;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('dblclick', () => this.resetView());
    c.addEventListener('wheel', e => {
      e.preventDefault();
      this.halfH = Math.min(this.maxHalfH, Math.max(this.minHalfH, this.halfH * Math.exp(e.deltaY * 0.0015)));
    }, { passive: false });
    c.addEventListener('contextmenu', e => e.preventDefault());
  }

  /** 依 halfH 與畫面長寬比設定正交投影範圍，原點永遠在畫面中心 */
  updateFrustum() {
    const hh = this.halfH, hw = hh * (this.aspect || 1);
    this.camera.left = -hw; this.camera.right = hw;
    this.camera.top = hh; this.camera.bottom = -hh;
    this.camera.updateProjectionMatrix();
  }

  draw() {
    const r = this.radius * 10, s = Math.sin(this.phi);
    this.camera.position.set(r * s * Math.sin(this.theta), r * Math.cos(this.phi), r * s * Math.cos(this.theta));
    this.camera.near = this.radius * 0.01;
    this.camera.far = this.radius * 100;
    this.camera.lookAt(0, 0, 0);
    this.updateFrustum();
    this.renderer.render(this.scene, this.camera);
  }
}

const viewA = new Viewer(document.getElementById('viewA'), document.getElementById('emptyA'));
const viewB = new Viewer(document.getElementById('viewB'), document.getElementById('emptyB'));
const viewC = new Viewer(document.getElementById('viewC'), document.getElementById('emptyC'));

/* ---------------- OpenCascade 工具 ---------------- */
async function loadOC() {
  // opencascade.wasm.js 是 ES module（含 export），必須用 import() 載入
  const mod = await import('./opencascade.js');
  const init = mod.default;
  console.log('opencascade module exports:', Object.keys(mod));
  if (typeof init !== 'function') {
    throw new Error('模組沒有預設匯出函式，匯出為：' + Object.keys(mod).join(', '));
  }
  const wasmURL = new URL('./opencascade.wasm', import.meta.url).href;
  console.log('[OCC] 開始初始化 WASM …');
  const occ = await init({
    locateFile: p => (p.endsWith('.wasm') ? wasmURL : p),
    print: t => console.log('[OCC]', t),
    printErr: t => console.warn('[OCC]', t)
  });
  console.log('[OCC] 初始化完成');
  return occ;
}

/** 依候選名稱建立 OCC 物件（不同版本的 opencascade.js 命名可能不同） */
function make(cands, ...args) {
  for (const n of cands) {
    if (typeof oc[n] === 'function') return new oc[n](...args);
  }
  throw new Error('找不到建構子：' + cands.join(' 或 '));
}

/** 若存在 Message_ProgressRange 就傳入，否則省略該參數 */
function prArgs() {
  return typeof oc.Message_ProgressRange_1 === 'function' ? [new oc.Message_ProgressRange_1()] : [];
}

function readStep(buffer) {
  const fname = 'input.step';
  try { oc.FS.unlink('/' + fname); } catch (e) { /* 不存在則忽略 */ }
  oc.FS.createDataFile('/', fname, new Uint8Array(buffer), true, true);
  const reader = make(['STEPControl_Reader_1', 'STEPControl_Reader']);
  const status = reader.ReadFile(fname);
  if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
    oc.FS.unlink('/' + fname);
    throw new Error('STEP 檔讀取失敗');
  }
  reader.TransferRoots(...prArgs());
  const shape = reader.OneShape();
  oc.FS.unlink('/' + fname);
  return shape;
}

function boolOp(kind, s1, s2) {
  const op = kind === 'cut'
    ? make(['BRepAlgoAPI_Cut_3', 'BRepAlgoAPI_Cut_2', 'BRepAlgoAPI_Cut'], s1, s2, ...prArgs())
    : make(['BRepAlgoAPI_Common_3', 'BRepAlgoAPI_Common_2', 'BRepAlgoAPI_Common'], s1, s2, ...prArgs());
  if (!op.IsDone()) throw new Error(`布林運算（${kind}）失敗`);
  return op.Shape();
}

function volumeOf(shape) {
  const props = new oc.GProp_GProps_1();
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return props.Mass();
}

/** 將 TopoDS_Shape 三角化後轉成 THREE.Mesh（以 BufferGeometry 表示） */
function shapeToMesh(shape, color, opacity) {
  if (shape.IsNull()) return null;
  const exp = new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  if (!exp.More()) {
    exp.delete();
    return null;
  }
  make(['BRepMesh_IncrementalMesh_2', 'BRepMesh_IncrementalMesh_1'], shape, 0.001, true, 0.5, true);
  const pos = [], idx = [];
  let base = 0;
  for (; exp.More(); exp.Next()) {
    const face = oc.TopoDS.Face_1(exp.Current());
    const loc = new oc.TopLoc_Location_1();
    const handle = oc.BRep_Tool.Triangulation(face, loc);
    if (handle.IsNull()) continue;
    const tri = handle.get ? handle.get() : handle;
    const trsf = loc.Transformation();
    const reversed = face.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const nn = tri.NbNodes();
    for (let i = 1; i <= nn; i++) {
      const p = tri.Node(i).Transformed(trsf);
      pos.push(p.X(), p.Y(), p.Z());
    }
    const nt = tri.NbTriangles();
    for (let i = 1; i <= nt; i++) {
      const t = tri.Triangle(i);
      const a = t.Value(1) - 1 + base, b = t.Value(2) - 1 + base, c = t.Value(3) - 1 + base;
      if (reversed) idx.push(a, c, b); else idx.push(a, b, c);
    }
    base += nn;
  }
  if (pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({
    color, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.05,
    transparent: opacity < 1, opacity, depthWrite: opacity >= 1
  });
  const mesh = new THREE.Mesh(g, m);
  // 邊線：相鄰面夾角超過 20 度的地方畫線（特徵邊）
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(g, 20),
    new THREE.LineBasicMaterial({ color: 0x1a1a1a, transparent: opacity < 1, opacity: Math.max(opacity, 0.6) })
  );
  const grp = new THREE.Group();
  grp.add(mesh, edges);
  return grp;
}

/* ---------------- 流程 ---------------- */
async function loadStep(slot, file) {
  if (!file || !/\.(stp|step)$/i.test(file.name)) { setStatus('請使用 .step / .stp 檔', true); return; }
  if (!oc) {
    pending[slot] = file;
    setStatus(`${file.name} 已排隊，等待 OpenCascade 載入完成後自動解析`);
    return;
  }
  try {
    setStatus(`解析 ${file.name} …`);
    await nextFrame();
    const shape = readStep(await file.arrayBuffer());
    const mesh = shapeToMesh(shape, slot === 'A' ? 0x4f8fbf : 0xe0a040, 1);
    if (slot === 'A') {
      shapeA = shape;
      document.getElementById('nameA').textContent = 'Window A：' + file.name;
      viewA.setObjects(mesh ? [mesh] : []);
    } else {
      shapeB = shape;
      document.getElementById('nameB').textContent = 'Window B：' + file.name;
      viewB.setObjects(mesh ? [mesh] : []);
    }
    await recompute();
  } catch (e) {
    console.error(e);
    setStatus('錯誤：' + e.message, true);
  }
}

async function recompute() {
  if (!shapeA || !shapeB) {
    viewC.setObjects([]);
    if (shapeA || shapeB) setStatus('已載入一個檔案，請再載入另一個 STEP 檔以進行比對');
    return;
  }
  setStatus('布林運算中（大型模型可能需要一些時間）…');
  await nextFrame();
  try {
    const bMinusA = boolOp('cut', shapeB, shapeA);   // 綠：B 增加
    const aMinusB = boolOp('cut', shapeA, shapeB);   // 紅：B 減少
    const common  = boolOp('common', shapeA, shapeB); // 灰：共同部分

    const vA = volumeOf(shapeA), vB = volumeOf(shapeB);
    const vAdd = volumeOf(bMinusA), vRem = volumeOf(aMinusB);

    const objs = [];
    const gM = shapeToMesh(bMinusA, 0x2ca02c, 1);
    const rM = shapeToMesh(aMinusB, 0xd62728, 1);
    const cM = shapeToMesh(common, 0x9aa0a6, 0.35);
    if (cM) objs.push(cM);
    if (gM) objs.push(gM);
    if (rM) objs.push(rM);
    viewC.setObjects(objs);

    setStatus(
      `體積（單位依 STEP 檔）：A = ${vA.toFixed(3)}　B = ${vB.toFixed(3)}　` +
      `增加（綠，B−A）= ${vAdd.toFixed(3)}　減少（紅，A−B）= ${vRem.toFixed(3)}`
    );
  } catch (e) {
    console.error(e);
    setStatus('布林運算錯誤：' + e.message, true);
  }
}

/* ---------------- 拖放與選擇檔案 ---------------- */
for (const slot of ['A', 'B']) {
  const view = document.getElementById('view' + slot);
  const input = document.getElementById('file' + slot);
  view.addEventListener('dragover', e => { e.preventDefault(); view.classList.add('drop-over'); });
  view.addEventListener('dragleave', () => view.classList.remove('drop-over'));
  view.addEventListener('drop', e => {
    e.preventDefault();
    view.classList.remove('drop-over');
    loadStep(slot, e.dataTransfer.files[0]);
  });
  input.addEventListener('change', () => {
    const f = input.files && input.files[0];
    if (!f) { setStatus('未取得檔案，請再試一次', true); return; }
    setStatus(`已選取 ${f.name}（${(f.size / 1024 / 1024).toFixed(2)} MB），準備讀取…`);
    input.value = '';   // 清空後同一檔案也能再次選取
    loadStep(slot, f);
  });
}

/* 把未捕捉的錯誤直接顯示在畫面上（手機沒有 Console） */
window.addEventListener('error', e => setStatus('錯誤：' + (e.message || e), true));
window.addEventListener('unhandledrejection', e => {
  setStatus('錯誤：' + ((e.reason && e.reason.message) || e.reason), true);
});

/* ---------------- 啟動 ---------------- */
const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error('載入逾時（超過 ' + ms / 1000 + ' 秒）')), ms))
]);
const offlineReady = await prepareOffline();
const loadStart = Date.now();
const ticker = setInterval(() => {
  if (oc) { clearInterval(ticker); return; }
  const sec = Math.round((Date.now() - loadStart) / 1000);
  setStatus(`載入 OpenCascade (WASM) 中… 已等待 ${sec} 秒`);
}, 1000);
try {
  oc = await withTimeout(loadOC(), 300000);
  if (offlineReady) showOfflineReady();
  window.oc = oc;   // 方便在 Console 中檢查可用的類別名稱
  clearInterval(ticker);
  setStatus('OpenCascade 已就緒。請將第一個 STEP 檔拖入 Window A，第二個拖入 Window B。');
  const q = pending;
  pending = { A: null, B: null };
  if (q.A) await loadStep('A', q.A);
  if (q.B) await loadStep('B', q.B);
} catch (e) {
  clearInterval(ticker);
  console.error(e);
  setStatus('OpenCascade 載入失敗：' + e.message, true);
}
