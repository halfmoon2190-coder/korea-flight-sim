// 탑승교 그리기와 움직임: 주기된 비행기 · 내 게이트에는 붙고, 빈 게이트에서는 물러나 있음
import * as THREE from '../../vendor/three.module.min.js';
import { bridgeTexture } from './textures.js';
import { BRIDGE_T } from './gates.js';

const PARTS = 6;      // 통로 2, 문 앞 칸 1, 회전축 기둥 1, 받침 다리 1, 바퀴 1

export function buildJetBridges(ap, quality) {
  const elev = ap.geo.elev, list = ap.bridges, nFix = list.reduce((n, b) => n + b.fixed.length - 1, 0);
  const box = new THREE.BoxGeometry(1, 1, 1);
  { const u = box.attributes.uv, n = box.attributes.normal; for (let i = 0; i < u.count; i++) if (Math.abs(n.getY(i)) > 0.5) u.setXY(i, 0.03, 0.02); }   // 지붕 · 바닥은 단색
  const map = bridgeTexture(), mat = new THREE.MeshLambertMaterial({ map, emissive: 0xffe0b0, emissiveMap: map, emissiveIntensity: 0 });
  const mesh = new THREE.InstancedMesh(box, mat, nFix + list.length * PARTS);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.castShadow = quality !== 'low';
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), none = new THREE.Matrix4().makeScale(0, 0, 0);
  const put = (i, a, b, w, y0, h) => {
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz); if (L < 0.05) { mesh.setMatrixAt(i, none); return; }
    q.setFromAxisAngle(up, -Math.atan2(dz, dx)); sc.set(L, h, w); p.set((a.x + b.x) / 2, elev + y0 + h / 2, (a.z + b.z) / 2); mesh.setMatrixAt(i, m.compose(p, q, sc));
  };
  const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
  let k = 0;
  for (const b of list) for (let i = 1; i < b.fixed.length; i++) put(k++, b.fixed[i - 1], b.fixed[i], 3.4, 4, 3.3);
  const state = list.map((b, i) => ({ b, i0: nFix + i * PARTS, t: 0, to: 0, k: 1 }));      // t: 0 물러남 ~ 1 붙음

  function pose(s) {
    const { b, i0 } = s, R = b.rest, D = b.dock(s.k);
    if (!R && !D) { for (let i = 0; i < PARTS; i++) mesh.setMatrixAt(i0 + i, none); return; }
    const t = D && R ? s.t * s.t * (3 - 2 * s.t) : D ? 1 : 0, A = R || D, B = D || R, E = mix(A[1], B[1], t), T = mix(A[2], B[2], t);
    put(i0, b.V, E, 3.2, 4, 3.2); put(i0 + 1, E, T, 3.0, 4.05, 3.1);
    // 문 앞 칸: 붙으면 동체를 향하고, 물러나면 통로 끝에 짧게
    const L = Math.hypot(T.x - E.x, T.z - E.z) || 1, u = { x: (T.x - E.x) / L, z: (T.z - E.z) / L };
    const c0 = s.b.stand && D ? b.cab(s.k) : null, r0 = [T, { x: T.x + u.x * 1.2, z: T.z + u.z * 1.2 }];
    if (c0 && t > 0.97) put(i0 + 2, c0[0], c0[1], 3.0, 3.95, 3.3); else put(i0 + 2, r0[0], r0[1], 3.1, 3.95, 3.3);
    const at = (o, d) => ({ x: o.x + u.x * d, z: o.z + u.z * d }), leg = at(T, -Math.min(5, L * 0.6));
    put(i0 + 3, at(b.V, -1.2), at(b.V, 1.2), 2.4, 0, 4.1); put(i0 + 4, at(leg, -0.35), at(leg, 0.35), 2.8, 0.9, 3.2); put(i0 + 5, at(leg, -0.9), at(leg, 0.9), 3.2, 0.1, 0.9);
  }
  state.forEach(pose); mesh.computeBoundingSphere();
  if (mesh.boundingSphere) mesh.boundingSphere.radius += 40;
  const done = () => { mesh.instanceMatrix.needsUpdate = true; };
  return {
    mesh, state,
    setLevel: (v) => { mat.emissiveIntensity = v * 0.3; },
    /** 비행 시작: 주기된 비행기에는 붙이고 나머지는 물림 (바로 적용) */
    setPlan(planes, mine = null) {
      const by = new Map(planes.filter(p => p.dock).map(p => [p.stand, p.k])); if (mine) by.set(mine, 1);
      for (const s of state) { const on = s.b.stand && s.b.stand.bridge === s.b && by.has(s.b.stand); s.k = on ? by.get(s.b.stand) : 1; s.t = s.to = on ? 1 : 0; pose(s); }
      done();
    },
    /** 내 게이트 탑승교: on = 붙임 */
    setMine(stand, on) { const s = stand?.bridge && state.find(q => q.b === stand.bridge); if (s) s.to = on ? 1 : 0; },
    update(dt) {
      let ch = false;
      for (const s of state) if (s.t !== s.to) { s.t = s.to > s.t ? Math.min(s.to, s.t + dt / BRIDGE_T) : Math.max(s.to, s.t - dt / BRIDGE_T); pose(s); ch = true; }
      if (ch) done();
    },
  };
}
