// 작은 모양들을 색까지 합쳐 한 덩어리로 (그리기 호출 줄이기)
import * as THREE from '../../vendor/three.module.min.js';

export class Mesher {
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
  /** 사각형(또는 볼록 다각형) 면: 점 [x,y,z] 목록, 꼭짓점별 밝기 */
  poly(pts, color, shade = null) {
    const c = new THREE.Color(color), n = new THREE.Vector3();
    pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; n.x += (p[1] - q[1]) * (p[2] + q[2]); n.y += (p[2] - q[2]) * (p[0] + q[0]); n.z += (p[0] - q[0]) * (p[1] + q[1]); });   // 평균 법선(Newell)
    n.normalize();
    for (let i = 1; i < pts.length - 1; i++) for (const k of [0, i, i + 1]) { const s = shade ? shade[k] : 1; this.pos.push(...pts[k]); this.nor.push(n.x, n.y, n.z); this.col.push(c.r * s, c.g * s, c.b * s); }
    return this;
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}
