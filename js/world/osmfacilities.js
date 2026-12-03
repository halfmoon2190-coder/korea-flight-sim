// OSM 공항 시설 렌더링: 계류장 포장 · 건물(높이 반영 돌출) · 탑승교 · 관제탑
// 데이터: © OpenStreetMap contributors (ODbL)
import * as THREE from '../../vendor/three.module.min.js';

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

const PAL = {
  terminal: { wall: 0xaebdc8, roof: 0x8c9ba6 },
  hangar: { wall: 0xc8c8c0, roof: 0x7f8a8e },
  control_tower: { wall: 0xdcdcd4, roof: 0x2c4a5c },
  other: { wall: 0xd2cdc3, roof: 0x9b958b },
};

export function buildOsmFacilities(ap, quality) {
  const g = new THREE.Group();
  const og = ap.geo.osmGeo, elev = ap.geo.elev;

  // ── 계류장 ──
  const apr = [];
  for (const a of og.aprons) fillPoly(apr, a.outer, a.holes, elev + 0.05);
  if (apr.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(apr, 3));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x9a9a95, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    m.receiveShadow = quality !== 'low';
    g.add(m);
  }

  // ── 건물 ──
  const pos = [], col = [];
  const c = new THREE.Color();
  for (const b of og.buildings) {
    if (b.kind === 'roof' && b.h < 4) continue;
    const pal = PAL[b.kind] || PAL.other;
    const top = elev + b.h, bot = elev + (b.minH || 0) - 1;
    for (const rg of b.rings) {
      for (const ring of [rg.outer, ...rg.holes]) {
        const r = cleanRing(ring);
        if (r.length < 3) continue;
        // signedArea > 0 인 방향이면 아래 사각형의 법선이 바깥쪽 — 바깥 고리는 그 방향으로, 구멍은 반대로
        const cw = signedArea(r) > 0, isHole = ring !== rg.outer;
        const seq = (cw === isHole) ? r.slice().reverse() : r;
        c.set(pal.wall);
        for (let i = 0; i < seq.length; i++) {
          const p = seq[i], q = seq[(i + 1) % seq.length];
          // 벽 사각형 (바깥 법선) — 방향에 따라 약간 음영
          const sh = 0.86 + 0.14 * Math.abs(Math.cos(Math.atan2(q.z - p.z, q.x - p.x) + 0.6));
          const cc = { r: c.r * sh, g: c.g * sh, b: c.b * sh };
          const quad = [[p, bot], [p, top], [q, top], [p, bot], [q, top], [q, bot]];
          for (const [v, y] of quad) { pos.push(v.x, y, v.z); col.push(cc.r, cc.g, cc.b); }
        }
      }
      c.set(pal.roof);
      fillPoly(pos, rg.outer, rg.holes, top, c, col);
    }
  }
  if (pos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    m.castShadow = m.receiveShadow = quality !== 'low';
    g.add(m);
  }

  // ── 탑승교: OSM 탑승교가 없으면 주기장마다 터미널 벽 → 앞문(기준점 앞 12m, 왼쪽 3.5m) ──
  const jb = [];
  const seg = (a, b, w, y0, h) => jb.push({ a, b, w, y0, h });
  const stands = ap.net?.stands || [];
  const hasOsmJb = og.jetBridges.length > 0;
  if (hasOsmJb) {
    for (const l of og.jetBridges) for (let i = 1; i < l.length; i++) seg(l[i - 1], l[i], 3.6, 4, 3.4);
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
    const inst = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial({ color: 0xbfc6cc }), jb.length);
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
  cab.position.set(tw.x, elev + twH + (drawn ? 4 : 4), tw.z); g.add(cab);
  return g;
}
