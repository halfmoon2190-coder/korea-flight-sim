// OSM 공항 시설 렌더링: 계류장 포장 · 건물(높이 반영 돌출) · 탑승교 · 관제탑
// 데이터: © OpenStreetMap contributors (ODbL)
import * as THREE from '../../vendor/three.module.min.js';
import { facade, bridgeTexture, concreteTexture, CONCRETE_M, pavementMaterial, planarUV } from './textures.js';
import { buildSigns, buildShadows, planFlood, buildMasts } from './airportdetail.js';
import { mulberry } from './world.js';
import { pointInRing } from './osmnet.js';

const V2 = (p) => new THREE.Vector2(p.x, p.z);

function signedArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j].x - r[i].x) * (r[j].z + r[i].z);
  return a / 2;          // > 0 : x-z 평면에서 시계 방향(위에서 볼 때)
}
function cleanRing(r) {
  const o = r.slice();
  if (o.length > 1 && Math.hypot(o[0].x - o[o.length - 1].x, o[0].z - o[o.length - 1].z) < 0.01) o.pop();
  return o;
}

/** 다각형(구멍 포함)을 y 높이 수평면 삼각형으로 → arr(위쪽 법선) */
function fillPoly(arr, outer, holes, y, col, colArr) {
  const o = cleanRing(outer), hs = holes.map(cleanRing).filter(h => h.length >= 3);
  if (o.length < 3) return;
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(o.map(V2), hs.map(h => h.map(V2))); } catch { return; }
  const all = [...o, ...hs.flat()];
  for (const [a, b, c] of tris) {
    const A = all[a], B = all[b], C = all[c];
    // 위쪽(+y) 법선이 되도록 정렬: (B-A)×(C-A) 의 y = dz1*dx2 - dx1*dz2
    const ny = (B.z - A.z) * (C.x - A.x) - (B.x - A.x) * (C.z - A.z);
    const seq = ny >= 0 ? [A, B, C] : [A, C, B];
    for (const p of seq) { arr.push(p.x, y, p.z); if (colArr) colArr.push(col.r, col.g, col.b); }
  }
}

const WHITE = new THREE.Color(0xffffff);
const PAL = {
  terminal: { wall: 0xaebdc8, roof: 0x8c9ba6 },
  hangar: { wall: 0xc8c8c0, roof: 0x7f8a8e },
  control_tower: { wall: 0xdcdcd4, roof: 0x2c4a5c },
  other: { wall: 0xd2cdc3, roof: 0x9b958b },
};

export function buildOsmFacilities(ap, quality) {
  const g = new THREE.Group();
  const og = ap.geo.osmGeo, elev = ap.geo.elev;
  const fine = quality !== 'low';                 // 낮음: 질감 얼룩 · 그림자 · 지붕 설비 생략
  const flood = planFlood(ap);
  const levels = [(k) => { flood.level.value = k * 1.7; }];

  // ── 계류장 (OSM 계류장 + 주기장마다 터미널 벽 ~ 통로 사이 포장: 계류장 자료가 빠진 곳 보완) ──
  const apr = [];
  for (const a of og.aprons) fillPoly(apr, a.outer, a.holes, elev + 0.10);
  for (const s of ap.net?.stands || []) {
    const P = ap.net.nodes[s.lane];
    const h = s.hdg * Math.PI / 180, f = { x: Math.sin(h), z: -Math.cos(h) }, r = { x: -f.z, z: f.x };
    const front = Math.min(s.faceQ ? s.termDist : 30, 45), back = Math.hypot(P.x - s.x, P.z - s.z) + 14, hw = 44;
    const q = [[front, -hw], [front, hw], [-back, hw], [-back, -hw]].map(([a, b]) => ({ x: s.x + f.x * a + r.x * b, z: s.z + f.z * a + r.z * b }));
    fillPoly(apr, [...q, q[0]], [], elev + 0.10);
  }
  if (apr.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(apr, 3));
    geo.setAttribute('uv', planarUV(apr, ap.geo.pos || ap.geo.runways[0].A, ap.geo.runways[0].dir, CONCRETE_M));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, pavementMaterial({ color: 0xb2b1aa, map: concreteTexture() }, { macro: fine ? 0.32 : 0, flood }));
    m.receiveShadow = quality !== 'low';
    g.add(m);
  }

  // ── 건물: 외벽(종류별 질감) + 지붕 · 처마 ──
  const walls = { terminal: { pos: [], col: [], uv: [] }, hangar: { pos: [], col: [], uv: [] }, other: { pos: [], col: [], uv: [] } };
  const pos = [], col = [];                       // 지붕 · 처마
  const c = new THREE.Color(), units = [], rnd = mulberry(ap.icao.charCodeAt(3));
  const blds = [...og.buildings, ...missingTerminals(ap)].filter(b => !(b.kind === 'roof' && b.h < 4));
  for (const b of blds) {
    const pal = PAL[b.kind] || PAL.other;
    const type = b.kind === 'terminal' ? 'terminal' : b.kind === 'hangar' || b.kind === 'industrial' || /cargo/i.test(b.name) ? 'hangar' : 'other';
    const F = facade(type), W = walls[type], tint = b.kind === 'terminal' ? 1 : 0.86 + rnd() * 0.14;
    const top = elev + b.h, bot = elev + (b.minH || 0) - 0.05;
    const eave = Math.min(type === 'terminal' ? 1.8 : 0.9, (top - bot) * 0.25), wt = top - eave;
    for (const rg of b.rings) {
      for (const ring of [rg.outer, ...rg.holes]) {
        const r = cleanRing(ring);
        if (r.length < 3) continue;
        // signedArea > 0 인 방향이면 아래 사각형의 법선이 바깥쪽 — 바깥 고리는 그 방향으로, 구멍은 반대로
        const cw = signedArea(r) > 0, isHole = ring !== rg.outer;
        const seq = (cw === isHole) ? r.slice().reverse() : r;
        c.set(pal.wall).lerp(WHITE, 0.45);
        let run = 0;
        for (let i = 0; i < seq.length; i++) {
          const p = seq[i], q = seq[(i + 1) % seq.length], L = Math.hypot(q.x - p.x, q.z - p.z);
          // 아래쪽이 살짝 어두운 외벽 (땅에 가까울수록 빛이 덜 듦)
          const u0 = run / F.w, u1 = (run + L) / F.w, vt = (wt - bot) / F.h; run += L;
          const lo = tint * 0.74, hi = tint;
          for (const [v, y, u, t, k] of [[p, bot, u0, 0, lo], [p, wt, u0, vt, hi], [q, wt, u1, vt, hi], [p, bot, u0, 0, lo], [q, wt, u1, vt, hi], [q, bot, u1, 0, lo]]) {
            W.pos.push(v.x, y, v.z); W.uv.push(u, t); W.col.push(k, k, k);
          }
          for (const [v, y] of [[p, wt], [p, top], [q, top], [p, wt], [q, top], [q, wt]]) { pos.push(v.x, y, v.z); col.push(c.r, c.g, c.b); }
        }
      }
      c.set(pal.roof);
      fillPoly(pos, rg.outer, rg.holes, top, c, col);
    }
    // 지붕 설비 (환기 · 냉방 장치)
    if (fine && b.size > 45) {
      const R = b.rings[0], xs = R.outer.map(p => p.x), zs = R.outer.map(p => p.z);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), n = Math.min(60, (x1 - x0) * (z1 - z0) / 1400);
      for (let i = 0; i < n; i++) {
        const p = { x: x0 + rnd() * (x1 - x0), z: z0 + rnd() * (z1 - z0) };
        if ([[0, 0], [7, 0], [-7, 0], [0, 7], [0, -7]].every(([a, e]) => { const t = { x: p.x + a, z: p.z + e }; return pointInRing(R.outer, t) && !R.holes.some(h => pointInRing(h, t)); }))
          units.push({ ...p, y: top, w: 3 + rnd() * 5, d: 3 + rnd() * 4, h: 1.4 + rnd() * 1.6, a: Math.atan2(R.outer[1].z - R.outer[0].z, R.outer[1].x - R.outer[0].x) });
      }
    }
  }
  const solid = (P, C, mat, U) => {
    if (!P.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    if (U) geo.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = fine;                       // 건물 그림자는 buildShadows가 따로 그림
    g.add(m);
  };
  for (const [type, W] of Object.entries(walls)) {
    const F = facade(type), mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: F.map, emissive: 0xffffff, emissiveMap: F.glow, emissiveIntensity: 0 });
    levels.push((k) => { mat.emissiveIntensity = k * (type === 'terminal' ? 0.85 : 0.7); });
    solid(W.pos, W.col, mat, W.uv);
  }
  solid(pos, col, pavementMaterial({ vertexColors: true }, { macro: fine ? 0.35 : 0 }));
  if (units.length) {
    const ug = new THREE.BoxGeometry(1, 1, 1); ug.translate(0, 0.5, 0);
    const inst = new THREE.InstancedMesh(ug, new THREE.MeshLambertMaterial({ color: 0xb9bdbd }), units.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    units.forEach((u, i) => inst.setMatrixAt(i, m.compose(new THREE.Vector3(u.x, u.y, u.z), q.setFromAxisAngle(up, -u.a), new THREE.Vector3(u.w, u.h, u.d))));
    inst.computeBoundingSphere(); g.add(inst);
  }
  let shadow = null;
  if (fine) { shadow = buildShadows(ap, blds, quality); if (shadow) g.add(shadow.mesh); }

  // ── 탑승교: OSM 탑승교가 없으면 주기장마다 터미널 벽 → 앞문(기준점 앞 12m, 왼쪽 3.5m) ──
  const jb = [];
  const seg = (a, b, w, y0, h) => jb.push({ a, b, w, y0, h });
  const stands = ap.net?.stands || [];
  const hasOsmJb = og.jetBridges.length > 0;
  if (hasOsmJb) {
    for (const l of og.jetBridges) {
      for (let i = 1; i < l.length; i++) seg(l[i - 1], l[i], 3.6, 4, 3.4);
      // 끝에서 6m 안쪽 받침 다리
      const a = l[l.length - 2], b = l[l.length - 1], L = Math.hypot(b.x - a.x, b.z - a.z);
      if (L > 9) { const t = 1 - 6 / L, p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, ux = (b.x - a.x) / L * 0.4, uz = (b.z - a.z) / L * 0.4; seg({ x: p.x - ux, z: p.z - uz }, { x: p.x + ux, z: p.z + uz }, 3, 0, 4); }
    }
  }
  for (const s of stands) {
    if (!s.faceQ || s.termDist > 70) continue;
    const h = s.hdg * Math.PI / 180, f = { x: Math.sin(h), z: -Math.cos(h) }, left = { x: f.z, z: -f.x };
    const door = { x: s.x + f.x * 12 + left.x * 3.5, z: s.z + f.z * 12 + left.z * 3.5 };
    if (hasOsmJb && og.jetBridges.some(l => l.some(p => Math.hypot(p.x - door.x, p.z - door.z) < 25))) continue;
    const L = Math.hypot(door.x - s.faceQ.x, door.z - s.faceQ.z);
    if (L < 6 || L > 60) continue;
    seg(s.faceQ, door, 3.6, 4, 3.4);
    // 회전부(로툰다) 기둥
    seg({ x: door.x - f.x * 1.5, z: door.z - f.z * 1.5 }, { x: door.x + f.x * 1.5, z: door.z + f.z * 1.5 }, 2.2, 0, 4);
  }
  if (jb.length) {
    const box = new THREE.BoxGeometry(1, 1, 1);
    { const u = box.attributes.uv, n = box.attributes.normal; for (let i = 0; i < u.count; i++) if (Math.abs(n.getY(i)) > 0.5) u.setXY(i, 0.03, 0.02); }   // 지붕 · 바닥은 단색
    const jbMat = new THREE.MeshLambertMaterial({ map: bridgeTexture(), emissive: 0xffe0b0, emissiveMap: bridgeTexture(), emissiveIntensity: 0 });
    const inst = new THREE.InstancedMesh(box, jbMat, jb.length);
    levels.push((k) => { jbMat.emissiveIntensity = k * 0.3; });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    jb.forEach((s, i) => {
      const dx = s.b.x - s.a.x, dz = s.b.z - s.a.z, L = Math.hypot(dx, dz);
      q.setFromAxisAngle(up, -Math.atan2(dz, dx));
      sc.set(L, s.h, s.w);
      p.set((s.a.x + s.b.x) / 2, elev + s.y0 + s.h / 2, (s.a.z + s.b.z) / 2);
      m.compose(p, q, sc);
      inst.setMatrixAt(i, m);
    });
    inst.castShadow = quality !== 'low';
    g.add(inst);
  }

  // ── 관제탑 (OSM 건물로 이미 그렸으면 상단 관제실만) ──
  const tw = ap.geo.tower, twH = ap.geo.towerH || 60;
  const drawn = og.buildings.some(b => b.kind === 'control_tower' && Math.hypot(b.center.x - tw.x, b.center.z - tw.z) < 30);
  if (!drawn) {
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4, 6, twH, 12), new THREE.MeshLambertMaterial({ color: 0xd8d8d0 }));
    shaft.position.set(tw.x, elev + twH / 2, tw.z); g.add(shaft);
  }
  const cab = new THREE.Mesh(new THREE.CylinderGeometry(10, 8, 8, 12), new THREE.MeshLambertMaterial({ color: 0x2c4a5c }));
  cab.position.set(tw.x, elev + twH + 4, tw.z); g.add(cab);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(10.8, 10.8, 1, 12), new THREE.MeshLambertMaterial({ color: 0xd8d8d0 }));
  cap.position.set(tw.x, elev + twH + 8.4, tw.z); g.add(cap);

  // ── 표지판 · 투광등 ──
  const signs = buildSigns(ap, quality, flood), masts = buildMasts(ap, flood);
  g.add(signs.group, masts.group); levels.push(signs.setLevel, masts.setLevel);
  g.userData.setLight = ({ level, sun, shadow: st }) => { for (const f of levels) f(level); shadow?.set(sun, st); };
  g.userData.flood = flood;
  return g;
}

/** 탑승교 뿌리 근처에 건물 자료가 없으면(예: 김해) 탑승교 뿌리 뒤로 근사 터미널 상자를 세움 */
function missingTerminals(ap) {
  const og = ap.geo.osmGeo, stands = (ap.net?.stands || []).filter(s => s.faceQ && !s.remote);
  const near = (p) => og.buildings.some(b => b.size > 30 && b.rings[0].outer.some((q, i, o) => {
    if (!i) return false;
    const a = o[i - 1], dx = q.x - a.x, dz = q.z - a.z, L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2));
    return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t) < 35;
  }));
  const lack = stands.filter(s => !near(s.faceQ));
  if (lack.length < 2) return [];
  // 주기장마다 탑승교 뿌리 뒤로 블록 하나 (겹쳐서 실제 배치의 곡선 · 꺾임을 따라감)
  const out = [];
  for (const s of lack) {
    const h = s.hdg * Math.PI / 180, fx = Math.sin(h), fz = -Math.cos(h), ax = -fz, az = fx, q = s.faceQ;
    const P = (a, d) => ({ x: q.x + ax * a + fx * d, z: q.z + az * a + fz * d });
    const ring = [P(-36, 1), P(36, 1), P(36, 62), P(-36, 62)];
    ring.push(ring[0]);
    out.push({ kind: 'terminal', name: '(근사) 여객터미널', h: 18, minH: 0, rings: [{ outer: ring, holes: [] }], center: P(0, 31), size: 72 });
  }
  return out;
}
