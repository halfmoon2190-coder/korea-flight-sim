// 주기된 비행기 · 지상 차량 (종류마다 한 번에 그림: 공항당 그리기 호출 10여 개)
// 도색은 모두 가상. 배치 규칙은 ops/parking.js
import * as THREE from '../../vendor/three.module.min.js';
import { buildAircraftModel } from '../view/model.js';
import { planParking, footprint, hits } from '../ops/parking.js';
import { pointInRing } from './osmnet.js';
import { pavementMaterial } from './textures.js';

const rad = Math.PI / 180, UP = new THREE.Vector3(0, 1, 0);
const fwdOf = (h) => ({ x: Math.sin(h * rad), z: -Math.cos(h * rad) });
const LIVERY = [0x1f5fae, 0xb8342c, 0x1d7a63, 0xd9822b, 0x4b3f8f, 0x2f3b4a, 0x2a9fc4, 0x8c2f55];
/** 그래픽 설정별 공항당 최대 비행기 수 · 움직이는 차량 수 · 보이는 거리(m) */
const LIMIT = { low: { planes: 24, cars: 4, far: 4500 }, medium: { planes: 60, cars: 12, far: 8000 }, high: { planes: 100, cars: 20, far: 12000 } };

/* ───────── 모양 만들기 ───────── */
class Mesher {
  constructor() { this.pos = []; this.nor = []; this.col = []; }
  add(geo, m, color) {
    const g = geo.index ? geo.toNonIndexed() : geo, p = g.attributes.position, n = g.attributes.normal;
    const nm = new THREE.Matrix3().getNormalMatrix(m), v = new THREE.Vector3(), c = new THREE.Color(color), flip = m.determinant() < 0;
    for (let t = 0; t < p.count; t += 3) for (const k of flip ? [0, 2, 1] : [0, 1, 2]) {
      v.fromBufferAttribute(p, t + k).applyMatrix4(m); this.pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(n, t + k).applyMatrix3(nm).normalize(); this.nor.push(v.x, v.y, v.z);
      this.col.push(c.r, c.g, c.b);
    }
    return this;
  }
  /** 상자: 가운데 x, 바닥 y, 가운데 z, 폭 · 높이 · 길이 */
  box(x, y, z, w, h, l, color, rx = 0) {
    const m = new THREE.Matrix4().makeRotationX(rx); m.setPosition(x, y + h / 2, z);
    return this.add(new THREE.BoxGeometry(w, h, l), m, color);
  }
  wheels(zs, w, r = 0.45) { for (const z of zs) for (const s of [-1, 1]) this.box(s * (w / 2 - 0.15), 0, z, 0.35, r * 2, r * 2, 0x17181a); return this; }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

/** 조종하는 기체 모델을 단순화해 한 덩어리로 (기체 · 도색 · 창문) */
let baked = null;
function bakeAircraft() {
  if (baked) return baked;
  const { root } = buildAircraftModel('parked');
  root.updateMatrixWorld(true);
  const body = new Mesher(), paint = new Mesher(), glass = new Mesher();
  root.traverse(o => {
    if (!o.isMesh || o.material.isMeshBasicMaterial) return;
    const role = o.userData.role;
    (role === 'paint' ? paint : role === 'glass' ? glass : body).add(o.geometry, o.matrixWorld, role === 'paint' ? 0xffffff : o.material.color);
  });
  return baked = { body: body.geo(), paint: paint.geo(), glass: glass.geo() };
}
/** 위에서 본 기체 윤곽 (바닥 그림자) */
function silhouette() {
  const h = [[0, -16.4], [1.3, -14.5], [1.98, -10.5], [1.98, -2.6], [17, 4.7], [17, 6.2], [1.98, 4.2], [1.98, 13], [1.2, 16.4], [6.2, 19.1], [6.2, 20.5], [0.4, 20.4]];
  const s = new THREE.Shape(); [...h, ...h.slice(1).reverse().map(([x, z]) => [-x, z])].forEach(([x, z], i) => i ? s.lineTo(x, -z) : s.moveTo(x, -z));
  const g = new THREE.ShapeGeometry(s); g.rotateX(-Math.PI / 2); return g;
}

/* 차량 (기수 = -z, 바닥 y = 0) */
const CAR = {
  baggage: { w: 1.8, l: 11, geo: () => new Mesher().wheels([-4.6, -2.9], 1.6, 0.35).box(0, 0.35, -3.8, 1.5, 0.7, 2.8, 0xe0b020).box(0, 1.05, -3.3, 1.4, 0.8, 1.2, 0x2a3138)
    .wheels([-1.2, 0.8, 2.6, 4.6], 1.6, 0.25).box(0, 0.45, -0.2, 1.6, 0.15, 3, 0x8b9196).box(0, 0.6, -0.2, 1.5, 0.95, 2.7, 0x4f6f94).box(0, 0.45, 3.6, 1.6, 0.15, 3, 0x8b9196).box(0, 0.6, 3.6, 1.5, 0.75, 2.6, 0x9a5b3c) },
  fuel: { w: 2.5, l: 8.6, geo: () => new Mesher().wheels([-3, 1.6, 2.9], 2.4, 0.5).box(0, 0.6, 0, 2.3, 0.3, 8.4, 0x3a4046).box(0, 0.7, -3.2, 2.4, 1.9, 1.9, 0xf0f2f2).box(0, 1.6, -4.16, 2.1, 0.8, 0.06, 0x1c2a36)
    .box(0, 0.95, 1.1, 2.3, 1.7, 5.8, 0xc9ced1).box(0, 2.65, 1.1, 1.5, 0.25, 5.4, 0xa9afb3).box(0, 1.3, 1.1, 2.34, 0.35, 5.82, 0xc23a2e) },
  catering: { w: 2.5, l: 7.6, geo: () => new Mesher().wheels([-2.6, 2.3], 2.4, 0.5).box(0, 0.6, 0, 2.3, 0.3, 7.4, 0x3a4046).box(0, 0.7, -2.7, 2.3, 1.7, 1.8, 0xf0f2f2).box(0, 1.5, -3.62, 2, 0.7, 0.06, 0x1c2a36)
    .box(-0.7, 0.9, 1.2, 0.2, 1.6, 2.6, 0x6d747a).box(0.7, 0.9, 1.2, 0.2, 1.6, 2.6, 0x6d747a).box(0, 2.4, 0.6, 2.4, 2.2, 5.6, 0xf4f5f3).box(0, 2.9, 0.6, 2.44, 0.5, 5.62, 0x2f8f6b) },
  loader: { w: 2, l: 8, geo: () => new Mesher().wheels([-1.4, 1.4], 1.9, 0.4).box(0, 0.45, 0, 1.8, 0.6, 4, 0xe0b020).box(-0.6, 1.05, 1, 0.6, 0.9, 0.8, 0x2a3138).box(0.3, 1.25, -0.3, 0.9, 0.18, 7.6, 0x2b2e31, 0.2) },
  gpu: { w: 1.7, l: 3, geo: () => new Mesher().wheels([-0.9, 0.9], 1.6, 0.3).box(0, 0.4, 0, 1.6, 1.3, 2.8, 0xd8dcd8).box(0, 0.8, 0, 1.64, 0.3, 2.82, 0xe08a1e) },
  stairs: { w: 2.2, l: 7, geo: () => { const m = new Mesher().wheels([-2.2, 2.4], 2, 0.4).box(0, 0.5, 0, 2, 0.3, 7, 0x8b9196); for (let i = 0; i < 8; i++) m.box(0, 0.8, 3 - i * 0.7, 1.7, 0.33 * (i + 1), 0.7, 0xe9ebea); return m.box(0, 3.44, -3.1, 1.9, 0.1, 1.4, 0x5a6168); } },
  bus: { w: 2.6, l: 11, geo: () => new Mesher().wheels([-3.6, 3.4], 2.5, 0.5).box(0, 0.45, 0, 2.6, 2.6, 11, 0xf1f3f3).box(0, 1.5, 0, 2.64, 0.95, 10.6, 0x1c2a36).box(0, 0.6, 0, 2.64, 0.35, 10.9, 0x2a7fb8) },
  van: { w: 2, l: 4.8, geo: () => new Mesher().wheels([-1.5, 1.5], 1.9, 0.35).box(0, 0.4, 0, 1.9, 1, 4.7, 0xe7c43a).box(0, 1.4, 0.4, 1.75, 0.6, 3, 0x1c2a36).box(0, 2, 0.4, 1.7, 0.1, 2.9, 0xe7c43a) },
};
/** 기체 옆 작업 차량 자리: [종류, 오른쪽 m, 앞쪽 m, 기체 기준 방향(도), 나올 확률] */
const SPOTS = [['fuel', 11.5, 6, 0, 0.45], ['catering', 6.6, 11, -90, 0.4], ['loader', 6.4, -9.5, -90, 0.55], ['baggage', 10.6, -13, 0, 0.6], ['gpu', 4.2, 15, 20, 0.6]];

/* ───────── 공항 하나의 주기 비행기 · 차량 ───────── */
export function buildTraffic(ap, quality, flood) {
  const lim = LIMIT[quality] || LIMIT.medium, elev = ap.geo.elev, G = elev + 0.12, g = new THREE.Group();
  const f0 = flood; flood = f0 && { ...f0, level: { get value() { return f0.level.value * 0.5; } } };       // 비행기 · 차량은 바닥보다 덜 밝게
  const B = bakeAircraft(), mat = pavementMaterial({ vertexColors: true, side: THREE.DoubleSide }, { macro: 0, flood });
  const paintMat = pavementMaterial({ vertexColors: true, side: THREE.DoubleSide }, { macro: 0, flood });
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x1a2530, emissive: 0xffdf9e, emissiveIntensity: 0, side: THREE.DoubleSide });
  const shMat = new THREE.MeshBasicMaterial({ color: 0x0a0f1a, transparent: true, opacity: 0.45, depthWrite: false });
  const inst = (geo, m, n) => { const x = new THREE.InstancedMesh(geo, m, n); x.count = 0; g.add(x); return x; };
  const nP = lim.planes, body = inst(B.body, mat, nP), paint = inst(B.paint, paintMat, nP), glass = inst(B.glass, glassMat, nP), pSh = inst(silhouette(), shMat, nP);
  pSh.renderOrder = 3;
  const cars = {}; for (const [k, c] of Object.entries(CAR)) cars[k] = inst(c.geo().geo(), mat, nP + lim.cars);
  const flat = new THREE.PlaneGeometry(1, 1); flat.rotateX(-Math.PI / 2);
  const cSh = inst(flat, shMat, nP * SPOTS.length + lim.cars); cSh.renderOrder = 3;

  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color();
  const put = (mesh, i, x, y, z, hdg, sx = 1, sy = sx, sz = sx) => mesh.setMatrixAt(i, M.compose(P.set(x, y, z), q.setFromAxisAngle(UP, -hdg * rad), S.set(sx, sy, sz)));
  const roads = serviceRoads(ap);
  let plan = { planes: [], free: [] }, prints = [], movers = [], nStatic = 0, off = { x: 0, z: 0 }, strength = 0;

  const placeShadows = () => { plan.planes.forEach((p, i) => put(pSh, i, p.x + off.x * p.k, G + 0.18, p.z + off.z * p.k, p.hdg, p.k)); pSh.count = plan.planes.length; pSh.instanceMatrix.needsUpdate = true; };
  const api = {
    group: g, get plan() { return plan; }, get movers() { return movers; },
    /** 새 비행마다 배치를 다시 정함. keep: 비워 둘 주기장(내 게이트) */
    setPlan({ seed, density, keep = [] }) {
      plan = planParking(ap, { seed, density, max: lim.planes, keep, masts: flood?.masts || [] });
      ap.net.freeStands = plan.planes.length ? plan.free : null;
      prints = plan.planes.map(p => footprint(p, p.hdg, p.k));
      let s = seed | 0; const rnd = () => { s = (s * 1664525 + 1013904223) | 0; return (s >>> 0) / 4294967296; };
      const n = {}; for (const k in cars) n[k] = 0;
      nStatic = 0;
      const car = (kind, x, z, hdg) => { const c = CAR[kind]; put(cars[kind], n[kind]++, x, G, z, hdg); put(cSh, nStatic++, x + off.x * 0.25, G + 0.17, z + off.z * 0.25, hdg, c.w, 1, c.l); };
      plan.planes.forEach((p, i) => {
        for (const m of [body, paint, glass]) put(m, i, p.x, G + 3.22 * p.k, p.z, p.hdg, p.k);
        paint.setColorAt(i, C.setHex(LIVERY[Math.floor(rnd() * LIVERY.length)]));
        const f = fwdOf(p.hdg), r = { x: -f.z, z: f.x };
        // 큰 기체는 동체 반지름만큼 바깥으로
        const at = (kind, a, b, dh) => car(kind, p.x + r.x * a + f.x * b * p.k, p.z + r.z * a + f.z * b * p.k, p.hdg + dh);
        for (const [kind, a, b, dh, pr] of SPOTS) if (rnd() < pr) at(kind, kind === 'fuel' ? a * p.k : a + 2 * (p.k - 1), b, dh);
        if (p.stand.remote) at('stairs', -5.6 - 2 * (p.k - 1), 11.5, 90);
      });
      for (const m of [body, paint, glass]) { m.count = plan.planes.length; m.instanceMatrix.needsUpdate = true; }
      if (paint.instanceColor) paint.instanceColor.needsUpdate = true;
      // 움직이는 차량: 터미널 앞 도로를 왕복
      movers = []; const kinds = ['baggage', 'van', 'baggage', 'bus', 'van', 'catering'];
      if (density > 0 && roads.length) for (let i = 0; i < Math.min(lim.cars, Math.ceil(roads.reduce((a, r) => a + r.total, 0) / 160)); i++) {
        const road = roads[i % roads.length], kind = kinds[i % kinds.length];
        movers.push({ road, kind, idx: n[kind]++, sh: nStatic + movers.length, u: rnd() * 2 * road.total, v: 5 + rnd() * 3 });
      }
      for (const k in cars) cars[k].count = n[k];
      cSh.count = nStatic + movers.length;
      placeShadows(); moveCars(0);
      for (const m of g.children) { m.instanceMatrix.needsUpdate = true; m.visible = m.count > 0; if (m.count) m.computeBoundingSphere(); }
      for (const k in cars) if (movers.some(o => o.kind === k)) cars[k].frustumCulled = false;
      if (movers.length) cSh.frustumCulled = false;
      pSh.visible = cSh.visible = strength > 0.03;
    },
    update(dt, cam) {
      const d = Math.hypot(cam.x - ap.geo.pos.x, cam.z - ap.geo.pos.z, cam.y - elev);
      g.visible = d < lim.far;
      if (g.visible && dt > 0 && movers.length) moveCars(dt);
    },
    /** 내 기체가 주기된 비행기와 겹치는가 */
    touching(pos, hdg) {
      if (!prints.length || pos.y - elev > 12 || Math.hypot(pos.x - ap.geo.pos.x, pos.z - ap.geo.pos.z) > 8000) return false;
      const A = footprint(pos, hdg); return prints.some(b => hits(A, b));
    },
  };
  function moveCars(dt) {
    const touched = new Set();
    for (const o of movers) {
      o.u = (o.u + o.v * dt) % (2 * o.road.total);
      const back = o.u > o.road.total, s = back ? 2 * o.road.total - o.u : o.u, p = o.road.at(s), sg = back ? -1 : 1;
      const x = p.x - p.dz * sg * 1.5, z = p.z + p.dx * sg * 1.5, hdg = Math.atan2(p.dx * sg, -p.dz * sg) / rad, c = CAR[o.kind];
      put(cars[o.kind], o.idx, x, G, z, hdg); put(cSh, o.sh, x + off.x * 0.25, G + 0.17, z + off.z * 0.25, hdg, c.w, 1, c.l);
      touched.add(cars[o.kind]);
    }
    for (const m of touched) m.instanceMatrix.needsUpdate = true;
    if (movers.length && strength > 0.03) cSh.instanceMatrix.needsUpdate = true;
  }
  g.userData.setLight = ({ level, sun, shadow }) => {
    glassMat.emissiveIntensity = level * 0.7;
    strength = shadow; shMat.opacity = shadow;
    const h = Math.hypot(sun.x, sun.z) || 1, cot = Math.min(3.5, h / Math.max(0.05, sun.y)) * 2.6;
    off = { x: -sun.x / h * cot, z: -sun.z / h * cot };
    placeShadows(); pSh.visible = cSh.visible = shadow > 0.03;
  };
  g.userData.traffic = api;
  return api;
}

/** 터미널과 기수 사이 도로: 나란한 주기장을 차례로 이은 길 */
function serviceRoads(ap) {
  const net = ap.net, blds = (ap.geo.osmGeo?.buildings || []).filter(b => !((b.minH || 0) > 3)), S = net.stands.filter(s => s.faceQ && s.termDist >= 25);
  const pt = (s) => { const f = fwdOf(s.hdg), d = Math.min(s.termDist - 3.4, 24); return { x: s.x + f.x * d, z: s.z + f.z * d }; };
  const boxes = net.stands.map(s => footprint(s, s.hdg, 1, 0.5));
  const free = (a, b) => {
    const L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(L / 4), dx = (b.x - a.x) / L, dz = (b.z - a.z) / L;
    const lane = [{ cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, f: { x: dx, z: dz }, hl: L / 2, hw: 2.9 }];
    if (boxes.some(x => hits(x, lane))) return false;
    for (let i = 0; i <= n; i++) for (const e of [-3, 0, 3]) { const p = { x: a.x + dx * L * i / n - dz * e, z: a.z + dz * L * i / n + dx * e }; if (blds.some(b => b.rings.some(r => pointInRing(r.outer, p)))) return false; }
    return true;
  };
  const next = new Map(), prev = new Set();
  for (const s of S) {
    const f = fwdOf(s.hdg), a = pt(s); let best = null;
    for (const o of S) {
      if (o === s || prev.has(o) || f.x * fwdOf(o.hdg).x + f.z * fwdOf(o.hdg).z < 0.8) continue;
      const b = pt(o), dx = b.x - a.x, dz = b.z - a.z, v = -dx * f.z + dz * f.x, d = Math.hypot(dx, dz);
      if (v < 18 || d > 100 || v < d * 0.85 || (best && d >= best.d)) continue;
      if (free(a, b)) best = { o, d };
    }
    if (best) { next.set(s, best.o); prev.add(best.o); }
  }
  const roads = [];
  for (const s of S) {
    if (prev.has(s) || !next.has(s)) continue;
    const pts = []; for (let c = s, i = 0; c && i < 200; c = next.get(c), i++) pts.push(pt(c));
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const total = cum[cum.length - 1];
    if (total < 60) continue;
    roads.push({ total, pts, at(u) { let i = 1; while (i < cum.length - 1 && cum[i] < u) i++; const a = pts[i - 1], b = pts[i], L = cum[i] - cum[i - 1], t = (u - cum[i - 1]) / L; return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: (b.x - a.x) / L, dz: (b.z - a.z) / L }; } });
  }
  return roads.sort((a, b) => b.total - a.total);
}

/* ───────── 내 비행기 앞 토잉카 ───────── */
export class PushTug {
  constructor(scene) {
    const m = new Mesher().wheels([-2.6, 2.4], 2.9, 0.5).box(0, 0.35, 0.3, 2.8, 0.8, 7, 0xe4b322).box(0, 1.15, -2.2, 2.4, 1.0, 1.7, 0x1c2a36).box(0, 2.15, -2.2, 2.4, 0.12, 1.8, 0xe4b322).box(0, 2.27, -2.2, 0.4, 0.25, 0.4, 0xff8a1a);
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mesh = new THREE.Mesh(m.geo(), this.mat); this.mesh.visible = false; scene.add(this.mesh);
    this.leave = null;
  }
  /** 게이트 · 푸시백 중에는 앞바퀴에 붙어 있고, 끝나면 비워 둔 게이트로 돌아감 */
  update(dt, ac, taxi, glow = 0) {
    const st = taxi.active && taxi.mode === 'out' ? taxi.stage : null, m = this.mesh;
    this.mat.emissive.setRGB(0.3, 0.27, 0.2).multiplyScalar(glow);
    const f = fwdOf(ac.heading), y = ac.groundAt(ac.pos.x, ac.pos.z) + 0.12;
    const x = ac.pos.x + f.x * 15.6, z = ac.pos.z + f.z * 15.6;
    if (st === 'gate' || st === 'pushWait' || st === 'push') { m.visible = true; m.position.set(x, y, z); m.rotation.y = -ac.heading * rad; this.leave = null; return; }
    if (!st || !taxi.stand) { if (!st) { m.visible = false; this.leave = null; } return; }
    if (st === 'pushed' && !this.leave && m.visible) {
      const s = taxi.stand; this.leave = { t: -2, a: { x, z }, c: { x: x + f.x * 28, z: z + f.z * 28 }, b: { x: s.x, z: s.z }, h: ac.heading };
      this.leave.T = (Math.hypot(this.leave.b.x - x, this.leave.b.z - z) + 45) / 7;
    }
    const L = this.leave; if (!L || L.t >= L.T) return;
    L.t = Math.min(L.T, L.t + dt); if (L.t <= 0) return;
    const t = L.t / L.T, u = 1 - t, X = (k) => u * u * L.a[k] + 2 * u * t * L.c[k] + t * t * L.b[k], D = (k) => 2 * u * (L.c[k] - L.a[k]) + 2 * t * (L.b[k] - L.c[k]);
    m.position.set(X('x'), y, X('z')); m.rotation.y = -Math.atan2(D('x'), -D('z'));
  }
}
