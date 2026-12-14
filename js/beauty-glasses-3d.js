/* =============================================================
   美妝眼鏡主題頁的 3D(beauty-glasses.html,2026-12-10)
   ------------------------------------------------
   模型照門市「鏡你所想」3D 設計系統的做法建:鏡片外型是真的 10 款片型輪廓
   (js/beauty-glasses-3d-data.js)、鏡腳 10 款照實拍照的造型、顏色是系統裡的色碼。
   鑽石切邊、弧型車邊用 three-bvh-csg 真的從鏡片上削掉,不是貼圖。

   架構:全頁只有【一個】WebGL 渲染器(瀏覽器同時能開的 WebGL 數量有限,手機尤其少),
   每個 3D 區塊各自一張 2D canvas;每一幀只算捲到畫面裡的區塊,算完複製過去。
   模型也是捲到附近才建(切邊要做布林運算,一次全建會卡)。

   放在 HTML 的 data-bg3d="…" 元素裡。那個元素原本的內容(照片、待拍攝說明)是備案:
   WebGL 不能用、CDN 載不到、舊瀏覽器 → 這支程式整支不會跑,畫面照舊是照片。
   有 3D 時元素加上 .has-3d,CSS 把原本的內容藏起來(留著佔位,版面不會跳)。

   色票、室內戶外的按鈕仍由 js/beauty-glasses.js 處理(它同時換照片);
   這支只在事件冒泡到區塊時讀按鈕狀態,再換 3D 的顏色 —— 兩支互不依賴。
   ============================================================= */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';
import { FRAMES, LEGS } from './beauty-glasses-3d-data.js?v=20261210-3d';

// REDUCE 為真時:不自動轉、不播動畫,直接顯示做好的樣子(仍可拖曳)。
// 2026-12-10 使用者決定一律開特效,不看系統的「減少動態效果」(理由見 beauty-glasses.js 的 MOTION)。?motion=0 強制關
const REDUCE = /[?&]motion=0\b/.test(location.search);
const COARSE = matchMedia('(pointer: coarse)').matches;
const DPR = Math.min(window.devicePixelRatio || 1, COARSE ? 1.5 : 2);

let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
} catch (e) { console.warn('[美妝眼鏡 3D] 這台裝置不能用 WebGL,維持照片', e); }

if (renderer && document.querySelector('[data-bg3d]')) start();

function start() {
renderer.setPixelRatio(1);                    // 尺寸自己用實際像素算
renderer.setClearColor(0x000000, 0);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const pmrem = new THREE.PMREMGenerator(renderer);
const ENV = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
// 捲動特效開著嗎(js/beauty-glasses.js 在 <main> 加 .bg-motion;減少動態的人沒有)。
// 它負責算捲動進度,寫在黏住區塊的 el.bgP(0～1);這支只讀
const SCROLLFX = !!document.querySelector('.bg.bg-motion');
const pinOf = el => el.closest('[data-bg-pin]');
const keep = g => { g.userData.keep = true; return g; };   // 共用的幾何,重建時不要釋放

/* ---------------- 材質(不用 transmission:多個畫面共用一個渲染器時它會出錯,也比較吃效能) ---------------- */
const metal = c => new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: .2, clearcoat: .4 });
const M = {
  rose: metal('#e8b09a'), silver: metal('#e4e6eb'), champ: metal('#e6cf9f'),
  red: new THREE.MeshPhysicalMaterial({ color: '#9e1528', metalness: .35, roughness: .25, clearcoat: 1 }),
  pink: new THREE.MeshPhysicalMaterial({ color: '#f0b9bb', metalness: .3, roughness: .3, clearcoat: 1 }),
  stone: new THREE.MeshPhysicalMaterial({ color: '#ffffff', metalness: .15, roughness: 0, flatShading: true, envMapIntensity: 3, clearcoat: 1, iridescence: .6, iridescenceIOR: 1.8 }),
  pearl: new THREE.MeshPhysicalMaterial({ color: '#f7f1ea', roughness: .25, clearcoat: 1, iridescence: .8, iridescenceIOR: 1.6 }),
  clear: new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: .1, transparent: true, opacity: .4, clearcoat: 1 }),
  clearPink: new THREE.MeshPhysicalMaterial({ color: '#ffd9e2', roughness: .1, transparent: true, opacity: .6, clearcoat: 1 }),
  peach: new THREE.MeshPhysicalMaterial({ color: '#f1c6a4', roughness: .35, clearcoat: 1, sheen: .5 }),
  ice: new THREE.MeshPhysicalMaterial({ color: '#bfe3ea', roughness: .2, transparent: true, opacity: .85, clearcoat: 1 }),
  teal: new THREE.MeshPhysicalMaterial({ color: '#6dbdbf', roughness: .2, transparent: true, opacity: .9, clearcoat: 1 }),
  black: new THREE.MeshPhysicalMaterial({ color: '#141414', roughness: .3, clearcoat: 1 }),
  brush: new THREE.MeshPhysicalMaterial({ color: '#dfe2e6', metalness: 1, roughness: .42 }),
  groove: new THREE.MeshStandardMaterial({ color: '#2b2b2e', metalness: .6, roughness: .5 }),
  filigree: new THREE.MeshPhysicalMaterial({ color: '#eef0f3', metalness: 1, roughness: .35 }),
};
function shellMat() {
  if (M.shell) return M.shell;
  const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
  x.fillStyle = '#f6e6d8'; x.fillRect(0, 0, 256, 256); let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 60; i++) { x.strokeStyle = ['#fffaf4', '#e9c9b0', '#f3d9c6', '#ffffff'][i % 4]; x.lineWidth = 2 + r() * 9; x.globalAlpha = .55; x.beginPath(); let px = r() * 256, py = r() * 256; x.moveTo(px, py); for (let k = 0; k < 4; k++) x.quadraticCurveTo(px + (r() - .5) * 120, py + (r() - .5) * 120, px += (r() - .5) * 90, py += (r() - .5) * 90); x.stroke(); }
  const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(.06, .25);
  return (M.shell = new THREE.MeshPhysicalMaterial({ map: tx, roughness: .3, clearcoat: 1, iridescence: .5, sheen: .4 }));
}
const lensMat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', vertexColors: true, roughness: 0, metalness: 0, transparent: true, envMapIntensity: 1.4, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false });
const edgeLineMat = new THREE.LineBasicMaterial({ color: '#7d97a6', transparent: true, opacity: .75 });
const cutLineMat = new THREE.LineBasicMaterial({ color: '#5d7e90' });
const frostMat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: .45, clearcoat: .5 });
const frostFill = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: .7, side: THREE.DoubleSide });

/* ---------------- 閃光(亮粉、鑽石的反光點) ---------------- */
// uScale = 畫面半高 ÷ tan(半視角),uSize = 閃光的實際大小(mm):每個畫面算之前更新,所以大小跟畫面解析度無關
const U = { uTime: { value: 0 }, uScale: { value: 1000 }, uSize: { value: 1.4 } };
const sparkleMats = {};
function sparkleMat(hex) {
  if (sparkleMats[hex]) return sparkleMats[hex];
  return sparkleMats[hex] = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uScale: U.uScale, uSize: U.uSize, uColor: { value: new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), .55) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float aPhase; attribute float aSpeed; attribute vec3 aDir; uniform float uTime; uniform float uScale; uniform float uSize; varying float vI;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); vec3 n = normalize(normalMatrix * aDir); vec3 v = normalize(-mv.xyz);
        float glint = pow(max(dot(n, v), 0.), 60.); float tw = pow(.5 + .5 * sin(uTime * aSpeed + aPhase), 14.);
        vI = clamp(glint * 1.6 + tw * .9, 0., 1.6); gl_PointSize = clamp(uSize * uScale / -mv.z * (.55 + vI * .6), 1., 56.); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; varying float vI;
      void main(){ vec2 p = gl_PointCoord - .5; float r = length(p); float core = smoothstep(.5, 0., r);
        float star = max(0., 1. - abs(p.x) * 14.) * smoothstep(.5, 0., abs(p.y)) + max(0., 1. - abs(p.y) * 14.) * smoothstep(.5, 0., abs(p.x));
        float a = (core * core + star * .8) * vI; if (a < .01) discard; gl_FragColor = vec4(uColor * a, a); }`,
  });
}
function sparklePoints(pts, normals, hex, seed) {
  let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const n = pts.length, pos = new Float32Array(n * 3), dir = new Float32Array(n * 3), ph = new Float32Array(n), sp = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos.set(pts[i], i * 3);
    const b = normals[i], d = new THREE.Vector3(b[0] + (rnd() - .5) * 1.4, b[1] + (rnd() - .5) * 1.4, b[2] + (rnd() - .5) * 1.4).normalize(); dir.set([d.x, d.y, d.z], i * 3);
    ph[i] = rnd() * 6.283; sp[i] = .6 + rnd() * 2.2;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
  g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1)); g.setAttribute('aSpeed', new THREE.BufferAttribute(sp, 1));
  const m = new THREE.Points(g, sparkleMat(hex)); m.renderOrder = 5; return m;
}
const glowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.22, 'rgba(255,240,246,.75)'); gr.addColorStop(1, 'rgba(255,220,236,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
// 一般混合就好:透明畫布上用相加混合,顏色會超過透明度,整塊變成白色方形
const glow = (color, size) => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, transparent: true, depthWrite: false, toneMapped: false })); s.scale.setScalar(size); return s; };

/* ---------------- 水鑽:明亮式切割(冠部有色、亭部鍍銀箔反光) ---------------- */
const GEM_TINT = { '001': '#e0284a', white: '#ffffff', pink: '#ff9ec4', gold: '#ffd34d' };
const FOIL_TINT = { '001': '#ff6b84', white: '#ffffff', pink: '#ffc2da', gold: '#ffe08a' };
function gemPart(points, twistTop) {
  const g = new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(x, y)), 16);
  if (twistTop != null) { const pos = g.attributes.position, v = new THREE.Vector3(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 16);
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); if (Math.abs(v.y - twistTop) < 1e-6) { v.applyQuaternion(q); pos.setXYZ(i, v.x, v.y, v.z); } } }
  g.rotateX(Math.PI / 2); g.computeVertexNormals(); return keep(g);
}
const crownGeo = gemPart([[0, .44], [.56, .44], [1, .08], [1, 0]], .44);
const pavGeo = gemPart([[1, 0], [1, -.03], [0, -.62]]);
const crownEdges = keep(new THREE.EdgesGeometry(crownGeo, 8));
const crownLineMat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: .6 });
const crownMats = {}, foilMats = {};
const crownMat = c => crownMats[c] || (crownMats[c] = new THREE.MeshPhysicalMaterial({ color: GEM_TINT[c], metalness: 0, roughness: 0, transparent: true, opacity: .55, envMapIntensity: 4.5, clearcoat: 1, iridescence: .6, iridescenceIOR: 1.8, flatShading: true }));
const foilMat = c => foilMats[c] || (foilMats[c] = new THREE.MeshStandardMaterial({ color: FOIL_TINT[c], metalness: 1, roughness: .06, envMapIntensity: 2.6, flatShading: true }));
function gemObject(color, seed, glints = 7) {
  const grp = new THREE.Group();
  grp.add(new THREE.Mesh(pavGeo, foilMat(color)), new THREE.Mesh(crownGeo, crownMat(color)), new THREE.LineSegments(crownEdges, crownLineMat));
  let s = 97 + seed * 13; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, pts = [], nor = [];
  for (let k = 0; k < glints; k++) { const a = rnd() * 6.283, r = .2 + rnd() * .7, z = r < .56 ? .45 : .44 - (r - .56) / .44 * .36; pts.push([Math.cos(a) * r, Math.sin(a) * r, z]); nor.push([Math.cos(a) * (r > .56 ? .9 : .25), Math.sin(a) * (r > .56 ? .9 : .25), 1]); }
  grp.add(sparklePoints(pts, nor, GEM_TINT[color], 61 + seed));
  return grp;
}

/* ---------------- 鏡片:依輪廓(極座標)建出有弧度、有厚度、邊緣倒角的鏡片 ---------------- */
const BASE_R = 130, THK = 2.5, F = THK / 2;   // 約 4 基弧、中心厚 2.5 mm
const GLITTER_Z = -THK + .7;                  // 金蔥/框線那一層:離鏡片背面 0.7 mm
const sag = (x, y) => BASE_R - Math.sqrt(Math.max(BASE_R * BASE_R - x * x - y * y, 0));
const frontZ = (x, y) => F - sag(x, y);
const SPH_C = new THREE.Vector3(0, 0, F - BASE_R);
const surfN = (x, y) => new THREE.Vector3(x, y, frontZ(x, y)).sub(SPH_C).normalize();
function lensGeometry(R) {
  const N = R.length, K = 20, CH = .35, pos = [], idx = [], rings = [];
  const ring = (frac, off, dz) => { const s = pos.length / 3; for (let i = 0; i < N; i++) { const th = 2 * Math.PI * i / N, r = R[i] * frac - off, x = r * Math.cos(th), y = r * Math.sin(th); pos.push(x, y, frontZ(x, y) + dz); } return s; };
  pos.push(0, 0, frontZ(0, 0));
  for (let k = 1; k <= K; k++) rings.push(ring(k / K, k === K ? CH : 0, 0));
  rings.push(ring(1, 0, -CH)); rings.push(ring(1, 0, -THK + CH));
  for (let k = K; k >= 1; k--) rings.push(ring(k / K, k === K ? CH : 0, -THK));
  const bc = pos.length / 3; pos.push(0, 0, frontZ(0, 0) - THK);
  for (let i = 0; i < N; i++) { const j = (i + 1) % N; idx.push(0, rings[0] + i, rings[0] + j); idx.push(rings.at(-1) + i, bc, rings.at(-1) + j); }
  for (let q = 0; q < rings.length - 1; q++) { const a = rings[q], b = rings[q + 1]; for (let i = 0; i < N; i++) { const j = (i + 1) % N; idx.push(a + i, b + i, b + j, a + i, b + j, a + j); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return keep(g);
}
const FD = {};
function frameData(code) {
  if (FD[code]) return FD[code];
  const f = FRAMES.find(x => x.code === code) || FRAMES[0];
  const N = f.r.length, step = 2 * Math.PI / N, rot = (f.rot || 0) * Math.PI / 180;
  const rr = f.r.map((_, i) => { let k = ((i * step - rot) / step) % N; if (k < 0) k += N; const i0 = Math.floor(k), w = k - i0; return f.r[i0] * (1 - w) + f.r[(i0 + 1) % N] * w; });
  const L = rr.map((r, i) => [r * Math.cos(i * step), r * Math.sin(i * step)]);
  let hp = L[0], best = -1e9; for (const p of L) { const sc = -p[0] + .45 * p[1]; if (sc > best) { best = sc; hp = p; } }
  const ty = f.hy != null ? f.hy : Math.round(hp[1] * 2) / 2;
  { let bd = 1e9; for (const p of L) { if (p[0] > 0) continue; const d = Math.abs(p[1] - ty); if (d < bd) { bd = d; hp = p; } } hp = [hp[0], ty]; }
  let ip = L[0], bi = -1e9; for (const p of L) { const sc = p[0] + .3 * p[1]; if (sc > bi) { bi = sc; ip = p; } }
  const ys = L.map(p => p[1]);
  return FD[code] = { f, rr, L, hp, ip, y0: Math.min(...ys), y1: Math.max(...ys), base: lensGeometry(rr), edges: null, band: null };
}
const inPoly = (x, y, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
// 鏡片座標:原點=鏡片中心,+x=鼻側,-x=太陽穴側,+y=上;角度 0°=鼻側、90°=上、180°=外側
function edgePt(fd, deg, frac = 1) {
  const N = fd.rr.length, a = deg * Math.PI / 180; let k = (a / (2 * Math.PI) * N) % N; if (k < 0) k += N;
  const i = Math.floor(k), w = k - i, r = fd.rr[i] * (1 - w) + fd.rr[(i + 1) % N] * w; return [r * frac * Math.cos(a), r * frac * Math.sin(a)];
}
const cutAt = (fd, deg, frac = .74) => { const a = deg * Math.PI / 180, c = edgePt(fd, deg, frac), t = [-Math.sin(a), Math.cos(a)]; return { type: 'cut', a: [c[0] - t[0] * 12, c[1] - t[1] * 12], b: [c[0] + t[0] * 12, c[1] + t[1] * 12] }; };
const arcAt = (fd, d0, d1, depth = .76) => ({ type: 'arc', p1: edgePt(fd, d0, 1.01), p2: edgePt(fd, d1, 1.01), p3: edgePt(fd, (d0 + d1) / 2, depth) });
const diaAt = (fd, deg, frac, color, size = 2.2) => ({ type: 'dia', pos: edgePt(fd, deg, frac), color, size });

/* ---- 鑽石切邊:刀面沿切線貼齊鏡面、往外緣斜下,最深 1 mm ---- */
const FACET_DEPTH = 1.0;
function facetBrush(fd, a, b) {
  const P = fd.L, d = new THREE.Vector2(b[0] - a[0], b[1] - a[1]); if (d.length() < .5) return null; d.normalize();
  let u = new THREE.Vector2(-d.y, d.x); if (u.dot(new THREE.Vector2(-a[0], -a[1])) > 0) u.negate();
  const st = ([x, y]) => [(x - a[0]) * d.x + (y - a[1]) * d.y, (x - a[0]) * u.x + (y - a[1]) * u.y];
  const beyond = P.filter(p => st(p)[1] > .3); if (beyond.length < 2) return null;
  const zc = s => frontZ(a[0] + d.x * s, a[1] + d.y * s);
  const cutZ = (s, tt, k) => zc(s) - .002 - tt * k;
  const depth = k => Math.max(...beyond.map(p => { const [s, tt] = st(p); return frontZ(p[0], p[1]) - cutZ(s, tt, k); }));
  let lo = 0, hi = 3; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (depth(m) > FACET_DEPTH) hi = m; else lo = m; }
  const k = hi, S0 = -70, S1 = 70, T = 70, NS = 96, top = 25, pos = [], idx = [];
  const P3 = (s, tt, z) => [a[0] + d.x * s + u.x * tt, a[1] + d.y * s + u.y * tt, z];
  for (let i = 0; i <= NS; i++) { const s = S0 + (S1 - S0) * i / NS; pos.push(...P3(s, 0, cutZ(s, 0, k)), ...P3(s, T, cutZ(s, T, k)), ...P3(s, T, top), ...P3(s, 0, top)); }
  for (let i = 0; i < NS; i++) for (let q = 0; q < 4; q++) { const a0 = i * 4 + q, a1 = i * 4 + (q + 1) % 4, b0 = a0 + 4, b1 = a1 + 4; idx.push(a0, b0, b1, a0, b1, a1); }
  const e0 = NS * 4; idx.push(0, 2, 1, 0, 3, 2, e0, e0 + 1, e0 + 2, e0, e0 + 2, e0 + 3);
  let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  { const v = new THREE.Vector3(), w = new THREE.Vector3(), x = new THREE.Vector3(); let vol = 0; for (let i = 0; i < idx.length; i += 3) { v.fromArray(pos, idx[i] * 3); w.fromArray(pos, idx[i + 1] * 3); x.fromArray(pos, idx[i + 2] * 3); vol += v.dot(w.cross(x)); }
    if (vol < 0) { for (let i = 0; i < idx.length; i += 3) { const tmp = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = tmp; } g.setIndex(idx); } }
  g = g.toNonIndexed(); g.computeVertexNormals();
  const br = new Brush(g); br.updateMatrixWorld(); br.userData.facet = { a, d, u, k, cutZ, st }; return br;
}
function chordPoints(fd, it) {   // 切線落在鏡片裡的那一段(畫刀痕、雷射掃過用)
  const run = []; for (let i = 0; i <= 120; i++) { const k = i / 120 * 5 - 2, x = it.a[0] + (it.b[0] - it.a[0]) * k, y = it.a[1] + (it.b[1] - it.a[1]) * k; if (inPoly(x, y, fd.L)) run.push(new THREE.Vector3(x, y, frontZ(x, y) + .05)); }
  return run;
}
function arcPoints(p1, p2, p3, n = 64) {
  const [ax, ay] = p1, [bx, by] = p2, [cx, cy] = p3, D2 = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(D2) < 1e-6) return [p1, p2];
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / D2;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / D2;
  const r = Math.hypot(ax - ux, ay - uy), A = Math.atan2(ay - uy, ax - ux), B = Math.atan2(by - uy, bx - ux), C = Math.atan2(cy - uy, cx - ux);
  const norm = x => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  let sweep = norm(B - A); if (norm(C - A) > sweep) sweep -= 2 * Math.PI;
  const out = []; for (let i = 0; i <= n; i++) { const t = A + sweep * i / n; out.push([ux + r * Math.cos(t), uy + r * Math.sin(t)]); } return out;
}
/* ---- 弧型車邊:弧線與鏡片邊緣之間挖一塊凹槽,裡面填鏡邊的顏色 ---- */
function arcRegion(fd, it) {
  const P = fd.L, n = P.length, pts = arcPoints(it.p1, it.p2, it.p3, 96);
  const runs = []; let cur = [];
  for (const p of pts) { if (inPoly(p[0], p[1], P)) cur.push(p); else { if (cur.length > 1) runs.push(cur); cur = []; } }
  if (cur.length > 1) runs.push(cur); if (!runs.length) return null;
  const run = runs.reduce((a, b) => b.length > a.length ? b : a);
  const near = q => { let bi = 0, bd = 1e9; P.forEach((p, i) => { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; if (d < bd) { bd = d; bi = i; } }); return [bi, Math.sqrt(bd)]; };
  const [iS, dS] = near(run[0]), [iE, dE] = near(run.at(-1));
  if (dS > 3 || dE > 3 || iS === iE) return null;
  const walk = dir => { const o = []; for (let i = iE; ; i = (i + dir + n) % n) { o.push(P[i]); if (i === iS) break; } return o; };
  const len = a => a.reduce((s, p, i) => i ? s + Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) : 0, 0);
  const f = walk(1), b = walk(-1);
  const reg = { arc: run, edge: len(f) < len(b) ? f : b };
  reg.zb = Math.min(...reg.arc.concat(reg.edge).map(([x, y]) => frontZ(x, y))) - .4;
  return reg;
}
function arcRecessBrush(reg) {
  const out = reg.arc.concat(reg.edge.map(([x, y]) => [x * 1.06, y * 1.06]));
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(out.map(([x, y]) => new THREE.Vector2(x, y))), { depth: 12, bevelEnabled: false });
  g.deleteAttribute('uv'); g.translate(0, 0, reg.zb); const br = new Brush(g); br.updateMatrixWorld(); return br;
}
/* ---- 鏡邊加工:金蔥=亮粉、框線=實色,在鏡片厚度中間一圈 ---- */
const glitterTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); g.fillStyle = '#7a7a7a'; g.fillRect(0, 0, 256, 256);
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 2600; i++) { const v = 120 + rnd() * 135 | 0, r = rnd() < .9 ? .8 : 1.6; g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); g.arc(rnd() * 256, rnd() * 256, r, 0, 7); g.fill(); }
  const tx = new THREE.CanvasTexture(c); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(.35, .35); tx.colorSpace = THREE.SRGBColorSpace; return tx; })();
const edgeMats = {};
function edgeMat(st) {
  if (!st) return frostFill;
  const k = st.kind + st.hex; if (edgeMats[k]) return edgeMats[k];
  return edgeMats[k] = st.kind === 'glitter'
    ? new THREE.MeshPhysicalMaterial({ color: st.hex, map: glitterTex, metalness: .35, roughness: .45, emissive: st.hex, emissiveIntensity: .35, emissiveMap: glitterTex, clearcoat: 1, clearcoatRoughness: .05, side: THREE.DoubleSide })
    : new THREE.MeshPhysicalMaterial({ color: st.hex, metalness: 0, roughness: .35, clearcoat: .8, side: THREE.DoubleSide });
}
function edgeBand(fd) {
  if (fd.band) return fd.band;
  const M0 = GLITTER_Z, R = fd.rr, N = R.length, prof = [[-.6, M0 + .02], [.03, M0 + .18], [.03, M0 - .18], [-.6, M0 - .02]], pos = [], idx = [];
  for (const [dr, dz] of prof) for (let i = 0; i < N; i++) { const th = 2 * Math.PI * i / N, r = R[i] + dr + .04, x = r * Math.cos(th), y = r * Math.sin(th); pos.push(x, y, frontZ(x, y) + dz); }
  for (let q = 0; q < prof.length - 1; q++) for (let i = 0; i < N; i++) { const j = (i + 1) % N, a = q * N, b = (q + 1) * N; idx.push(a + i, b + i, b + j, a + i, b + j, a + j); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const uv = []; for (let q = 0; q < prof.length; q++) for (let i = 0; i < N; i++) uv.push(i / N * 40, q / 3); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return fd.band = keep(g);
}
function edgeSparkles(fd, hex) {
  let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const R = fd.rr, N = R.length, pts = [], nor = [];
  for (let i = 0; i < N; i++) for (let k = 0; k < 4; k++) {
    const th = 2 * Math.PI * (i + rnd()) / N, onFront = rnd() < .55, r = R[i] + (onFront ? -rnd() * .55 : .08), x = r * Math.cos(th), y = r * Math.sin(th);
    pts.push([x, y, onFront ? frontZ(x, y) + GLITTER_Z + .05 : frontZ(x, y) + GLITTER_Z + (rnd() - .5) * .3]);
    nor.push(onFront ? [Math.cos(th) * .4, Math.sin(th) * .4, 1] : [Math.cos(th), Math.sin(th), .3]);
  }
  return sparklePoints(pts, nor, hex, 7);
}
function arcSparkles(reg, hex) {
  let s = 23; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const poly = reg.arc.concat(reg.edge), xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), want = Math.min(1500, (x1 - x0) * (y1 - y0) * 2.2);
  const pts = [], nor = [];
  for (let i = 0; i < want * 2 && pts.length < want; i++) { const x = x0 + rnd() * (x1 - x0), y = y0 + rnd() * (y1 - y0); if (inPoly(x, y, poly)) { pts.push([x, y, reg.zb + .1]); nor.push([0, 0, 1]); } }
  return sparklePoints(pts, nor, hex, 13);
}
/* ---- 切面亮面:落在刀面上的三角形畫成拋光的漸層 ---- */
const facetMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: .62, side: THREE.DoubleSide, depthWrite: false });
function addFacets(lens, g, facets) {
  const pos = g.attributes.position, idx = g.index, n = idx ? idx.count : pos.count, A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const out = [];
  for (let i = 0; i < n; i += 3) {
    A.fromBufferAttribute(pos, idx ? idx.getX(i) : i); B.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1); C.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2);
    N.crossVectors(e1.subVectors(B, A), e2.subVectors(C, A)); if (N.lengthSq() < 1e-12) continue; N.normalize(); if (Math.abs(N.z) < .5) continue;
    const cx = (A.x + B.x + C.x) / 3, cy = (A.y + B.y + C.y) / 3, cz = (A.z + B.z + C.z) / 3;
    for (const f of facets) { const [s, tt] = f.st([cx, cy]); if (tt > -.01 && Math.abs(cz - f.cutZ(s, tt, f.k)) < .03) { const o = N.z > 0 ? N : N.clone().negate(); out.push(A.clone().addScaledVector(o, .012), B.clone().addScaledVector(o, .012), C.clone().addScaledVector(o, .012)); break; } }
  }
  if (!out.length) return;
  const fg = new THREE.BufferGeometry().setFromPoints(out);
  const tv = out.map(v => Math.max(0, Math.min(...facets.map(f => { const [, tt] = f.st([v.x, v.y]); return tt < -.05 ? 1e9 : tt; })))), tmax = Math.max(1, ...tv.filter(x => x < 1e8));
  const hi = new THREE.Color('#f7fbfd'), lo = new THREE.Color('#7f9aab'), wh = new THREE.Color('#ffffff'), c = new THREE.Color(), col = new Float32Array(out.length * 3);
  tv.forEach((v, i) => { const u = Math.min(v, tmax) / tmax; c.copy(hi).lerp(lo, Math.pow(u, .8)).lerp(wh, .75 * Math.exp(-Math.pow((u - .38) / .1, 2))); col.set([c.r, c.g, c.b], i * 3); });
  fg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const fm = new THREE.Mesh(fg, facetMat); fm.renderOrder = 3; lens.add(fm);
}
function outerEdges(fd, eg) {   // 輪廓線只留鏡片外緣(更裡面的是切割接縫)
  const R = fd.rr, N = R.length, rAt = (x, y) => { let a = Math.atan2(y, x); if (a < 0) a += 2 * Math.PI; const k = a / (2 * Math.PI) * N, i = Math.floor(k) % N, w = k - Math.floor(k); return R[i] * (1 - w) + R[(i + 1) % N] * w; };
  const p = eg.attributes.position, kp = [];
  for (let i = 0; i < p.count; i += 2) {
    const ax = p.getX(i), ay = p.getY(i), bx = p.getX(i + 1), by = p.getY(i + 1);
    if (Math.hypot(ax, ay) < rAt(ax, ay) - .5 && Math.hypot(bx, by) < rAt(bx, by) - .5) continue;
    kp.push(ax, ay, p.getZ(i), bx, by, p.getZ(i + 1));
  }
  eg.dispose(); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(kp, 3)); return g;
}
/* ---- 鏡片顏色:染色=上深下淺漸層(rev 反過來)、變色=整片均勻,兩者可以疊 ---- */
const C0 = new THREE.Color('#e9f3f6'), CT = new THREE.Color(), CL = new THREE.Color(), CX = new THREE.Color();
function lensColors(lens, P) {
  const g = lens.geometry, fd = lens.userData.fd, pos = g.attributes.position, n = pos.count, out = new Float32Array(n * 4);
  const tint = P && P.tint, tk = P && P.tk != null ? P.tk : 1, lc = P && P.lens, s = P && P.s != null ? P.s : (lc ? 1 : 0);
  if (tint) CT.set(tint.hex); if (lc) CL.set(lc.hex);
  for (let i = 0; i < n; i++) {
    let a = .2; CX.copy(C0);
    if (tint) { let t = (pos.getY(i) - fd.y0) / (fd.y1 - fd.y0); if (tint.rev) t = 1 - t; const k = clamp((t - .15) / .7, 0, 1) * tk; CX.lerp(CT, k); a = .2 + .5 * k; }
    if (lc && s > 0) { CX.lerp(CL, .8 * s); a = 1 - (1 - a) * (1 - .55 * s); }
    out[i * 4] = CX.r; out[i * 4 + 1] = CX.g; out[i * 4 + 2] = CX.b; out[i * 4 + 3] = a;
  }
  return out;
}
function paint(lens, P, instant) {
  const g = lens.geometry, n = g.attributes.position.count, to = lensColors(lens, P), col = g.attributes.color;
  if (instant || !col || col.count !== n) { g.setAttribute('color', new THREE.BufferAttribute(to, 4)); lens.userData.paintTo = null; }
  else lens.userData.paintTo = to;
}
function stepPaint(lens, k) {   // 顏色慢慢換過去(每幀呼叫,換完回 false)
  const to = lens.userData.paintTo; if (!to) return false;
  const attr = lens.geometry.attributes.color, a = attr.array; let d = 0;
  for (let i = 0; i < a.length; i++) { const dv = to[i] - a[i]; a[i] += dv * k; if (Math.abs(dv) > d) d = Math.abs(dv); }
  if (d < .004) { a.set(to); lens.userData.paintTo = null; }
  attr.needsUpdate = true; return true;
}
const ev = new Evaluator(); ev.attributes = ['position', 'normal']; ev.useGroups = false;
function disposeTree(o) { o.traverse(x => { if (x.geometry && !x.geometry.userData.keep) x.geometry.dispose(); }); }
function makeLens(fd) { const m = new THREE.Mesh(keep(new THREE.BufferGeometry()), lensMat); m.userData.fd = fd; m.renderOrder = 1; return m; }
// 套上設計:items = 切邊/車邊/水鑽,edge = 鏡邊,paint = 顏色
function applyDesign(lens, D = {}) {
  const fd = lens.userData.fd, items = D.items || [];
  for (const ch of [...lens.children]) { lens.remove(ch); disposeTree(ch); }
  if (!lens.geometry.userData.keep) lens.geometry.dispose();
  const cuts = items.filter(it => it.type === 'cut').map(it => facetBrush(fd, it.a, it.b)).filter(Boolean);
  const regs = items.filter(it => it.type === 'arc').map(it => arcRegion(fd, it)).filter(Boolean);
  let geo, edges = null, facets = null;
  if (cuts.length || regs.length) {
    let res = new Brush(fd.base); res.updateMatrixWorld();
    for (const c of cuts) res = ev.evaluate(res, c, SUBTRACTION);
    if (cuts.length) { res.geometry.computeVertexNormals(); facets = cuts.map(c => c.userData.facet); edges = outerEdges(fd, new THREE.EdgesGeometry(res.geometry, 30)); }
    for (const r of regs) res = ev.evaluate(res, arcRecessBrush(r), SUBTRACTION);
    geo = res.geometry; geo.computeVertexNormals();
  } else geo = fd.base.clone();
  geo.userData = {};
  lens.geometry = geo;
  paint(lens, D.paint, true);
  if (facets) addFacets(lens, geo, facets);
  lens.add(new THREE.LineSegments(edges || fd.edges || (fd.edges = keep(new THREE.EdgesGeometry(fd.base, 30))), edgeLineMat));
  const tag = (o, part) => { o.userData.part = part; return o; };   // 拆解圖用:每個零件是哪一類
  if (D.edge) { lens.add(tag(new THREE.Mesh(edgeBand(fd), edgeMat(D.edge)), 'edge')); if (D.edge.kind === 'glitter') lens.add(tag(edgeSparkles(fd, D.edge.hex), 'edge')); }
  let gi = 0;
  for (const it of items) {
    if (it.type === 'cut') { const run = chordPoints(fd, it); if (run.length > 1) lens.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(run), cutLineMat)); }
    if (it.type === 'arc') {
      const reg = arcRegion(fd, it);
      if (reg) {
        const pts = reg.arc.concat(reg.edge.map(([x, y]) => [x * .995, y * .995]));
        const g = new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)))); g.translate(0, 0, reg.zb + .04);
        const fill = tag(new THREE.Mesh(g, edgeMat(D.edge)), 'arc'); fill.userData.anchor = reg.arc[Math.floor(reg.arc.length / 2)].concat(reg.zb); lens.add(fill);
        if (D.edge && D.edge.kind === 'glitter') lens.add(tag(arcSparkles(reg, D.edge.hex), 'arc'));
        lens.add(tag(new THREE.Line(new THREE.BufferGeometry().setFromPoints(reg.arc.map(([x, y]) => new THREE.Vector3(x, y, frontZ(x, y) + .03))), cutLineMat), 'arc'));
      }
    }
    if (it.type === 'dia') {
      const grp = gemObject(it.color, gi++), nn = surfN(it.pos[0], it.pos[1]);
      grp.position.set(it.pos[0], it.pos[1], frontZ(it.pos[0], it.pos[1])).addScaledVector(nn, .05);
      grp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nn); grp.scale.setScalar((it.size || 2.2) / 2);
      lens.add(tag(grp, 'gem'));
    }
  }
}

/* ---------------- 鏡腳(照實拍照的側面比例做的近似模型;s=離鉸鏈往後 mm,v=上下 mm) ---------------- */
const STYLE = {
  '001': { metal: 'rose', rod: 'red', deco: 'loop', tip: 'clear' },
  '002': { metal: 'rose', rod: 'rose', deco: 'paveLoop', tip: 'clear' },
  '003': { metal: 'rose', rod: 'pink', deco: 'clasp', tip: 'clear' },
  '004': { metal: 'rose', rod: 'rose', deco: 'flower', tip: 'peach' },
  '005': { metal: 'silver', rod: 'silver', deco: 'segments', tip: 'black' },
  '006': { metal: 'rose', rod: 'rose', deco: 'shell', tip: 'peach' },
  '007': { metal: 'rose', rod: 'rose', deco: 'pave', tip: 'pearl', pave: 'clear' },
  '008': { metal: 'rose', rod: 'rose', deco: 'eye', tip: 'clearPink' },
  '009': { metal: 'silver', rod: 'silver', deco: 'pave', tip: 'ice', pave: 'aqua' },
  '010': { metal: 'silver', rod: 'silver', deco: 'twist', tip: 'teal' },
};
function flat(shape, depth, mat, bevel = .25) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 24 });
  g.translate(0, 0, -depth / 2); const m = new THREE.Mesh(g, mat); m.rotation.y = Math.PI / 2; return m;
}
function tear(p, s0, s1, h, eye) {
  const L = s1 - s0; p.moveTo(s0, 0);
  if (eye) { p.bezierCurveTo(s0 + L * .3, h, s1 - L * .3, h, s1, 0); p.bezierCurveTo(s1 - L * .3, -h, s0 + L * .3, -h, s0, 0); }
  else { p.bezierCurveTo(s0 + L * .12, h, s0 + L * .5, h * 1.05, s1, h * .14); p.lineTo(s1, -h * .14); p.bezierCurveTo(s0 + L * .5, -h * 1.05, s0 + L * .12, -h, s0, 0); }
  return p;
}
function ring(s0, s1, h, w, eye) { const sh = tear(new THREE.Shape(), s0, s1, h, eye); sh.holes.push(tear(new THREE.Path(), s0 + w * 2.2, s1 - w * 1.6, h - w, eye)); return sh; }
function stone(r, s, v, x = 0) { const m = new THREE.Mesh(new THREE.OctahedronGeometry(r, 1), M.stone); m.scale.set(.6, 1, 1); m.position.set(x, v, -s); return m; }
function pave(s0, s1, R, kind) {
  const n = 12, rows = Math.floor((s1 - s0) / .85), geo = new THREE.IcosahedronGeometry(.46, 0);
  const im = new THREE.InstancedMesh(geo, M.stone.clone(), n * rows);
  const pal = kind === 'aqua' ? ['#9fe7ff', '#b9c6ff', '#ffffff', '#7fd4e8'] : ['#ffffff', '#f4f4ff', '#fffaf0'];
  const o = new THREE.Object3D(), col = new THREE.Color(); let k = 0;
  for (let r = 0; r < rows; r++) for (let i = 0; i < n; i++) {
    const a = (i + (r % 2) * .5) / n * Math.PI * 2;
    o.position.set(Math.cos(a) * R, Math.sin(a) * R, -(s0 + r * .85)); o.rotation.set(a, a * 1.7, r); o.updateMatrix();
    im.setMatrixAt(k, o.matrix); im.setColorAt(k, col.set(pal[(r * 7 + i * 3) % pal.length])); k++;
  }
  return im;
}
function taperTube(pts, rf, mat, sx = 1, seg = 120, rad = 14) {
  const curve = pts instanceof THREE.Curve ? pts : new THREE.CatmullRomCurve3(pts);
  const g = new THREE.TubeGeometry(curve, seg, 1, rad), pos = g.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i <= seg; i++) { const tt = i / seg, r = rf(tt); curve.getPointAt(tt, c);
    for (let j = 0; j <= rad; j++) { const k = i * (rad + 1) + j; v.fromBufferAttribute(pos, k).sub(c); v.x *= sx; v.multiplyScalar(r).add(c); pos.setXYZ(k, v.x, v.y, v.z); } }
  g.computeVertexNormals(); return new THREE.Mesh(g, mat);
}
const P3 = (s, v, x = 0) => new THREE.Vector3(x, v, -s);
function rrect(s0, s1, h, r, P = THREE.Shape) { const sh = new P(); sh.moveTo(s0 + r, -h); sh.lineTo(s1 - r, -h); sh.quadraticCurveTo(s1, -h, s1, -h + r); sh.lineTo(s1, h - r); sh.quadraticCurveTo(s1, h, s1 - r, h); sh.lineTo(s0 + r, h); sh.quadraticCurveTo(s0, h, s0, h - r); sh.lineTo(s0, -h + r); sh.quadraticCurveTo(s0, -h, s0 + r, -h); return sh; }
const rrectPath = (s0, s1, h, r) => rrect(s0, s1, h, r, THREE.Path);
function jewel(r, s, v, x, color = 'white') {
  const g = new THREE.Group();
  [1, -1].forEach(side => { const j = gemObject(color, Math.round(s * 7), 4); j.rotation.y = side * Math.PI / 2; j.position.set(side * x, v, -s); j.scale.setScalar(r); g.add(j); });
  return g;
}
function twistFlat(mesh, s0, s1, ang) {
  const pos = mesh.geometry.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); const k = clamp((v.x - s0) / (s1 - s0), 0, 1), a = ang * k * k * (3 - 2 * k), y = v.y, z = v.z; pos.setXYZ(i, v.x, y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)); }
  mesh.geometry.computeVertexNormals(); return mesh;
}
function buildTemple(code) {
  const leg = LEGS.find(l => l.code === code) || LEGS[0];
  const st = STYLE[leg.code] || { metal: 'rose', rod: 'rose', deco: 'none', tip: 'clear' }, L = leg.len, g = new THREE.Group();
  const mm = M[st.metal], rodM = M[st.rod], add = m => (g.add(m), m);
  const barrel = add(new THREE.Mesh(new THREE.CylinderGeometry(.85, .85, 3.4, 20), mm)); barrel.position.z = -.6;
  add(new THREE.Mesh(new THREE.CylinderGeometry(.5, .5, .35, 16), mm)).position.set(0, 1.85, -.6);
  add(flat(rrect(-.2, 4.2, 1.15, .9), 1.5, mm, .2));
  let start = 6, rf = t => .62, sx = 1;
  const taper = (r0, r1, k = .18) => t => r1 + (r0 - r1) * Math.max(0, 1 - t / k) ** 1.6;
  switch (st.deco) {
    case 'loop': {
      const blk = rrect(3.6, 10.5, 1.55, .9); blk.holes.push(rrectPath(5, 9, .5, .45)); add(flat(blk, 1.7, M.red, .2));
      add(flat(tear(new THREE.Shape(), 10, 54, 1.15), 1.25, M.red, .15));
      add(flat(ring(8.6, 55, 3.7, .5), .8, mm, .15));
      add(jewel(.85, 27.5, 0, .85)); start = 53; rf = taper(.9, .66, .08); break; }
    case 'paveLoop': {
      const bl = new THREE.Shape(); bl.moveTo(4, -1.9); bl.bezierCurveTo(20, -2.1, 45, -1.1, 66, .1); bl.lineTo(66, .7); bl.bezierCurveTo(45, -.3, 20, .5, 4, 1.9); bl.lineTo(4, -1.9); add(flat(bl, 1.5, mm, .3));
      const top = new THREE.CatmullRomCurve3([P3(8, .6), P3(18, 2.8), P3(34, 3.3), P3(52, 2.1), P3(64, .9), P3(68, .2)]);
      add(new THREE.Mesh(new THREE.TubeGeometry(top, 90, .42, 10), mm));
      const fil = new THREE.CatmullRomCurve3([P3(11, .5), P3(20, 2.1), P3(34, 2.5), P3(50, 1.5), P3(62, .55)]);
      add(taperTube(fil, t => .55 * Math.sin(Math.PI * Math.min(1, t * 1.02)) + .12, M.filigree, .45, 90, 10));
      for (let i = 0; i < 26; i++) { const p = fil.getPointAt(.04 + i * .035); add(stone(.28, -p.z, p.y, .3)); add(stone(.28, -p.z, p.y, -.3)); }
      start = 66; rf = t => .52; break; }
    case 'clasp': {
      const fr = rrect(9.5, 38.5, 2.05, 1.2); fr.holes.push(rrectPath(10.4, 37.4, 1.4, .8)); add(flat(fr, 1.4, mm, .22));
      const ax = add(new THREE.Mesh(new THREE.CylinderGeometry(.5, .5, 34, 12), mm)); ax.rotation.x = Math.PI / 2; ax.position.z = -20.5;
      add(flat(rrect(35.5, 40, 2.1, 1), 2.7, mm, .25));
      add(jewel(1.55, 23.5, 1.9, .9)); add(jewel(1.55, 23.5, -1.9, .9));
      start = 39.6; rf = taper(1.3, .58, .3); sx = .9; break; }
    case 'flower': {
      const fox = new THREE.Shape(); fox.moveTo(5.5, -.4); fox.lineTo(9.6, 3.9); fox.lineTo(11.6, 1.9); fox.lineTo(14.6, 3.7); fox.lineTo(16.2, .3); fox.lineTo(11.2, -3); fox.lineTo(5.5, -.4); add(flat(fox, 1.1, mm, .2));
      const en = (pts, x) => { const sh = new THREE.Shape(); sh.moveTo(...pts[0]); pts.slice(1).forEach(q => sh.lineTo(...q)); const m = add(flat(sh, .25, M.red, .05)); m.position.x = x; };
      [1, -1].forEach(sd => { en([[9.3, 3.1], [10.9, 1.4], [8.4, .7]], sd * .72); en([[14.2, 2.9], [15.3, .7], [12.6, 1.2]], sd * .72); en([[9.4, -.4], [12.9, -.2], [11.2, -2.2]], sd * .72); });
      add(jewel(.85, 11.4, .5, .75, '001'));
      for (const ph of [0, Math.PI]) { const q = []; for (let i = 0; i <= 60; i++) { const k = i / 60; q.push(P3(16 + 18 * k, 2.3 * Math.sin(ph + k * Math.PI * 3) * (1 - .45 * k) + .3 * k, .55 * Math.cos(ph + k * Math.PI * 3))); } add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(q), 120, .34, 8), mm)); }
      start = 31; rf = taper(1.25, 1.0, .3); sx = .42; break; }
    case 'segments': {
      const bar = new THREE.Shape(); bar.moveTo(3, -1.6); bar.lineTo(36, -1.6); bar.bezierCurveTo(46, -1.6, 52, -.6, 60, -.55); bar.lineTo(60, .55); bar.bezierCurveTo(52, .6, 46, 1.6, 36, 1.6); bar.lineTo(3, 1.6); bar.lineTo(3, -1.6); add(flat(bar, 1.25, M.brush, .2));
      [14.5, 24, 33.5].forEach(s => add(new THREE.Mesh(new THREE.BoxGeometry(1.75, 3.45, .22), M.groove)).position.z = -s);
      start = 59; rf = t => .62; sx = .7; break; }
    case 'shell': {
      const nb = add(new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), mm)); nb.scale.set(1.25, 2.1, 2.3); nb.position.z = -8.5;
      const c1 = add(new THREE.Mesh(new THREE.CylinderGeometry(.7, 1.1, 3, 16), mm)); c1.rotation.x = Math.PI / 2; c1.position.z = -5.4;
      const nk = add(new THREE.Mesh(new THREE.CylinderGeometry(.75, .9, 2.4, 16), mm)); nk.rotation.x = Math.PI / 2; nk.position.z = -11.4;
      const col = add(new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 2.4, 20), mm)); col.rotation.x = Math.PI / 2; col.position.z = -13.4;
      add(jewel(.42, 13.4, .55, 1.25)); add(jewel(.42, 13.4, -.55, 1.25));
      add(flat(ring(14.6, 62, 2.7, .42), 1, mm, .15));
      add(flat(tear(new THREE.Shape(), 16.2, 50, 2.15), .7, shellMat(), .1));
      start = 60; rf = t => .55; break; }
    case 'pave': {
      const aqua = st.pave === 'aqua', ps = aqua ? 15.5 : 13, pe = aqua ? 45 : 42.5;
      const sl = add(new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.7, ps - 6.5, 20), mm)); sl.rotation.x = Math.PI / 2; sl.position.z = -(6.5 + ps) / 2;
      if (aqua) { const cr = add(new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.75, 1.2, 20), M.champ)); cr.rotation.x = Math.PI / 2; cr.position.z = -(ps - .6); }
      const c = add(new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, pe - ps, 24), aqua ? M.ice : M.pearl)); c.rotation.x = Math.PI / 2; c.position.z = -(ps + pe) / 2;
      add(pave(ps + .4, pe - .2, 1.62, st.pave));
      const ribs = aqua ? 3 : 2; for (let i = 0; i < ribs; i++) { const tr = add(new THREE.Mesh(new THREE.TorusGeometry(1.45, .55, 14, 32), mm)); tr.position.z = -(pe + .6 + i * 1.15); }
      const bk = add(new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, ribs * 1.15, 20), mm)); bk.rotation.x = Math.PI / 2; bk.position.z = -(pe + ribs * 1.15 / 2);
      const cn = add(new THREE.Mesh(new THREE.CylinderGeometry(1.5, .5, 3.6, 20), mm)); cn.rotation.x = Math.PI / 2; cn.position.z = -(pe + ribs * 1.15 + 1.8);
      start = pe + ribs * 1.15 + 3.4; rf = t => .5; break; }
    case 'eye': {
      add(flat(ring(8.5, 43, 3.4, .55, true), 1, mm, .18));
      add(jewel(2.1, 25.5, 0, .5));
      [[-1, 1], [1, 1], [-1, -1], [1, -1]].forEach(([a, b]) => [1, -1].forEach(sd => add(new THREE.Mesh(new THREE.SphereGeometry(.28, 8, 6), mm)).position.set(sd * .75, b * 1.55, -(25.5 + a * 1.55))));
      start = 42; rf = taper(.85, .58, .1); break; }
    case 'twist': {
      const bl = add(flat(tear(new THREE.Shape(), 3.5, 21, 2.1), 1.1, M.brush, .25)); twistFlat(bl, 9, 21, 1.3);
      add(flat(ring(18.5, 27.5, 1.55, .38, true), .8, M.silver, .12));
      add(jewel(.62, 22.8, .1, .6));
      add(taperTube(new THREE.CatmullRomCurve3([P3(25.5, -.3), P3(29, .2), P3(36, .1)]), t => 1.0 - .4 * t, M.silver, .55, 30, 12));
      start = 34; rf = t => .62; break; }
  }
  const pts = [[0, start], [0, start + 30], [-.6, L - 42], [-3, L - 31], [-12, L - 19], [-22, L - 10], [-28, L - 3]].map(([y, s]) => new THREE.Vector3(0, y, -s));
  const curve = new THREE.CatmullRomCurve3(pts);
  g.add(taperTube(curve, rf, rodM, sx, 200, 14));
  const tp = []; for (let i = 0; i <= 24; i++) tp.push(curve.getPointAt(.68 + .32 * i / 24));
  const tipM = M[st.tip], tipCurve = new THREE.CatmullRomCurve3(tp);
  g.add(taperTube(tipCurve, t => 1.15 + .75 * t * t, tipM, .72, 80, 16));
  const cap = new THREE.Mesh(new THREE.SphereGeometry(1.9, 16, 12), tipM); cap.scale.set(.72, 1, 1); cap.position.copy(tp[tp.length - 1]); g.add(cap);
  g.userData.len = L;
  return g;
}

/* ---------------- 一副眼鏡:兩片鏡片+樁頭+中樑+鼻墊+鏡腳 ---------------- */
function buildPair(frameCode, legCode, design) {
  const fd = frameData(frameCode), leg = legCode ? LEGS.find(l => l.code === legCode) : null;
  const B = leg ? leg.bridge : 17, cx = fd.f.w / 2 + B / 2, hp = fd.hp, ip = fd.ip;
  const metalM = M[leg && (STYLE[leg.code] || {}).metal === 'silver' ? 'silver' : 'rose'];
  const glasses = new THREE.Group(), lenses = [], pivots = [], bridgeEnds = [];
  [-1, 1].forEach(side => {
    const lens = makeLens(fd); lens.position.x = side * cx; lens.scale.x = -side; lens.rotation.set(.1, side * .08, 0);
    glasses.add(lens); lenses.push(lens); lens.updateMatrixWorld();
    const W = (x, y, z) => lens.localToWorld(new THREE.Vector3(x, y, z));
    if (leg) {
      const hx = hp[0], hy = hp[1], zf = frontZ(hx + 2.6, hy), nW = surfN(hx + 2.6, hy).transformDirection(lens.matrixWorld);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.4, .8), metalM); plate.position.copy(W(hx + 2.6, hy, zf + .45)); plate.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nW); glasses.add(plate);
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(.7, .7, .5, 16), metalM); screw.position.copy(W(hx + 3.6, hy, zf + .95)); screw.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), nW); glasses.add(screw);
      const zh = frontZ(hx, hy) - THK / 2;
      glasses.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([W(hx + .6, hy, zf + .45), W(hx - .6, hy, frontZ(hx, hy) + .3), W(hx - 1.7, hy, zh), W(hx - 2.2, hy, zh - 1.2)]), 16, 1.05, 10), metalM));
      const pv = new THREE.Group(); pv.position.copy(W(hx - 2.2, hy, zh - 1.2)); pv.userData.side = side; pv.add(buildTemple(leg.code)); glasses.add(pv); pivots.push(pv);
    }
    const bz = frontZ(ip[0], ip[1]) - THK;
    { const by = ip[1] - 2, ze = frontZ(ip[0], by), zh = ze - THK / 2, on = x => W(x, by, frontZ(x, by) + .75);
      const tip = ip[0] - 5.5, sx = ip[0] - 3.4, nW = surfN(sx, by).transformDirection(lens.matrixWorld);
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(.65, .65, .5, 16), metalM); screw.position.copy(W(sx, by, frontZ(sx, by) + 1.45)); screw.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), nW); glasses.add(screw);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(.75, 16, 12), metalM); cap.position.copy(on(tip)); glasses.add(cap);
      glasses.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([W(ip[0] + .2, by, ze + .3), W(ip[0] + 1.2, by, zh), W(ip[0] + 1.2, by - 1.5, bz - .6)]), 12, .6, 10), metalM));
      bridgeEnds.push([on(tip), on(ip[0] - 3.6), on(ip[0] - 1.6), W(ip[0] + .3, by, ze + .8)]); }
    const padAt = W(ip[0] + 1, ip[1] - 14, bz - 5);
    const pad = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), M.clear); pad.scale.set(1.2, 4, 2.6); pad.position.copy(padAt); pad.rotation.z = side * .35; glasses.add(pad);
    const a0 = W(ip[0] + 1.2, ip[1] - 3.5, bz - .6);
    glasses.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([a0, a0.clone().add(new THREE.Vector3(side * -.4, -5, -2.5)), padAt.clone().add(new THREE.Vector3(0, 2, 1))]), 20, .35, 8), metalM));
  });
  const [e0, e1] = bridgeEnds, b0 = e0[3], b1 = e1[3], mid = b0.clone().lerp(b1, .5);
  glasses.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([...e0, b0.clone().lerp(mid, .5).add(new THREE.Vector3(0, 3, .4)), b1.clone().lerp(mid, .5).add(new THREE.Vector3(0, 3, .4)), ...e1.slice().reverse()]), 90, .75, 12), metalM));
  for (const l of lenses) applyDesign(l, design || {});
  const pair = { group: glasses, lenses, pivots, fold(f) { for (const pv of pivots) { const s = pv.userData.side; pv.rotation.y = -s * (.06 - f * 1.6); } if (pivots[1]) pivots[1].children[0].position.y = f * 1.6; } };
  pair.fold(0);
  return pair;
}

/* =================================================================
   畫面(view):每個 data-bg3d 元素一個,共用上面那個渲染器
   ================================================================= */
const views = [];
const SIZE = { w: 1, h: 1 };
function addLights(scene, k = 1.4) {
  const key = new THREE.DirectionalLight(0xffffff, k); key.position.set(120, 200, 160); scene.add(key);
  scene.add(new THREE.HemisphereLight(0xfff6ee, 0xd8cbbd, .6));
  return key;
}
function newView(el, key) {
  const cv = document.createElement('canvas'); cv.className = 'bg-3d-cv'; cv.setAttribute('aria-hidden', 'true');
  el.appendChild(cv); el.classList.add('has-3d');
  const host = el.closest('[data-bg3d-host]'); if (host) host.classList.add('has-3d');
  const scene = new THREE.Scene(); scene.environment = ENV;
  const v = { el, key, cv, ctx: cv.getContext('2d'), scene, camera: new THREE.PerspectiveCamera(30, 1, 1, 5000), root: new THREE.Group(),
    w: 0, h: 0, near: false, built: false, dirty: true, anim: true, user: { x: 0, y: 0 }, sparkle: 1.4, light: null, fitArgs: null,
    dpr: key === 'parts' || key === 'portal' ? Math.min(DPR, 1.25) : DPR };   // 佔滿整個畫面的兩格降解析度,否則手機會燙
  scene.add(v.root); v.light = addLights(scene);
  views.push(v); return v;
}
// 讓 [cx,cy,cz] 為中心、半寬 hw、半高 hh 的範圍剛好塞進畫面
function fit(v, cx, cy, cz, hw, hh) {
  v.fitArgs = [cx, cy, cz, hw, hh];
  if (!v.w) return;
  const asp = v.w / v.h, vf = v.camera.fov * Math.PI / 180, tv = Math.tan(vf / 2), th = tv * asp;
  const d = Math.max(hw / th, hh / tv);
  v.camera.aspect = asp; v.camera.position.set(cx, cy, cz + d); v.camera.lookAt(cx, cy, cz);
  v.camera.near = Math.max(.05, d / 40); v.camera.far = d * 20; v.camera.updateProjectionMatrix();
  v.dirty = true;
}
function resize(v) {
  const r = v.el.getBoundingClientRect(), w = Math.round(r.width * v.dpr), h = Math.round(r.height * v.dpr);
  if (!w || !h || (w === v.w && h === v.h)) return;
  v.w = w; v.h = h; v.cv.width = w; v.cv.height = h;
  if (v.fitArgs) fit(v, ...v.fitArgs);
  if (w > SIZE.w || h > SIZE.h) { SIZE.w = Math.max(SIZE.w, w); SIZE.h = Math.max(SIZE.h, h); renderer.setSize(SIZE.w, SIZE.h, false); }
  v.dirty = true;
}
function draw(v) {
  renderer.setViewport(0, 0, v.w, v.h); renderer.setScissor(0, 0, v.w, v.h); renderer.setScissorTest(true);
  U.uScale.value = v.h / 2 / Math.tan(v.camera.fov * Math.PI / 360); U.uSize.value = v.sparkle;
  renderer.render(v.scene, v.camera);
  v.ctx.clearRect(0, 0, v.w, v.h);
  v.ctx.drawImage(renderer.domElement, 0, SIZE.h - v.h, v.w, v.h, 0, 0, v.w, v.h);
}
// 拖曳旋轉:左右轉、上下微傾。touch-action: pan-y,手機上下滑照樣捲頁
function bindDrag(v) {
  const el = v.el; let st = null;
  el.addEventListener('pointerdown', e => { if (e.button) return; st = { x: e.clientX, y: e.clientY, ux: v.user.x, uy: v.user.y }; el.classList.add('is-drag'); });
  el.addEventListener('pointermove', e => { if (!st) return; v.user.y = st.uy + (e.clientX - st.x) * .012; v.user.x = clamp(st.ux + (e.clientY - st.y) * .006, -.6, .6); v.dirty = true; });
  const end = () => { st = null; el.classList.remove('is-drag'); };
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => el.addEventListener(t, end));
}
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const pressedIndex = (sel) => { const b = document.querySelector(sel + ' [aria-pressed="true"]'); return b ? +b.getAttribute('data-i') : 0; };

/* ---------- 顏色資料(跟 js/beauty-glasses.js 的色票同一個順序) ---------- */
const EDGE = {
  glitter: [{ hex: '#d8b465' }, { hex: '#cfd4dc' }, { hex: '#d99a86' }],                       // 金蔥、銀蔥、玫蔥
  border: ['#6b4a33', '#9aa3ab', '#1f1f22', '#8e1f2a', '#e8c9a0', '#2e6f9e'].map(hex => ({ hex })), // B1～B6
};
const TINT = ['#e8a0b0', '#e8a0b0', '#9e9ea8', '#b08ec0', '#a090a8', '#9880c8', '#c09060', '#80a8c8', '#c090a0'].map((hex, i) => ({ hex, rev: i === 1 }));
const LENS = ['#e882a0', '#555555', '#c49a30', '#2a6ea8', '#7046a8'].map(hex => ({ hex }));

/* ---------- 靈感作品:四種提案照文案組出來 ---------- */
const LOOKS = [
  { frame: '001', leg: '007', label: '晨曦流光：月花粉漸層、金蔥鏡邊、白鑽點綴',
    design: fd => ({ paint: { tint: { hex: '#e8a0b0' } }, edge: { kind: 'glitter', hex: '#d8b465' }, items: [diaAt(fd, 126, .78, 'white', 4.2), diaAt(fd, 108, .85, 'white', 3.2), diaAt(fd, 143, .86, 'white', 2.8)] }) },
  { frame: '006', leg: '009', label: '星河絮語：冰晶紫變色、銀蔥鏡邊、鑽石切邊',
    design: fd => ({ paint: { lens: { hex: '#7046a8' }, s: .85 }, edge: { kind: 'glitter', hex: '#cfd4dc' }, items: [cutAt(fd, 140, .72)] }) },
  { frame: '009', leg: '005', label: '稜光之境：玄川灰染色、玄月黑框線、多刀鑽石切邊',
    design: fd => ({ paint: { tint: { hex: '#9e9ea8' } }, edge: { kind: 'border', hex: '#1f1f22' }, items: [cutAt(fd, 150, .72), cutAt(fd, 215, .76), cutAt(fd, 40, .8)] }) },
  { frame: '004', leg: '004', label: '暮色幻境：夕月映漸層、丹夜紅框線、弧型車邊、粉鑽',
    design: fd => ({ paint: { tint: { hex: '#c090a0' } }, edge: { kind: 'border', hex: '#8e1f2a' }, items: [arcAt(fd, 200, 262, .72), diaAt(fd, 120, .78, 'pink', 4.2), diaAt(fd, 103, .85, 'pink', 3.2)] }) },
];

/* ---------- 各區塊的 3D ---------- */
const SPECS = {
  /* 主視覺:整副眼鏡,鏡腳從收合打開;旁邊漂著四色水鑽與亮粉 */
  hero(v) {
    const fd = frameData('001');
    const pair = buildPair('001', '007', { paint: { tint: { hex: '#e8a0b0' } }, edge: { kind: 'glitter', hex: '#d8b465' },
      items: [cutAt(fd, 150, .74), diaAt(fd, 118, .78, 'pink', 4.2), diaAt(fd, 101, .84, 'white', 3.2), diaAt(fd, 133, .86, 'gold', 2.8)] });
    const g = new THREE.Group(); g.add(pair.group); g.position.y = 14; v.root.add(g);
    const floaters = [];
    [['white', -62, 70, -30, 9], ['pink', 66, 54, 10, 7], ['001', -58, -22, 30, 6], ['gold', 60, -40, -20, 8], ['pink', -20, 92, -60, 5], ['white', 30, -70, 20, 6]].forEach(([c, x, y, z, s], i) => {
      const gm = gemObject(c, 30 + i, 9); gm.scale.setScalar(s); gm.position.set(x, y, z); gm.userData = { y, ph: i * 1.3, sp: .5 + i * .07 }; v.root.add(gm); floaters.push(gm);
    });
    { let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, pts = [], nor = [];
      for (let i = 0; i < 160; i++) { pts.push([(rnd() - .5) * 220, (rnd() - .5) * 280, (rnd() - .5) * 160 - 40]); nor.push([rnd() - .5, rnd() - .5, 1]); }
      v.root.add(sparklePoints(pts, nor, '#ffc4dc', 99)); }
    v.sparkle = 1.6;
    fit(v, 0, 4, -10, 76, 96);
    v.root.rotation.x = .08;
    let t0 = null;
    v.update = t => {
      if (t0 == null) t0 = t;
      const k = REDUCE ? 1 : ease(clamp((t - t0 - .3) / 1.8, 0, 1));
      pair.fold(1 - k); g.position.y = 14 - (1 - k) * 18; g.scale.setScalar(.85 + .15 * k);
      g.rotation.y = (REDUCE ? -.35 : -.35 + Math.sin(t * .4) * .45) + v.user.y; g.rotation.x = v.user.x;
      floaters.forEach(f => { f.position.y = f.userData.y + Math.sin(t * f.userData.sp + f.userData.ph) * 5; f.rotation.y = t * f.userData.sp; f.rotation.x = .6 + Math.sin(t * .7 + f.userData.ph) * .3; });
      return k < 1;
    };
    return '可拖曳旋轉的美妝眼鏡 3D 模型:月花粉漸層、金蔥鏡邊、鑽石切邊與水鑽';
  },
  /* 靈感作品:照四種提案組出來的整副眼鏡,斜四十五度慢慢轉 */
  look(v) {
    const L = LOOKS[+v.el.getAttribute('data-look') || 0], fd = frameData(L.frame);
    const pair = buildPair(L.frame, L.leg, L.design(fd)); v.root.add(pair.group);
    fit(v, 0, 2, -40, 66, 84);
    const ph = (+v.el.getAttribute('data-look') || 0) * 1.7;
    const inH = SCROLLFX && v.el.closest('[data-bg-hscroll]');   // 橫向畫廊裡:滑到畫面中間時剛好轉成正面
    v.update = t => {
      let y = -.6 + Math.sin(t * .35 + ph) * .4;
      if (inH) {
        const r = v.el.getBoundingClientRect(), off = clamp(((r.left + r.width / 2) / innerWidth - .5) * 2, -1.6, 1.6);
        y = -off * 1.05 + Math.sin(t * .5 + ph) * .14 * (1 - Math.min(1, Math.abs(off)));
      }
      pair.group.rotation.y = (REDUCE ? -.6 : y) + v.user.y; pair.group.rotation.x = .12 + v.user.x;
      return !!inH;
    };
    return '3D 示意:' + L.label;
  },
  /* 鑽石切邊:雷射沿切線掃過,一刀一刀削出切面,再轉動讓切面反光 */
  cut(v) {
    const fd = frameData('003'), lens = makeLens(fd), hold = new THREE.Group(); v.root.add(hold);
    const cuts = [cutAt(fd, 148, .72), cutAt(fd, 32, .78), cutAt(fd, 218, .74)];
    const laser = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffffff' })), dot = glow('#ffd6ea', 7);
    hold.add(lens, laser, dot); v.sparkle = .9;   // 雷射跟鏡片同一層,鏡片重建時不會被一起清掉
    fit(v, 0, 0, -1, fd.f.w / 2 + 3, fd.f.h / 2 + 3);
    let shown = -1, t0 = null; const CYCLE = 10;
    const setN = n => { if (n === shown) return; shown = n; applyDesign(lens, { items: cuts.slice(0, n) }); };
    v.reset = () => { t0 = null; };
    v.update = t => {
      if (t0 == null) t0 = t;
      const p = REDUCE ? CYCLE - 1 : (t - t0) % CYCLE;
      let n = 0, sweep = -1, which = 0;
      for (let i = 0; i < cuts.length; i++) { const s = .8 + i * 2; if (p >= s + 1.1) n = i + 1; else if (p >= s) { sweep = (p - s) / 1.1; which = i; } }
      setN(n);
      if (sweep >= 0) {
        const run = chordPoints(fd, cuts[which]), m = Math.max(2, Math.round(run.length * sweep));
        laser.geometry.dispose(); laser.geometry = new THREE.BufferGeometry().setFromPoints(run.slice(0, m)); laser.visible = dot.visible = true;
        dot.position.copy(run[m - 1]); dot.position.z += .3;
      } else laser.visible = dot.visible = false;
      hold.rotation.y = (REDUCE ? .35 : .35 + Math.sin(t * .55) * .4) + v.user.y; hold.rotation.x = -.18 + v.user.x;
      v.light.position.set(Math.sin(t * .7) * 200, 160, 140);
    };
    return '3D 示意:鑽石切邊在鏡片邊緣削出斜切面';
  },
  /* 弧型車邊:先畫出圓弧,再挖出凹槽填入亮粉 */
  arc(v) {
    const fd = frameData('008'), lens = makeLens(fd), hold = new THREE.Group(); v.root.add(hold);
    const edge = { kind: 'glitter', hex: '#d99a86' };
    const arcs = [arcAt(fd, 198, 258, .72), arcAt(fd, 40, 95, .8)];
    const pen = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffffff' })), dot = glow('#ffd6ea', 7);
    hold.add(lens, pen, dot); v.sparkle = .9;
    fit(v, 0, 0, -1, fd.f.w / 2 + 3, fd.f.h / 2 + 3);
    let shown = -1, t0 = null; const CYCLE = 8;
    const setN = n => { if (n === shown) return; shown = n; applyDesign(lens, { edge, items: arcs.slice(0, n) }); };
    v.reset = () => { t0 = null; };
    v.update = t => {
      if (t0 == null) t0 = t;
      const p = REDUCE ? CYCLE - 1 : (t - t0) % CYCLE;
      let n = 0, draw = -1, which = 0;
      for (let i = 0; i < arcs.length; i++) { const s = .8 + i * 2.4; if (p >= s + 1.3) n = i + 1; else if (p >= s) { draw = (p - s) / 1.3; which = i; } }
      setN(n);
      if (draw >= 0) {
        const a = arcs[which], run = arcPoints(a.p1, a.p2, a.p3, 80).filter(([x, y]) => inPoly(x, y, fd.L)).map(([x, y]) => new THREE.Vector3(x, y, frontZ(x, y) + .05));
        const m = Math.max(2, Math.round(run.length * draw));
        pen.geometry.dispose(); pen.geometry = new THREE.BufferGeometry().setFromPoints(run.slice(0, m)); pen.visible = dot.visible = true;
        dot.position.copy(run[m - 1]); dot.position.z += .3;
      } else pen.visible = dot.visible = false;
      hold.rotation.y = (REDUCE ? -.3 : -.3 + Math.sin(t * .5) * .4) + v.user.y; hold.rotation.x = -.15 + v.user.x;
      v.light.position.set(Math.cos(t * .6) * 200, 160, 140);
    };
    return '3D 示意:弧型車邊在鏡片上車出圓弧凹槽,填入亮粉';
  },
  /* 鏡緣:跟著色票換金蔥/框線 */
  edge(v) {
    const fd = frameData('006'), lens = makeLens(fd); v.root.add(lens);
    v.sparkle = 1.1;
    const sync = () => {
      const tab = document.querySelector('[data-bg-edge-tab][aria-selected="true"]'), kind = tab ? tab.getAttribute('data-bg-edge-tab') : 'glitter';
      const it = EDGE[kind][pressedIndex('[data-bg-edge-list]')] || EDGE[kind][0];
      applyDesign(lens, { edge: { kind, hex: it.hex } }); v.dirty = true;
    };
    document.getElementById('edge').addEventListener('click', e => { if (e.target.closest('[data-bg-edge-tab], .bg-swatch')) sync(); });
    sync();
    fit(v, 0, 0, -1, fd.f.w / 2 - 2, fd.f.h / 2);
    v.update = t => { lens.rotation.y = (REDUCE ? .4 : Math.sin(t * .45) * .75) + v.user.y; lens.rotation.x = -.12 + Math.sin(t * .3) * .12 + v.user.x; };
    return '可拖曳旋轉的鏡片 3D 模型,鏡緣顏色跟著上方的選擇改變';
  },
  /* 貼鑽:一顆鑽一個畫面 */
  gem(v) {
    const c = v.el.getAttribute('data-gem') || 'white', gm = gemObject(c, c.length * 3, 16); gm.scale.setScalar(.92); v.root.add(gm);
    v.sparkle = .32; fit(v, 0, 0, 0, 1.45, 1.45);
    const ph = c.length;
    v.update = t => { gm.rotation.z = (REDUCE ? 0 : t * .5) + v.user.y; gm.rotation.x = -.75 + Math.sin(t * .8 + ph) * .25 + v.user.x; gm.rotation.y = Math.sin(t * .6 + ph) * .3; };
    return null;
  },
  /* 染色:跟著色票換,顏色慢慢暈過去 */
  tint(v) {
    const fd = frameData('001'), lens = makeLens(fd); v.root.add(lens);
    const cur = () => ({ tint: TINT[pressedIndex('[data-bg-tint-list]')] || TINT[0] });   // 模型建好之前就點過色票的話,照目前選的
    applyDesign(lens, { paint: cur() });
    document.querySelector('[data-bg-tint-list]').addEventListener('click', e => { if (!e.target.closest('.bg-swatch')) return; paint(lens, cur()); v.dirty = true; });
    fit(v, 0, 0, -1, fd.f.w / 2 + 7, fd.f.h / 2 + 7);
    v.update = t => { const ch = stepPaint(lens, .08); lens.rotation.y = (REDUCE ? .25 : Math.sin(t * .4) * .45) + v.user.y; lens.rotation.x = Math.sin(t * .33) * .1 + v.user.x; return ch; };
    return '可拖曳旋轉的染色鏡片 3D 模型,顏色跟著上方的選擇改變';
  },
  /* 變色:戶外時太陽亮起、鏡片慢慢轉色 */
  pc(v) {
    const fd = frameData('008'), lens = makeLens(fd); v.root.add(lens);
    const sun = glow('#ffe2a0', 44); sun.position.set(24, 22, -30); v.scene.add(sun);
    const state = () => {
      const w = document.querySelector('[data-bg-pc-where][aria-selected="true"]'), out = !w || w.getAttribute('data-bg-pc-where') === 'out';
      return { out, P: { lens: LENS[pressedIndex('[data-bg-pc-lens]')], s: out ? 1 : 0 } };   // 變色與染色不能同時做,這裡只有變色
    };
    let S = state(); applyDesign(lens, { paint: S.P });
    document.getElementById('photochromic').addEventListener('click', e => { if (!e.target.closest('[data-bg-pc-where], .bg-chip')) return; S = state(); paint(lens, S.P); v.dirty = true; });
    fit(v, 0, 0, -1, fd.f.w / 2 + 7, fd.f.h / 2 + 7);
    let sunK = S.out ? 1 : 0, lastKey = '';
    // 捲動版:太陽跟著捲動從左下升到右上,鏡片照捲動進度轉色(往回捲就退色)。
    // 進度由 js/beauty-glasses.js 寫在 #photochromic 的 bgP
    const sec = document.getElementById('photochromic'), byScroll = SCROLLFX && sec.querySelector('[data-bg-pc-track]');
    v.update = t => {
      let ch;
      if (byScroll) {
        const s = smooth(.28, .72, sec.bgP || 0); sunK = s;
        sun.position.set(-34 + 58 * s, -46 + 68 * s, -30);
        const st = state(), key = pressedIndex('[data-bg-pc-lens]') + '|' + Math.round(s * 40);
        if (key !== lastKey) { lastKey = key; paint(lens, Object.assign({}, st.P, { s }), true); ch = true; }
        lens.userData.paintTo = null;
      } else {
        sunK += ((S.out ? 1 : 0) - sunK) * .05;
        ch = stepPaint(lens, .035);   // 變色比染色慢,像真的在轉
      }
      sun.material.opacity = sunK * (.75 + Math.sin(t * 1.3) * .1); sun.visible = sunK > .02;
      v.light.intensity = 1.1 + sunK * .9; v.light.color.setRGB(1, 1 - sunK * .08, 1 - sunK * .2);
      lens.rotation.y = (REDUCE ? -.25 : Math.sin(t * .4) * .45) + v.user.y; lens.rotation.x = Math.sin(t * .33) * .1 + v.user.x;
      return ch;
    };
    return '可拖曳旋轉的變色鏡片 3D 模型,切換室內與戶外會看到鏡片轉色';
  },
  /* 鏡腳:十款排成一圈的 3D 旋轉木馬。轉到正前方的那一款放大、下方顯示資訊;
     拖曳 / 箭頭 / 點下方照片都能轉;沒人操作時每 3.5 秒自動換下一款 */
  leg(v) {
    const figs = [...document.querySelectorAll('.bg-legs [data-leg]')];
    const codes = figs.map(f => f.getAttribute('data-leg'));
    const N = codes.length, STEP = Math.PI * 2 / N, R = 270;   // 相鄰兩款的弦長 2R·sin(π/N) ≈ 167 > 鏡腳長 146,不會互撞
    const AUTO = 3.5, IDLE = 8;
    const ring = new THREE.Group(); v.root.add(ring);
    const slots = codes.map((code, i) => {
      const slot = new THREE.Group(), a = i * STEP;
      slot.position.set(Math.sin(a) * R, 0, Math.cos(a) * R); slot.rotation.y = a;   // 側面朝外
      const tp = buildTemple(code), L = tp.userData.len;
      const inner = new THREE.Group(); inner.rotation.y = Math.PI / 2;                // 鏡腳長軸轉成左右向
      tp.position.set(0, 14, L / 2); inner.add(tp); slot.add(inner);                   // 長度置中;鉸鏈 y=0、耳彎往下約 28 → 往上 14
      ring.add(slot); return slot;
    });
    // 正前方那一款的資訊:編號、型號、長度,以及下方照片圖說上原本就有的標註(例如「鈦」)
    const no = v.el.querySelector('[data-bg-leg-no]'), meta = v.el.querySelector('[data-bg-leg-meta]'), info = v.el.querySelector('.bg-leg3d-info');
    const tagOf = f => ((f.querySelector('figcaption') || {}).textContent || '').replace(/^\s*No\.\s*\d+\s*/, '').trim();
    let idx = 0, ang = 0, front = -1, lastT = 0, touched = -1e9, nextAuto = 0;
    const mod = n => ((n % N) + N) % N;
    const setFront = k => {
      if (k === front) return; front = k;
      const code = codes[k], leg = LEGS.find(l => l.code === code), tag = tagOf(figs[k]);
      if (no) no.textContent = 'No. ' + code.slice(1);
      if (meta) meta.textContent = [leg && leg.name, leg && leg.len + ' mm', tag].filter(Boolean).join('・');
      if (info) { info.classList.remove('is-in'); void info.offsetWidth; info.classList.add('is-in'); }
      figs.forEach((f, i) => f.setAttribute('aria-pressed', String(i === k)));
    };
    const goTo = k => { idx += ((mod(k - idx) + N / 2) % N) - N / 2; touched = lastT; v.dirty = true; };   // 走最短的方向
    figs.forEach((f, i) => {
      f.setAttribute('role', 'button'); f.setAttribute('tabindex', '0');
      f.addEventListener('click', () => goTo(i));
      f.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goTo(i); } });
    });
    v.el.querySelectorAll('[data-bg-leg-step]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation(); idx += +b.getAttribute('data-bg-leg-step'); touched = lastT; v.dirty = true;
    }));
    v.el.addEventListener('pointerdown', () => { touched = 1e9; });                  // 拖曳中不自動轉
    setFront(0);
    v.sparkle = .8;
    // 鏡頭:從前上方斜看整圈,正前方那一款大約佔畫面寬的六成
    const cam = v.camera; cam.fov = 22; let lastSize = '';
    // el:鏡頭往下看的角度;ty/tz:注視點。這組讓正前方那一款落在畫面中間略下、最後方那一款在上緣附近(投影實算過)
    const C = v.cfg = { hw: 92, wide: 1.25, el: .25, ty: -.5, tz: 0 };
    // 整圈都要留在畫面裡(12-10 使用者:「左右不要切到」)。原本只照正前方那一款算距離,寬螢幕上兩側的鏡腳會超出畫面。
    // 做法:取圓環上每個角度、鏡腳兩端(含放大倍率)的投影寬度,太寬就把鏡頭往後拉,直到最寬的一點也在 9 成寬以內。
    const fitRing = (D, th) => {
      for (let it = 0; it < 60; it++) {
        const camZ = R + D * Math.cos(C.el); let worst = 0;
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 36) {
          const k = Math.max(0, Math.cos(a)), h = (.72 + .38 * k * k * k) * 80;   // 鏡腳最長 146,半長 73 再留一點
          for (const sg of [1, -1]) {
            const px = R * Math.sin(a) + sg * h * Math.cos(a), pz = R * Math.cos(a) - sg * h * Math.sin(a);
            worst = Math.max(worst, Math.abs(px) / (camZ - pz));
          }
        }
        if (worst <= th * .9) break;
        D *= 1.04;
      }
      return D;
    };
    const place = () => {
      const asp = v.w / v.h, tv = Math.tan(cam.fov * Math.PI / 360), th = tv * asp;
      const D0 = C.hw / Math.min(th, tv * C.wide);   // 手機:正前方約佔八成寬;寬螢幕最多佔一半,兩側才看得到圓環
      // 只有寬畫面才把整圈框進來;手機(接近正方形)框整圈會讓鏡腳小到看不清楚,維持正前方那款放大
      const D = asp >= 1.6 ? fitRing(D0, th) : D0;
      cam.aspect = asp; cam.position.set(0, D * Math.sin(C.el), R + D * Math.cos(C.el));
      // 拉遠之後要維持「原本的俯角」,圓環才會留在畫面中間 ——
      // 照舊寫法注視點跟著 D 往下,俯角變大,整圈會跑到上半部、下面空一大片
      const sl = (1 - C.ty) * D0 * Math.sin(C.el) / (R + D0 * Math.cos(C.el));   // 原本的俯角斜率
      cam.lookAt(0, D * Math.sin(C.el) - sl * (R + D * Math.cos(C.el)), R * C.tz); cam.near = 10; cam.far = D + R * 3; cam.updateProjectionMatrix();
    };
    v.replace = () => { lastSize = ''; };
    v.update = t => {
      lastT = t;
      if (v.w + 'x' + v.h !== lastSize) { lastSize = v.w + 'x' + v.h; place(); }
      const drag = v.el.classList.contains('is-drag');
      if (!drag && touched === 1e9) touched = t;                                       // 剛放開:從現在起算閒置
      if (!drag && v.user.y) { ang -= v.user.y * .6; idx = Math.round(ang / STEP); v.user.y = 0; v.user.x = 0; }   // 放開後吸附到最近一款
      if (!REDUCE && !drag && t - touched > IDLE && t > nextAuto) { idx++; nextAuto = t + AUTO; }
      if (t - touched <= IDLE) nextAuto = t + AUTO;
      const goal = idx * STEP, disp = drag ? ang - v.user.y * .6 : (ang += (goal - ang) * (REDUCE ? 1 : .09));
      ring.rotation.y = -disp;
      setFront(mod(Math.round(disp / STEP)));
      slots.forEach((s, i) => {
        const c = Math.cos(i * STEP - disp), k = Math.max(0, c);
        s.scale.setScalar(.72 + .38 * k * k * k);                                     // 越靠正前方越大
        s.position.y = REDUCE ? 0 : k * k * Math.sin(t * 1.3) * 1.6;                  // 正前方那一款輕輕浮動
      });
      return drag || Math.abs(goal - ang) > 1e-3;
    };
    return '十款鏡腳排成一圈的 3D 旋轉展示,可拖曳轉動,正前方那一款會顯示型號與長度';
  },
  /* 三步驟(2026-12-15 由七步改來):捲到哪一步,模型就做到哪一步。
     ① 選擇造型:鏡片 → 裝上鏡腳　② 自由設計:切邊→鏡邊→車邊→貼鑽→顏色,自動一樣一樣加　③ 完成作品:轉到另一側再回來 */
  build(v) {
    const FR = '002', LEG = '006', fd = frameData(FR);
    const cutI = cutAt(fd, 150, .74), arcI = arcAt(fd, 200, 258, .74), gems = [diaAt(fd, 118, .78, 'pink', 4.2), diaAt(fd, 101, .84, 'white', 3.2), diaAt(fd, 134, .86, '001', 2.8)];
    const edge = { kind: 'glitter', hex: '#d8b465' };
    const designFor = n => ({ items: [...(n >= 2 ? [cutI] : []), ...(n >= 4 ? [arcI] : []), ...(n >= 5 ? gems : [])], edge: n >= 3 ? edge : null, paint: n >= 6 ? { tint: { hex: '#e8a0b0' } } : null });
    const holder = new THREE.Group(); v.root.add(holder);
    const cap = v.el.querySelector('[data-bg-build-cap]'), items = [...document.querySelectorAll('.bg-steps li')];
    // 每個步驟要依序播的製作階段(designFor 的 n),以及模型下方顯示的字
    const PLAY = [[0, 1], [2, 3, 4, 5, 6], [6]];
    const NAME = ['挑選造型', '搭配鏡腳', '鑽石切邊', '鏡邊加工', '弧型車邊', '鑽石鑲嵌', '鏡片顏色'], HOLD = 1.1;
    let pair = null, stage = -1, pop = 1, step = -1, queue = [], nextAt = 0, spin = 1;
    const show = n => {
      if (cap) cap.textContent = step === 2 ? items[2].querySelector('h3').textContent : NAME[n];
      if (n === stage) return; stage = n;
      if (pair) { holder.remove(pair.group); disposeTree(pair.group); }
      pair = buildPair(FR, n >= 1 ? LEG : null, designFor(n)); holder.add(pair.group); pop = 0;
      v.dirty = true;
    };
    const set = i => {
      if (i === step || !PLAY[i]) return; step = i;
      items.forEach((li, k) => li.classList.toggle('is-active', k === i));
      queue = REDUCE ? PLAY[i].slice(-1) : PLAY[i].slice();
      show(queue.shift()); nextAt = 0;
      if (i === 2 && !REDUCE) spin = 0;
      v.dirty = true;
    };
    const io = new IntersectionObserver(es => { es.forEach(e => { if (e.isIntersecting) set(items.indexOf(e.target)); }); },
      { rootMargin: matchMedia('(max-width: 900px)').matches ? '-72% 0px -24% 0px' : '-46% 0px -50% 0px' });
    items.forEach((li, i) => { io.observe(li); li.addEventListener('click', () => set(i)); });
    set(0);
    fit(v, 0, -4, -38, 82, 82);   // 左右擺動時留夠邊才不會切到
    v.update = t => {
      if (queue.length) { if (!nextAt) nextAt = t + HOLD; else if (t >= nextAt) { show(queue.shift()); nextAt = t + HOLD; } }   // 只在看得到時才往下播
      pop = Math.min(1, pop + .045); const s = 1 + Math.sin(pop * Math.PI) * .05;
      spin = Math.min(1, spin + .009);
      holder.scale.setScalar(s);
      holder.rotation.y = (REDUCE ? -.55 : -.55 + Math.sin(t * .35) * .35) + Math.sin(smooth(0, 1, spin) * Math.PI) * 1.1 + v.user.y;   // 完成時轉到另一側再回來;不轉整圈 —— 鏡腳會掃到鏡頭前面擋住畫面
      holder.rotation.x = .14 + v.user.x;
      return pop < 1 || spin < 1 || queue.length > 0;
    };
    return '3D 示意:隨著步驟一步步完成的眼鏡';
  },
  /* 拆解圖(主視覺下方,黏住約兩個半螢幕):往下捲,零件散開、標出每一個能選的地方;捲到底再組回去。
     減少動態的人:不黏住,直接停在散開的樣子 */
  parts(v) {
    const FR = '001', fd = frameData(FR);
    const cutI = cutAt(fd, 150, .74), arcI = arcAt(fd, 200, 258, .74);
    const pair = buildPair(FR, '007', { paint: { tint: { hex: '#e8a0b0' } }, edge: { kind: 'glitter', hex: '#d8b465' },
      items: [cutI, arcI, diaAt(fd, 118, .78, 'pink', 4.2), diaAt(fd, 101, .84, 'white', 3.2), diaAt(fd, 133, .86, 'gold', 2.8)] });
    // 以整副眼鏡的中心(鏡腳一半的位置)旋轉,轉的時候才不會整副甩到一邊
    const g = new THREE.Group(); g.add(pair.group); pair.group.position.z = 36; g.position.z = -36; v.root.add(g);
    const [lensL, lensR] = pair.lenses, V = (x, y, z) => new THREE.Vector3(x, y, z);
    // 每個零件散開的方向(鏡片自己的座標:+z 朝前)
    // 直式畫面(手機)橫向沒有空間:鏡腳斜著會把畫面撐爆,所以散開時鏡腳折起來往下沉,其他零件改成上下散開
    const moves = [];
    pair.lenses.forEach((lens, i) => {
      const side = i ? 1 : -1;
      moves.push({ o: lens, d: V(side * 15, 0, 6), dn: V(side * 3, 0, 0) });
      lens.children.forEach(ch => {
        const d = { gem: [V(0, 0, 24), V(0, 34, 14)], edge: [V(0, 0, -16), V(0, -24, -10)], arc: [V(0, 0, 12), V(0, 16, 10)] }[ch.userData.part];
        if (d) moves.push({ o: ch, d: d[0], dn: d[1], grow: ch.userData.part === 'gem' ? .7 : 0 });   // 水鑽很小,散開時放大一點才看得到
      });
    });
    pair.pivots.forEach(pv => moves.push({ o: pv, d: V(pv.userData.side * 24, 4, -22), dn: V(0, -56, -6) }));
    moves.forEach(m => { m.b = m.o.position.clone(); m.s = m.o.scale.x; });
    // 標註要指的點(某個零件上的一個點,跟著零件移動)
    const run = chordPoints(fd, cutI), gem = lensR.children.find(c => c.userData.part === 'gem');
    const band = lensR.children.find(c => c.userData.part === 'edge'), fill = lensL.children.find(c => c.userData.part === 'arc' && c.userData.anchor);
    const ep = edgePt(fd, 62, 1), L = (LEGS.find(l => l.code === '007') || { len: 142 }).len;
    const anchors = {
      cut: [lensR, run[Math.floor(run.length / 2)] || V(0, 0, 0)],
      arc: [fill || lensL, fill ? V(...fill.userData.anchor) : V(0, 0, 0)],
      edge: [band || lensR, V(ep[0], ep[1], frontZ(ep[0], ep[1]) + GLITTER_Z)],
      gem: [gem || lensR, V(0, 0, 0)],
      tint: [lensL, V(0, fd.f.h * .3, frontZ(0, fd.f.h * .3))],
      leg: [pair.pivots[1] || lensR, V(0, -3, -L * .6)],
    };
    const tags = [...v.el.querySelectorAll('[data-part]')].map(el => ({ el, a: anchors[el.getAttribute('data-part')], sp: el.querySelector('span') })), tmp = V(0, 0, 0);
    const host = pinOf(v.el);
    v.sparkle = 1.3;
    let lastP = -1, tall = false, sizeKey = '';
    // 捲到 p 時每個零件在哪裡、整副轉幾度
    const pose = (p, wob) => {
      const e = smooth(.1, .42, p) * (1 - smooth(.82, .98, p));          // 0 = 組好、1 = 完全散開
      moves.forEach(m => { m.o.position.copy(m.b).addScaledVector(tall ? m.dn : m.d, e); if (m.grow) m.o.scale.setScalar(m.s * (1 + m.grow * e)); });
      pair.fold(tall ? 1 : 0);   // 直式畫面鏡腳一直折著(打開的話斜轉時會超出畫面)
      // 散開時要斜著看(正面看的話,往前後散的零件全疊在一起)
      g.rotation.y = (tall ? -.4 + p * .5 : -.78 + p * .5) + wob + v.user.y;
      g.rotation.x = .2 + v.user.x;
      g.updateMatrixWorld(true);
      return e;
    };
    // 自動構圖:量整段捲動過程中眼鏡在畫面上佔的範圍,置中並放到最大(畫面比例一變就重量一次)
    const pt = V(0, 0, 0);
    const span = () => {
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const p of [0, .3, .55, .8, 1]) {
        pose(p, 0);
        g.traverse(o => {
          const pos = o.geometry && o.geometry.attributes.position; if (!pos || o.isPoints) return;
          for (let i = 0; i < pos.count; i += 11) {
            pt.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).project(v.camera);
            x0 = Math.min(x0, pt.x); x1 = Math.max(x1, pt.x); y0 = Math.min(y0, pt.y); y1 = Math.max(y1, pt.y);
          }
        });
      }
      return { mx: (x0 + x1) / 2, my: (y0 + y1) / 2, wx: (x1 - x0) / 2, wy: (y1 - y0) / 2 };
    };
    const autofit = () => {
      let [cx, cy, cz, hw, hh] = tall ? [0, -10, -8, 84, 110] : [0, -2, -36, 118, 62];
      for (let k = 0; k < 3; k++) {
        fit(v, cx, cy, cz, hw, hh);
        const s = span(), d = v.camera.position.z - cz, tv = Math.tan(v.camera.fov * Math.PI / 360);
        cx += s.mx * d * tv * v.camera.aspect; cy += s.my * d * tv;
        const f = Math.max(s.wx / (tall ? .9 : .8), s.wy / (tall ? .8 : .82)); hw *= f; hh *= f;
      }
      fit(v, cx, cy, cz, hw, hh);
    };
    v.update = t => {
      const key = v.w + 'x' + v.h;
      if (key !== sizeKey) { sizeKey = key; tall = v.w / v.h < .9; autofit(); }
      const p = SCROLLFX && host ? host.bgP || 0 : .55;
      const e = pose(p, REDUCE ? 0 : Math.sin(t * .4) * .06);
      const W = v.w / v.dpr, H = v.h / v.dpr, placed = [];
      tags.forEach((o, i) => {
        if (!o.a) return;
        tmp.copy(o.a[1]); o.a[0].localToWorld(tmp); tmp.project(v.camera);
        o.x = (tmp.x * .5 + .5) * W; o.y = (-tmp.y * .5 + .5) * H; o.sw = o.sw || o.sp.offsetWidth + 34;
        o.el.style.transform = 'translate(' + o.x.toFixed(1) + 'px,' + o.y.toFixed(1) + 'px)';
        o.el.classList.toggle('is-on', e > .55 + i * .06);
      });
      // 標籤往外側放;外側放不下(手機)就放內側;跟已經放好的標籤撞到 → 換邊,還是撞就往下錯開
      const fits = (o, left) => left ? o.x - o.sw > 4 : o.x + o.sw < W - 4;
      const box = (o, left, dy) => ({ x0: left ? o.x - o.sw : o.x + 22, x1: left ? o.x - 22 : o.x + o.sw, y: o.y + dy });
      const hit = b => placed.some(q => b.x0 < q.x1 && q.x0 < b.x1 && Math.abs(b.y - q.y) < 32);
      tags.filter(o => o.a).sort((a, b) => a.y - b.y).forEach(o => {
        const pref = o.x < W / 2, sides = [pref, !pref].filter(s => fits(o, s));
        if (!sides.length) sides.push(!pref);
        let pick = null;
        for (const dy of [0, 34, -34, 68]) { for (const s of sides) { if (!hit(box(o, s, dy))) { pick = [s, dy]; break; } } if (pick) break; }
        pick = pick || [sides[0], 0];
        placed.push(box(o, pick[0], pick[1]));
        o.el.classList.toggle('is-left', pick[0]);
        o.sp.style.marginTop = pick[1] ? pick[1] + 'px' : '';
      });
      const moving = Math.abs(p - lastP) > 1e-4; lastP = p;
      return moving;
    };
    return '3D 拆解圖:一副美妝眼鏡拆開來,標出鑽石切邊、弧型車邊、鏡邊加工、鑽石鑲嵌、鏡片顏色與鏡腳';
  },
  /* 鑽進鏡片(工藝區結尾,黏住約兩個螢幕):往下捲,鏡頭一路推近鏡片,穿過去之後畫面淡成下一區的底色 */
  portal(v) {
    const fd = frameData('001'), lens = makeLens(fd);
    applyDesign(lens, { paint: { tint: { hex: '#e8a0b0' } }, edge: { kind: 'glitter', hex: '#d8b465' },
      items: [cutAt(fd, 150, .74), diaAt(fd, 118, .78, 'pink', 4.2), diaAt(fd, 101, .84, 'white', 3.2), diaAt(fd, 133, .86, 'gold', 2.8)] });
    const hold = new THREE.Group(); hold.add(lens); v.root.add(hold);
    const host = pinOf(v.el), cam = v.camera; cam.fov = 32;
    const G = edgePt(fd, 118, .8);                                       // 推近的目標:粉鑽與金蔥鏡邊那一角
    v.update = t => {
      const p = host ? host.bgP || 0 : 0, k = ease(clamp(p / .72, 0, 1)), a = smooth(.05, .6, p);
      // 前 72%:從整片推到水鑽特寫(離鏡面 7 mm);之後穿過鏡片,畫面淡成下一區的底色
      const d = p < .72 ? 7 + 243 * Math.pow(1 - k, 1.6) : 7 - 40 * (p - .72) / .28;
      const tx = G[0] * a, ty = G[1] * a, fz = frontZ(tx, ty);
      cam.aspect = v.w / v.h; cam.position.set(tx + Math.sin(t * .3) * 3 * (1 - k), ty, fz + d); cam.lookAt(tx, ty, fz + d - 12);
      cam.near = clamp(Math.abs(d) / 40, .15, 2); cam.far = 900; cam.updateProjectionMatrix();
      hold.rotation.y = (1 - k) * (-.4 + Math.sin(t * .4) * .12);
      v.sparkle = 1.1 * clamp(Math.abs(d) / 60, .25, 1);                // 靠太近時亮粉會變成大光斑,收小
      return true;
    };
    return null;
  },
};

/* ---------------- 啟動:建好空殼,捲到附近才建模型 ---------------- */
document.querySelectorAll('[data-bg3d]').forEach(el => {
  const key = el.getAttribute('data-bg3d'); if (!SPECS[key]) return;
  const v = newView(el, key); bindDrag(v); resize(v);
});
if (/[?&]debug3d\b/.test(location.search)) window.__bg3d = { views, THREE };   // 除錯用:網址加 ?debug3d 才會掛
const queue = [];
const io = new IntersectionObserver(es => {
  es.forEach(e => {
    const v = views.find(x => x.el === e.target); if (!v) return;
    v.near = e.isIntersecting;
    if (v.near) { v.dirty = true; if (!v.built && !queue.includes(v)) queue.push(v); }
    else if (v.reset) v.reset();
  });
}, { rootMargin: '160px 0px' });
views.forEach(v => io.observe(v.el));
const ro = new ResizeObserver(es => es.forEach(e => { const v = views.find(x => x.el === e.target); if (v) resize(v); }));
views.forEach(v => ro.observe(v.el));

let lastBuild = 0;
function loop(now) { requestAnimationFrame(loop); tick(now); }
if (window.__bg3d) window.__bg3d.tick = now => tick(now);
function tick(now) {
  const t = now / 1000;
  if (queue.length && now - lastBuild > 60) {            // 一次只建一個,避免捲動時連續卡頓
    const v = queue.shift(); lastBuild = now;
    try {
      const label = SPECS[v.key](v); v.built = true; v.dirty = true;
      if (label) { v.el.setAttribute('role', 'img'); v.el.setAttribute('aria-label', label); }
    } catch (err) {
      console.warn('[美妝眼鏡 3D] ' + v.key + ' 建不起來,這一格維持照片', err);
      v.el.classList.remove('has-3d'); v.cv.remove(); views.splice(views.indexOf(v), 1);
      const host = v.el.closest('[data-bg3d-host]'); if (host) host.classList.remove('has-3d');
    }
  }
  U.uTime.value = REDUCE ? 0 : t;
  for (const v of views) {
    if (!v.near || !v.built || !v.w) continue;
    const moving = v.update ? v.update(t) : false;
    if (REDUCE && !v.dirty && !moving) continue;
    v.dirty = false;
    draw(v);
  }
}
requestAnimationFrame(loop);
}
