// 공항 세부 표현: 표지판 · 주기장 번호 · 건물 그림자 · 계류장 투광등 · 유도로 중심선 등
import * as THREE from '../../vendor/three.module.min.js';
import { pointInRing } from './osmnet.js';
import { pavementMaterial } from './textures.js';

const rad = Math.PI / 180;
const fwdOf = (hdg) => ({ x: Math.sin(hdg * rad), z: -Math.cos(hdg * rad) });
const rightOf = (d) => ({ x: -d.z, z: d.x });

/* ───────── 포장 위인지 빠르게 찾기 (격자) ───────── */
function edgeIndex(net) {
  const C = 60, grid = new Map(), put = (k, v) => { const a = grid.get(k); if (a) a.push(v); else grid.set(k, [v]); };
  for (const e of net.edges) {
    if (e.dead || e.kind === 'stand') continue;
    const A = net.nodes[e.a], B = net.nodes[e.b], n = Math.ceil(e.len / 30) || 1, s = { A, B, w: (e.width || 23) / 2 };
    const seen = new Set();
    for (let i = 0; i <= n; i++) {
      const k = Math.floor((A.x + (B.x - A.x) * i / n) / C) + ',' + Math.floor((A.z + (B.z - A.z) * i / n) / C);
      if (!seen.has(k)) { seen.add(k); put(k, s); }
    }
  }
  /** 포장 가장자리까지 거리가 m보다 가까운 유도로가 있는가 */
  return (p, m) => {
    const cx = Math.floor(p.x / C), cz = Math.floor(p.z / C);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of grid.get((cx + i) + ',' + (cz + j)) || []) {
      const dx = s.B.x - s.A.x, dz = s.B.z - s.A.z, t = Math.max(0, Math.min(1, ((p.x - s.A.x) * dx + (p.z - s.A.z) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(p.x - s.A.x - dx * t, p.z - s.A.z - dz * t) < s.w + m) return true;
    }
    return false;
  };
}
const inPoly = (a, p) => pointInRing(a.outer, p) && !a.holes.some(h => pointInRing(h, p));
/** 외곽 상자로 먼저 거르는 다각형 모음 */
function polyIndex(polys) {
  const L = polys.map(a => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const p of a.outer) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); } return { a, x0, x1, z0, z1 }; });
  return (p) => L.some(b => p.x >= b.x0 && p.x <= b.x1 && p.z >= b.z0 && p.z <= b.z1 && inPoly(b.a, p));
}

/* ───────── 글자판 모음 (캔버스 1장) ───────── */
class Atlas {
  constructor(size) {
    this.S = size; this.c = document.createElement('canvas'); this.c.width = this.c.height = size;
    this.x = this.c.getContext('2d'); this.x.fillStyle = '#23262a'; this.x.fillRect(0, 0, size, size);
    this.cx = 8; this.cy = 0; this.H = 48; this.map = new Map();      // 왼쪽 위 8px = 판 뒷면 색
  }
  /** segs: [{ t, bg, fg }] → { u0, u1, v0, v1, ar(가로/세로) } 또는 null(가득 참) */
  cell(segs) {
    const key = JSON.stringify(segs);
    if (this.map.has(key)) return this.map.get(key);
    const x = this.x, H = this.H;
    x.font = `bold ${H * 0.74}px Arial, sans-serif`; x.textBaseline = 'middle'; x.textAlign = 'center';
    const ws = segs.map(s => Math.max(H * 0.9, Math.ceil(x.measureText(s.t).width) + H * 0.45)), W = ws.reduce((a, b) => a + b, 0);
    if (this.cx + W > this.S) { this.cx = 0; this.cy += H + 2; }
    if (this.cy + H > this.S || W > this.S) return null;
    let X = this.cx;
    segs.forEach((s, i) => { x.fillStyle = s.bg; x.fillRect(X, this.cy, ws[i], H); x.fillStyle = s.fg; x.fillText(s.t, X + ws[i] / 2, this.cy + H * 0.54); X += ws[i]; });
    const r = { u0: (this.cx + 1) / this.S, u1: (X - 1) / this.S, v1: 1 - (this.cy + 1) / this.S, v0: 1 - (this.cy + H - 1) / this.S, ar: W / H };
    this.cx = X + 2; this.map.set(key, r);
    return r;
  }
}
const RED = { bg: '#b3151b', fg: '#ffffff' }, YEL = { bg: '#f2c21a', fg: '#141414' }, BLK = { bg: '#15171a', fg: '#f7cf2e' };

/** 유도로 안내 표지판 · 활주로 진입 표지판 · 노면 표지 · 게이트 번호판 */
export function buildSigns(ap, quality, flood) {
  const net = ap.net, elev = ap.geo.elev, og = ap.geo.osmGeo;
  const atlas = new Atlas(net.nodes.length > 2500 ? 2048 : 1024);
  const pos = [], uv = [], paint = [], puv = [];
  const near = edgeIndex(net), onApron = polyIndex(og?.aprons || []), inBld = polyIndex((og?.buildings || []).flatMap(b => b.rings));
  const nearRwy = (p) => ap.geo.runways.some(r => { const dx = p.x - r.A.x, dz = p.z - r.A.z, u = dx * r.dir.x + dz * r.dir.z, v = Math.abs(-dx * r.dir.z + dz * r.dir.x); return v < r.W / 2 + 25 && u > -100 && u < r.L + 100; });
  const BK = 3 / atlas.S;
  /** 세워진 판: p 중심, d 보는 사람이 바라보는 방향 */
  const board = (p, d, y0, h, c) => {
    const r = rightOf(d), w = h * c.ar / 2, y1 = y0 + h;
    const L = { x: p.x - r.x * w, z: p.z - r.z * w }, R = { x: p.x + r.x * w, z: p.z + r.z * w }, t = 0.25;
    const q = (a, b, u0, u1, v0, v1) => { pos.push(a.x, elev + y0, a.z, b.x, elev + y0, b.z, b.x, elev + y1, b.z, a.x, elev + y0, a.z, b.x, elev + y1, b.z, a.x, elev + y1, a.z); uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1); };
    q(L, R, c.u0, c.u1, c.v0, c.v1);
    const Lb = { x: L.x + d.x * t, z: L.z + d.z * t }, Rb = { x: R.x + d.x * t, z: R.z + d.z * t }, b0 = 1 - BK;
    q(Rb, Lb, BK, BK, b0, b0); q(Lb, L, BK, BK, b0, b0); q(R, Rb, BK, BK, b0, b0);
  };
  /** 바닥 글자: d 방향으로 다가가며 읽음 */
  const ground = (p, d, len, c, y) => {
    const r = rightOf(d), w = len * c.ar / 2 * 0.62, l = len / 2, P = (a, b) => [p.x + r.x * a + d.x * b, elev + y, p.z + r.z * a + d.z * b];
    paint.push(...P(-w, -l), ...P(w, -l), ...P(w, l), ...P(-w, -l), ...P(w, l), ...P(-w, l));
    puv.push(c.u0, c.v0, c.u1, c.v0, c.u1, c.v1, c.u0, c.v0, c.u1, c.v1, c.u0, c.v1);
  };
  /** 유도로 옆 자리 찾기 (왼쪽 먼저) */
  const side = (p, d, half, list = [-1, 1]) => {
    const r = rightOf(d);
    for (const s of list) for (const off of [half + 7, half + 12]) {
      const q = { x: p.x + r.x * s * off, z: p.z + r.z * s * off };
      if (!near(q, 3) && !nearRwy(q) && !onApron(q) && !inBld(q)) return q;
    }
    return null;
  };
  // 1) 활주로 진입 (빨강): 정지선 양옆 + 노면
  const doneH = [];                     // 한 진입로에 정지선이 여럿(갈래)이면 표지는 하나만
  for (const h of net.holds) {
    const R = net.nodes[h.toward], L = Math.hypot(R.x - h.x, R.z - h.z) || 1, d = { x: (R.x - h.x) / L, z: (R.z - h.z) / L }, r = R.rwy;
    if (!r || doneH.some(q => q.r === r && Math.hypot(q.h.x - h.x, q.h.z - h.z) < 40 && q.d.x * d.x + q.d.z * d.z > 0.5)) continue;
    doneH.push({ h, d, r });
    const end = R.u < r.L * 0.12 ? r.le : R.u > r.L * 0.88 ? r.he : null;
    // 왼쪽에 보이는 활주로 끝 번호가 왼쪽에 오도록
    const lr = rightOf(d), leLeft = (r.dir.x * lr.x + r.dir.z * lr.z) > 0;
    const txt = end || (leLeft ? `${r.le}-${r.he}` : `${r.he}-${r.le}`);
    const c = atlas.cell([{ t: txt, ...RED }]); if (!c) break;
    for (const s of [-1, 1]) { const q = side(h, d, 12, [s]); if (q) board(q, d, 0.35, 1.5, c); }
    ground({ x: h.x - d.x * 9, z: h.z - d.z * 9 }, d, 5, c, 0.235);
  }
  // 2) 유도로 갈림길 (검정 = 현재, 노랑 = 방향)
  const live = (id) => net.adj.get(id).filter(e => !e.dead && e.kind !== 'stand');
  const ARW = (b) => { const a = Math.abs(b); if (a < 25) return '↑'; return b < 0 ? (a < 65 ? '↖' : a < 120 ? '←' : '↙') : (a < 65 ? '↗' : a < 120 ? '→' : '↘'); };
  const placed = [];
  for (const n of net.nodes) {
    if (n.kind === 'rwy' || n.kind === 'stand' || n.kind === 'hold' || !net.adj.get(n.id)) continue;
    const es = live(n.id);
    if (es.length < 3 || new Set(es.map(e => e.name).filter(Boolean)).size < 2) continue;
    for (const e of es) {
      if (!e.name) continue;
      // 갈림길에서 45m 뒤로 거슬러 올라간 지점
      let cur = n, ed = e, left = 45, P = null, dir = null;
      const o0 = net.other(e, n.id), l0 = Math.hypot(n.x - o0.x, n.z - o0.z) || 1, din = { x: (n.x - o0.x) / l0, z: (n.z - o0.z) / l0 };
      for (let g = 0; g < 12; g++) {
        const o = net.other(ed, cur.id), L = Math.hypot(cur.x - o.x, cur.z - o.z) || 1;
        dir = { x: (cur.x - o.x) / L, z: (cur.z - o.z) / L };
        if (L >= left) { P = { x: cur.x - dir.x * left, z: cur.z - dir.z * left }; break; }
        left -= L;
        const nx = live(o.id);
        if (nx.length !== 2) break;
        ed = nx[0] === ed ? nx[1] : nx[0]; cur = o;
      }
      if (!P) continue;
      const L = [], R = [], used = new Set([e.name]);
      for (const x of es) {
        if (x === e || !x.name || used.has(x.name)) continue;
        used.add(x.name);
        const q = net.other(x, n.id), a = Math.atan2(din.x * (q.z - n.z) - din.z * (q.x - n.x), din.x * (q.x - n.x) + din.z * (q.z - n.z)) / rad;
        if (Math.abs(a) > 150) continue;
        (a < -25 ? L : R).push({ t: a < -25 ? `${ARW(a)}${x.name}` : `${x.name}${ARW(a)}`, ...YEL });
      }
      if (!L.length && !R.length) continue;
      const q = side(P, dir, (e.width || 23) / 2);
      if (!q || placed.some(k => Math.hypot(k.x - q.x, k.z - q.z) < 28)) continue;
      const c = atlas.cell([...L, { t: e.name, ...BLK }, ...R]); if (!c) continue;
      placed.push(q); board(q, dir, 0.35, 1.4, c);
    }
  }
  // 3) 게이트 번호: 터미널 벽 위 + 바닥
  for (const s of net.stands) {
    const c = atlas.cell([{ t: s.name, ...BLK }]); if (!c) break;
    const f = fwdOf(s.hdg), r = rightOf(f), lane = net.nodes[s.lane], lb = Math.min(38, Math.hypot(lane.x - s.x, lane.z - s.z) - 12);
    if (s.faceQ) board({ x: s.faceQ.x - f.x * 1.2, z: s.faceQ.z - f.z * 1.2 }, f, 8.6, 2.6, c);
    if (lb > 18) ground({ x: s.x - f.x * lb + r.x * 5, z: s.z - f.z * lb + r.z * 5 }, f, 5, c, 0.235);
  }
  const tex = new THREE.CanvasTexture(atlas.c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const g = new THREE.Group();
  const mk = (p, u, m) => { if (!p.length) return; const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); geo.computeVertexNormals(); const o = new THREE.Mesh(geo, m); o.receiveShadow = quality !== 'low'; g.add(o); };
  const lit = new THREE.MeshLambertMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 });
  mk(pos, uv, lit); mk(paint, puv, pavementMaterial({ map: tex }, { macro: 0, flood }));
  g.userData = { count: placed.length };
  return { group: g, setLevel: (k) => { lit.emissiveIntensity = 0.12 + k * 0.75; } };
}

/* ───────── 건물 그림자 (위에서 본 그림 1장을 바닥에 겹침) ───────── */
export function buildShadows(ap, buildings, quality) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const b of buildings) for (const p of b.rings[0].outer) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  if (!isFinite(x0)) return null;
  const M = 120; x0 -= M; z0 -= M; x1 += M; z1 += M;
  const W = x1 - x0, H = z1 - z0, S = quality === 'high' ? 4096 : 2048, k = Math.min(S / W, S / H, 1.5);
  const c = document.createElement('canvas'); c.width = Math.ceil(W * k); c.height = Math.ceil(H * k);
  const x = c.getContext('2d'), tex = new THREE.CanvasTexture(c); tex.anisotropy = 1;
  const geo = new THREE.BufferGeometry(), y = ap.geo.elev + 0.26;
  geo.setAttribute('position', new THREE.Float32BufferAttribute([x0, y, z0, x0, y, z1, x1, y, z1, x1, y, z0], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 1, 1], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.45, depthWrite: false });
  const mesh = new THREE.Mesh(geo, mat); mesh.renderOrder = 2;
  let last = '';
  return {
    mesh,
    set(sun, strength) {
      mesh.visible = strength > 0.03; mat.opacity = strength;
      const key = [sun.x, sun.y, sun.z].map(v => v.toFixed(3)).join();
      if (!mesh.visible || key === last) return;
      last = key;
      x.clearRect(0, 0, c.width, c.height); x.fillStyle = '#0a0f1a';
      const cot = Math.min(6, Math.hypot(sun.x, sun.z) / Math.max(0.05, sun.y)), sl = Math.hypot(sun.x, sun.z) || 1;
      for (const b of buildings) {
        if (b.minH > 3) continue;
        const ox = -sun.x / sl * cot * b.h * k, oz = -sun.z / sl * cot * b.h * k;
        for (const rg of b.rings) {
          const r = rg.outer.map(p => [(p.x - x0) * k, (p.z - z0) * k]);
          for (const [dx, dz] of [[0, 0], [ox, oz]]) { x.beginPath(); r.forEach((p, i) => i ? x.lineTo(p[0] + dx, p[1] + dz) : x.moveTo(p[0] + dx, p[1] + dz)); x.closePath(); x.fill(); }
          for (let i = 1; i < r.length; i++) { const p = r[i - 1], q = r[i]; x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(q[0], q[1]); x.lineTo(q[0] + ox, q[1] + oz); x.lineTo(p[0] + ox, p[1] + oz); x.closePath(); x.fill(); }
        }
      }
      tex.needsUpdate = true;
    },
  };
}

/* ───────── 계류장 투광등: 기둥 자리 · 바닥 빛 그림 ───────── */
export function planFlood(ap) {
  const net = ap.net, og = ap.geo.osmGeo, inBld = polyIndex((og?.buildings || []).flatMap(b => b.rings)), masts = [];
  for (const s of net.stands) {
    const f = fwdOf(s.hdg), r = rightOf(f);
    for (const k of [1, -1]) {
      const p = { x: s.x + r.x * k * 27 + f.x * 20, z: s.z + r.z * k * 27 + f.z * 20, f };
      if (inBld(p) || masts.some(m => Math.hypot(m.x - p.x, m.z - p.z) < 75)) continue;
      // 다른 주기장의 기체(날개폭 여유 20m)와 겹치지 않게
      if (net.stands.some(q => { const g = fwdOf(q.hdg), dx = p.x - q.x, dz = p.z - q.z, u = dx * g.x + dz * g.z, v = Math.abs(-dx * g.z + dz * g.x); return u < 24 && u > -Math.hypot(net.nodes[q.lane].x - q.x, net.nodes[q.lane].z - q.z) - 25 && v < 20; })) continue;
      masts.push(p); break;
    }
  }
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of [...masts, ...net.stands]) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  const M = 140; x0 -= M; x1 += M; z0 -= M; z1 += M;
  const S = 1024, c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, S, S); x.globalCompositeOperation = 'lighter';
  const kx = S / (x1 - x0), kz = S / (z1 - z0);
  const pool = (px, pz, r, a) => {
    x.save(); x.translate((px - x0) * kx, (pz - z0) * kz); x.scale(kx, kz);
    const g = x.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `rgba(255,222,170,${a})`); g.addColorStop(0.45, `rgba(255,214,158,${a * 0.42})`); g.addColorStop(1, 'rgba(255,210,150,0)');
    x.fillStyle = g; x.fillRect(-r, -r, 2 * r, 2 * r); x.restore();
  };
  for (const m of masts) pool(m.x - m.f.x * 22, m.z - m.f.z * 22, 105, 0.55);
  for (const s of net.stands) pool(s.x, s.z, 60, 0.22);
  const tex = new THREE.CanvasTexture(c); tex.flipY = false;
  return { masts, tex, box: new THREE.Vector4(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0)), level: { value: 0 } };
}
export function buildMasts(ap, flood) {
  const g = new THREE.Group(), elev = ap.geo.elev, H = 24;
  if (!flood.masts.length) return { group: g, setLevel() {} };
  const pole = new THREE.CylinderGeometry(0.22, 0.4, H, 6); pole.translate(0, H / 2, 0);
  const head = new THREE.BoxGeometry(5, 1.1, 0.7); head.translate(0, H, 0);
  const mat = new THREE.MeshLambertMaterial({ color: 0x9aa1a6 }), n = flood.masts.length;
  const a = new THREE.InstancedMesh(pole, mat, n), b = new THREE.InstancedMesh(head, mat, n);
  const m = new THREE.Matrix4(), lp = [];
  flood.masts.forEach((p, i) => {
    m.makeRotationY(-Math.atan2(p.f.x, -p.f.z)); m.setPosition(p.x, elev, p.z); a.setMatrixAt(i, m); b.setMatrixAt(i, m);
    const r = rightOf(p.f);
    for (const k of [-1.7, 0, 1.7]) lp.push(p.x + r.x * k - p.f.x * 0.5, elev + H, p.z + r.z * k - p.f.z * 0.5);
  });
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffe9c4, size: 3, sizeAttenuation: false, fog: false }));
  pts.visible = false;
  a.computeBoundingSphere(); b.computeBoundingSphere();
  g.add(a, b, pts);
  return { group: g, setLevel: (k) => { pts.visible = k > 0.2; } };
}
