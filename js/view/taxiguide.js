// 지상 활주 안내: 3D 초록 안내선(follow-the-greens) · 활성 정지선 등 · 지상 지도(2D)
import * as THREE from '../../vendor/three.module.min.js';

const AHEAD = 650, STEP = 6, MAXN = Math.ceil(AHEAD / STEP) + 2;

export class TaxiGuide {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    // 초록 안내 등
    this.ptsGeo = new THREE.BufferGeometry();
    this.ptsGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXN * 3), 3));
    this.points = new THREE.Points(this.ptsGeo, new THREE.PointsMaterial({ color: 0x50ff7a, size: 3.2, sizeAttenuation: false, fog: false }));
    this.points.frustumCulled = false;
    // 초록 띠
    this.ribGeo = new THREE.BufferGeometry();
    this.ribGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXN * 6 * 3), 3));
    this.ribbon = new THREE.Mesh(this.ribGeo, new THREE.MeshBasicMaterial({ color: 0x38f070, transparent: true, opacity: 0.55, depthWrite: false,
      side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }));
    this.ribbon.frustumCulled = false;
    // 활성 정지선 (빨강, 밝게)
    this.stopGeo = new THREE.BufferGeometry();
    this.stopGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3));
    this.stopBar = new THREE.Points(this.stopGeo, new THREE.PointsMaterial({ color: 0xff2a1a, size: 5, sizeAttenuation: false, fog: false }));
    this.stopBar.frustumCulled = false;
    this.group.add(this.points, this.ribbon, this.stopBar);
    this.t = 0;
  }

  update(taxi, dt) {
    const show = taxi.active && taxi.path.length > 1 && taxi.stage !== 'push' && taxi.stage !== 'pushWait';
    this.group.visible = show;
    if (!show) return;
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.15;
    const y = taxi.ap.geo.elev;
    const end = Math.min(taxi.total, taxi.s + AHEAD);
    const pos = this.ptsGeo.attributes.position.array, rib = this.ribGeo.attributes.position.array;
    let n = 0, m = 0, prev = null;
    for (let s = Math.max(0, taxi.s + 8); s <= end; s += STEP) {
      const p = taxi.pointAt(s);
      pos[n * 3] = p.x; pos[n * 3 + 1] = y + 0.45; pos[n * 3 + 2] = p.z; n++;
      if (prev) {
        const dx = p.x - prev.x, dz = p.z - prev.z, L = Math.hypot(dx, dz) || 1, nx = -dz / L * 0.7, nz = dx / L * 0.7;
        const q = [[prev.x + nx, prev.z + nz], [p.x + nx, p.z + nz], [p.x - nx, p.z - nz], [prev.x - nx, prev.z - nz]];
        for (const k of [0, 1, 2, 0, 2, 3]) { rib[m++] = q[k][0]; rib[m++] = y + 0.22; rib[m++] = q[k][1]; }
      }
      prev = p;
      if (n >= MAXN) break;
    }
    this.ptsGeo.setDrawRange(0, n); this.ptsGeo.attributes.position.needsUpdate = true;
    this.ribGeo.setDrawRange(0, m / 3); this.ribGeo.attributes.position.needsUpdate = true;
    // 활성 정지선
    const h = taxi.nextHold();
    this.stopBar.visible = !!h && h.s - taxi.s < 900;
    if (h) {
      const a = taxi.pointAt(h.s - 1), b = taxi.pointAt(h.s + 1);
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1, rx = -dz / L, rz = dx / L;
      const sp = this.stopGeo.attributes.position.array;
      for (let k = 0; k < 9; k++) { const o = (k - 4) * 2.8; sp[k * 3] = h.node.x + rx * o; sp[k * 3 + 1] = y + 0.6; sp[k * 3 + 2] = h.node.z + rz * o; }
      this.stopGeo.attributes.position.needsUpdate = true;
    }
  }
}

/** 지상 지도: 기수 방향이 위, 기체 중심 반경 약 600m */
export function drawTaxiMap(cv, taxi, ac) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), W = 250, H = 250;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#0b1a12'; g.fillRect(0, 0, W, H);
  const sc = 0.2;                         // px per m
  const cx = W / 2, cy = H * 0.66;
  const h = ac.heading * Math.PI / 180, ch = Math.cos(h), sh = Math.sin(h);
  // 월드 → 화면 (기수 위)
  const P = (x, z) => {
    const dx = x - ac.pos.x, dz = z - ac.pos.z;
    const r = dx * ch + dz * sh, f = dx * sh - dz * ch;
    return [cx + r * sc, cy - f * sc];
  };
  const net = taxi.net, geo = taxi.ap.geo;
  g.lineCap = 'round';
  // 터미널
  g.fillStyle = '#3a4a58';
  for (const t of geo.terminals) {
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => P(t.center.x + t.dir.x * a * t.len / 2 + t.rt.x * b * t.wid / 2, t.center.z + t.dir.z * a * t.len / 2 + t.rt.z * b * t.wid / 2));
    g.beginPath(); c.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); g.closePath(); g.fill();
  }
  // OSM: 계류장 · 건물 (화면 근처만)
  if (geo.osmGeo) {
    const near = (pts) => pts.some(p => Math.abs(p.x - ac.pos.x) < 1500 && Math.abs(p.z - ac.pos.z) < 1500);
    const poly = (pts) => { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(...P(p.x, p.z)) : g.moveTo(...P(p.x, p.z))); g.closePath(); g.fill(); };
    g.fillStyle = '#26332b';
    for (const a of geo.osmGeo.aprons) if (near(a.outer)) poly(a.outer);
    g.fillStyle = '#3a4a58';
    for (const b of geo.osmGeo.buildings) if (b.size > 25 && near(b.rings[0].outer)) poly(b.rings[0].outer);
  }
  // 유도로
  g.strokeStyle = '#596158'; g.lineWidth = Math.max(2, 23 * sc);
  g.beginPath();
  for (const e of net.edges) {
    if (e.dead || e.kind === 'stand') continue;
    const a = net.nodes[e.a], b = net.nodes[e.b];
    g.moveTo(...P(a.x, a.z)); g.lineTo(...P(b.x, b.z));
  }
  g.stroke();
  // 활주로
  for (const r of geo.runways) {
    g.strokeStyle = '#1d1f22'; g.lineWidth = Math.max(4, r.W * sc);
    g.beginPath(); g.moveTo(...P(r.A.x, r.A.z)); g.lineTo(...P(r.B.x, r.B.z)); g.stroke();
    g.strokeStyle = '#d8d8d8'; g.lineWidth = 1; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(...P(r.A.x, r.A.z)); g.lineTo(...P(r.B.x, r.B.z)); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#fff'; g.font = 'bold 11px sans-serif'; g.textAlign = 'center';
    for (const [pt, nm, sg] of [[r.A, r.le, 1], [r.B, r.he, -1]]) {
      const q = P(pt.x + r.dir.x * sg * 60, pt.z + r.dir.z * sg * 60);
      if (q[0] > -20 && q[0] < W + 20 && q[1] > -20 && q[1] < H + 20) g.fillText(nm, q[0], q[1] + 4);
    }
  }
  // 경로 (남은 부분)
  g.strokeStyle = '#3cf070'; g.lineWidth = 3;
  g.beginPath();
  let first = true;
  const p0 = taxi.pointAt(taxi.s);
  g.moveTo(...P(p0.x, p0.z));
  for (let i = 0; i < taxi.path.length; i++) {
    if (taxi.cum[i] <= taxi.s) continue;
    g.lineTo(...P(taxi.path[i].x, taxi.path[i].z)); first = false;
  }
  if (!first) g.stroke();
  // 정지선
  for (const hd of taxi.holds) {
    if (hd.cleared) continue;
    const q = P(hd.node.x, hd.node.z);
    g.fillStyle = '#ff3020'; g.beginPath(); g.arc(q[0], q[1], 4, 0, Math.PI * 2); g.fill();
  }
  // 목표 게이트
  if (taxi.stand) {
    const q = P(taxi.stand.x, taxi.stand.z);
    g.fillStyle = '#ffd040'; g.font = 'bold 11px sans-serif'; g.textAlign = 'center';
    g.fillText(taxi.mode === 'in' ? `▣ ${taxi.stand.name}` : taxi.stand.name, q[0], q[1] - 6);
  }
  // 기체
  g.fillStyle = '#ffffff'; g.strokeStyle = '#000'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(cx, cy - 9); g.lineTo(cx + 6, cy + 7); g.lineTo(cx, cy + 3); g.lineTo(cx - 6, cy + 7); g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#9fb0a4'; g.font = '10px sans-serif'; g.textAlign = 'left';
  g.fillText('100m', 8, H - 8);
  g.fillRect(8, H - 20, 100 * sc, 3);
}
