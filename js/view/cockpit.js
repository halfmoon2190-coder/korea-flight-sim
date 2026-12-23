// 3D 조종석 (측면 조종간 여객기 배치를 단순화한 독자 모델)
// 좌표: 기체 좌표계 (x 오른쪽, y 위, z 뒤 / 기수 = -z). 조종사 눈: AC.cockpitEye
// 속도: ① 별도 장면으로 그려 바깥 풍경은 창문 부분만 계산(windowRect) ② 고정 부품은 두 덩어리로 합침 ③ 화면은 한 프레임에 하나씩 갱신
import * as THREE from '../../vendor/three.module.min.js';
import { AC } from '../sim/a320.js';
import { DEG, KT, wrap360 } from '../sim/atmo.js';
import { Mesher } from './mesher.js';
import { cockpitAtlas, REG, uvOf } from './cockpittex.js';

const C = { liner: 0xb9bdb6, frame: 0x23272b, wall: 0x7c8890, panel: 0x55626e, dark: 0x343c44, black: 0x14171a, glare: 0x1c1f23, metal: 0x9aa2a8, seat: 0x3f5266, seat2: 0x34444f, floor: 0x2b3036, yellow: 0xd8a51c };
/** 창문 6장 (안쪽에서 본 모서리: 아래 앞 → 아래 뒤 → 위 뒤 → 위 앞), 왼쪽만 적고 오른쪽은 대칭 */
const WIN = [
  [[-0.05, 1.34, -16.02], [-0.96, 1.34, -15.74], [-0.79, 2.02, -15.19], [-0.05, 2.08, -15.34]],
  [[-1.04, 1.34, -15.66], [-1.23, 1.31, -14.76], [-1.04, 1.98, -14.66], [-0.86, 2.02, -15.12]],
  [[-1.25, 1.33, -14.66], [-1.27, 1.45, -14.12], [-1.12, 1.92, -14.08], [-1.06, 1.97, -14.56]],
];
const mir = (p) => [-p[0], p[1], p[2]];
const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
/** 볼록 다각형을 안쪽(-)·바깥쪽(+)으로 d(m) 만큼 이동 */
function offset(poly, d) { const c = poly.reduce((a, p) => a.map((v, i) => v + p[i] / poly.length), [0, 0, 0]); return poly.map(p => { const L = Math.hypot(...p.map((v, i) => v - c[i])); return lerp3(c, p, 1 + d * 1.35 / L); }); }

/** 시선 (Q 키로 차례로) */
export const LOOKS = [
  { name: '바깥 보기', yaw: 0, pitch: -9, fov: 60 },
  { name: '내 계기 확대', yaw: 1.5, pitch: -30, fov: 33 },
  { name: '가운데 계기', yaw: -34, pitch: -35, fov: 52 },
  { name: '레버 · 주기 브레이크', yaw: -64, pitch: -58, fov: 46 },
  { name: '조종석 전체', yaw: -22, pitch: -15, fov: 82 },
];

export class Cockpit {
  constructor(quality) {
    this.q = quality;
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(60, 1, 0.05, 8);
    this.root = new THREE.Group(); this.root.visible = false; this.scene.add(this.root);
    this.disp = {}; this.parts = {}; this.ready = false; this.hots = []; this.solid = [];
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x50565c, 1); this.sun = new THREE.DirectionalLight(0xffffff, 0); this.win = new THREE.DirectionalLight(0xdfeaff, 0.5);
    this.win.position.set(-0.2, 1, -0.55); this.scene.add(this.hemi, this.sun, this.win);
    this._v = new THREE.Vector3(); this._q = new THREE.Quaternion();
    this.panes = WIN.flatMap(w => { const i = offset(w, -0.03); return [i, i.map(mir)]; });
  }
  /** 처음 켤 때 한 번만 만듦 (2D만 쓰면 비용 없음) */
  build() {
    if (this.ready) return; this.ready = true;
    this.P = new Mesher(); this.T = { pos: [], nor: [], uv: [] };
    this.buildShell(); this.buildPanel(); this.buildPedestal(); this.buildSides(); this.buildOverhead();
    this.plain = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const body = new THREE.Mesh(this.P.geo(), this.plain); this.root.add(body);
    const { map, glow } = cockpitAtlas(), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.T.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.T.nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(this.T.uv, 2));
    this.tex = new THREE.MeshLambertMaterial({ map, emissive: 0xffffff, emissiveMap: glow, emissiveIntensity: 0 });
    const face = new THREE.Mesh(g, this.tex); this.root.add(face); this.solid = [body, face];
    this.mark = new THREE.Mesh(ringGeo(), new THREE.MeshBasicMaterial({ color: 0x6fe0ff, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide })); this.mark.visible = false; this.mark.renderOrder = 9; this.root.add(this.mark);
    for (const o of this.moving) { o.traverse(m => { if (m.isMesh && !m.material) m.material = this.plain; }); this.root.add(o); }
    this.P = this.T = null;
  }

  /* ── 만들기 도구 ── */
  /** 그림 판: 모서리 왼쪽위 · 오른쪽위 · 오른쪽아래 · 왼쪽아래, 영역 r의 mm 사각형 */
  tq(c, r, x = 0, y = 0, w = r.w, h = r.h) {
    const v = c.map(p => new THREE.Vector3(...p)), n = v[3].clone().sub(v[0]).cross(v[1].clone().sub(v[0])).normalize();
    const uv = [uvOf(r, x, y), uvOf(r, x + w, y), uvOf(r, x + w, y + h), uvOf(r, x, y + h)];
    for (const i of [0, 3, 1, 1, 3, 2]) { this.T.pos.push(...c[i]); this.T.nor.push(n.x, n.y, n.z); this.T.uv.push(...uv[i]); }
  }
  /** 마우스로 누르는 곳: 면(행렬 · 폭 · 높이) 또는 움직이는 손잡이(그룹 · 위치 · 반지름) */
  hot(id, m, w, h) { this.hots.push({ id, m, w, h }); }
  grip(id, grip, off, r) { this.hots.push({ id, grip, off, r }); }
  /** 화면: 캔버스 + 재질 */
  screen(key, w, h, hz, draw, sig = null) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    this.disp[key] = { c, g: c.getContext('2d'), t, w, h, hz, due: 0, draw, sig, last: null, mat: new THREE.MeshBasicMaterial({ map: t }) };
    return this.disp[key].mat;
  }
  add(geo, mat, parent = this.root) { const m = new THREE.Mesh(geo, mat); parent.add(m); return m; }
  quads(list) {           // 같은 재질 사각형 여러 장을 하나로: [행렬, 폭, 높이]
    const pos = [], nor = [], uv = [], idx = [];
    list.forEach(([m, w, h], i) => { const g = new THREE.PlaneGeometry(w, h).applyMatrix4(m); pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); uv.push(...g.attributes.uv.array); idx.push(...[...g.index.array].map(k => k + i * 4)); });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
  }
  mover(x, y, z, build, parentM = null) {
    const g = new THREE.Group(); g.position.set(x, y, z); if (parentM) g.position.applyMatrix4(parentM);
    const m = new Mesher(); build(m); const mesh = new THREE.Mesh(m.geo()); mesh.material = null; g.add(mesh); (this.moving ||= []).push(g); return g;
  }

  /* ── 창틀 · 벽 · 천장 · 바닥 · 좌석 ── */
  buildShell() {
    const P = this.P;
    for (const s of [1, -1]) {
      const M = (a) => s > 0 ? a : a.map(mir);
      for (const w of WIN) {
        const o = offset(w, 0.05), i = offset(w, -0.03), inn = i.map(p => { const q = p.slice(); q[2] += 0.03; q[0] *= 0.985; return q; });
        for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; P.poly(M([o[k], o[n], w[n], w[k]]), C.liner, [0.8, 0.8, 0.62, 0.62]); P.poly(M([w[k], w[n], inn[n], inn[k]]), C.frame); P.poly(M([inn[k], inn[n], i[n], i[k]]), C.black); }
      }
      const [F, S, R] = WIN;
      // 기둥 사이 메움
      P.poly(M([F[1], S[0], S[3], F[2]]), C.liner, [0.7, 0.7, 0.85, 0.85]).poly(M([S[1], R[0], R[3], S[2]]), C.liner, [0.75, 0.75, 0.85, 0.85]);
      P.poly(M([[0, 1.3, -16.06], [-0.075, 1.3, -16.0], [-0.075, 2.1, -15.31], [0, 2.1, -15.33]]), C.liner, [0.6, 0.7, 0.8, 0.7]);   // 가운데 기둥
      P.poly(M([F[0], F[1], [-1.0, 0.35, -15.74], [-0.05, 0.35, -16.02]]), C.black).poly(M([F[1], S[0], [-1.0, 0.35, -15.66], [-1.0, 0.35, -15.74]]), C.dark).poly([[-0.05, 1.34, -16.03], [0.05, 1.34, -16.03], [0.05, 0.35, -16.03], [-0.05, 0.35, -16.03]], C.black);   // 창 아래 앞벽
      // 천장 · 옆 위쪽
      const c1 = [-0.72, 2.3, -14.7], c2 = [-0.72, 2.3, -13.0];
      P.poly(M([[0, 2.09, -15.36], F[3], F[2], c1, [0, 2.32, -14.7]]), C.liner, [0.72, 0.72, 0.78, 0.95, 0.95]);
      P.poly(M([F[2], S[3], S[2], c1]), C.liner, [0.8, 0.8, 0.85, 0.95]).poly(M([S[2], R[3], c1]), C.liner, [0.85, 0.85, 0.95]);
      P.poly(M([c1, R[3], R[2], [-1.12, 1.92, -13.0], c2]), C.liner, [0.95, 0.85, 0.85, 0.8, 0.9]).poly(M([[0, 2.32, -14.7], c1, c2, [0, 2.32, -13]]), C.liner, [0.95, 0.95, 0.85, 0.85]);
      // 창 뒤 · 창 아래 벽
      P.poly(M([R[1], [-1.27, 1.45, -13.0], [-1.12, 1.92, -13.0], R[2]]), C.liner, [0.8, 0.7, 0.75, 0.85]);
      P.poly(M([S[0], [-1.0, 0.35, -15.66], [-1.16, 0.35, -14.7], R[0], S[1]]), C.wall, [0.95, 0.35, 0.35, 0.95, 0.95]);
      P.poly(M([R[0], [-1.16, 0.35, -14.7], [-1.18, 0.35, -13.0], [-1.27, 1.45, -13.0], R[1]]), C.wall, [0.95, 0.35, 0.3, 0.8, 0.9]);
      // 창문 손잡이 · 잡이 · 햇빛가리개 봉 · 공기 구멍
      P.box(s * -1.13, 1.27, -15.12, 0.03, 0.03, 0.22, C.dark).box(s * -1.09, 1.23, -14.84, 0.03, 0.06, 0.03, C.yellow);
      P.box(s * -0.83, 1.97, -15.13, 0.02, 0.02, 0.5, C.metal).box(s * -1.0, 1.36, -15.6, 0.09, 0.03, 0.06, C.dark);
      this.seat(s * -0.55, -14.1);
      // 러더 페달
      for (const k of [-0.1, 0.1]) P.box(s * -0.55 + k, 0.5, -15.62, 0.1, 0.17, 0.03, C.metal, -0.5);
    }
    P.poly([[-1.2, 0.35, -15.8], [1.2, 0.35, -15.8], [1.2, 0.35, -13], [-1.2, 0.35, -13]], C.floor);
    this.tq([[-1.27, 2.32, -13.0], [1.27, 2.32, -13.0], [1.27, 0.35, -13.0], [-1.27, 0.35, -13.0]].map(mir), REG.rear);
    // 예비 나침반 (가운데 기둥 위)
    P.box(0, 1.93, -15.3, 0.07, 0.07, 0.06, C.black).box(0, 1.945, -15.268, 0.05, 0.03, 0.005, 0xcfd6d2);
  }
  seat(x, z) {
    const g = new THREE.Matrix4().makeTranslation(x, 0.35, z), P = this.P;
    const pad = (w, h, d, px, py, pz, col, rx = 0) => { const s = new THREE.Shape(), r = Math.min(w, h) * 0.22; s.moveTo(-w / 2 + r, -h / 2); s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r); s.lineTo(w / 2, h / 2 - r); s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2); s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r); s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
      const e = new THREE.ExtrudeGeometry(s, { depth: d - 0.03, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 2, curveSegments: 4 }); e.translate(0, 0, -d / 2); P.add(e, g.clone().multiply(new THREE.Matrix4().makeRotationX(rx).setPosition(px, py, pz)), col); };
    pad(0.48, 0.48, 0.12, 0, 0.42, -0.02, C.seat, Math.PI / 2 - 0.08); pad(0.46, 0.62, 0.1, 0, 0.8, 0.25, C.seat, 0.14); pad(0.3, 0.5, 0.03, 0, 0.8, 0.19, C.seat2, 0.14); pad(0.27, 0.18, 0.08, 0, 1.24, 0.31, C.seat, 0.14);
    for (const s of [-1, 1]) pad(0.06, 0.05, 0.34, s * 0.28, 0.66, 0.05, C.dark);
    P.box(x, 0.35, z, 0.36, 0.34, 0.36, C.dark);
  }

  /* ── 주 계기판 · 글레어실드 · 화면 ── */
  buildPanel() {
    const P = this.P, pm = new THREE.Matrix4().makeRotationX(-0.2).setPosition(0, 0.9, -15.44), at = (x, y, z = 0) => new THREE.Vector3(x, y, z).applyMatrix4(pm).toArray();
    const M = (x, y, z) => pm.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z));
    this.tq([at(-1.15, 0.3), at(1.15, 0.3), at(1.15, -0.3), at(-1.15, -0.3)], REG.main);
    P.poly([at(-1.15, -0.3), at(1.15, -0.3), [1.15, 0.5, -15.75], [-1.15, 0.5, -15.75]], C.black);
    // 화면 테두리
    const bezel = (x, y, s, t) => {
      const o = s / 2 + t, i = s / 2 + 0.007, sh = new THREE.Shape(), r = Math.min(0.014, o - i); sh.moveTo(-o + r, -o); sh.lineTo(o - r, -o); sh.lineTo(o, -o + r); sh.lineTo(o, o - r); sh.lineTo(o - r, o); sh.lineTo(-o + r, o); sh.lineTo(-o, o - r); sh.lineTo(-o, -o + r); sh.closePath();
      const h = new THREE.Path(); h.moveTo(-i, -i); h.lineTo(-i, i); h.lineTo(i, i); h.lineTo(i, -i); h.closePath(); sh.holes.push(h);
      P.add(new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 }), M(x, y, 0.002), 0x2a2f35);
    };
    const S = 0.262, res = this.q === 'low' ? 384 : 512, spots = { pfd: [[-0.73, 0.112], [0.73, 0.112]], nd: [[-0.43, 0.112], [0.43, 0.112]], ewd: [[0, 0.112]], sd: [[0, -0.172]] };
    const mats = {
      pfd: this.screen('pfd', res, res, 20, (d, x) => { d.g.setTransform(1, 0, 0, 1, 0, 0); x.inst.drawPFD(d.g, 0, 0, d.w, x.ac, x.guide, x.speeds); }),
      nd: this.screen('nd', res, res, 8, (d, x) => { d.g.setTransform(1, 0, 0, 1, 0, 0); x.inst.drawNDPanel(d.g, 0, 0, d.w, x.ac, x.nd); }),
      ewd: this.screen('ewd', res, res, 7, (d, x) => { d.g.setTransform(1, 0, 0, 1, 0, 0); x.inst.drawSystems(d.g, 0, 0, d.w, d.h, x.ac, x.speeds); }),
      sd: this.screen('sd', res, res, 2, (d, x) => drawSD(d.g, d.w, x.ac, x.warnings)),
    };
    for (const k in spots) { const s = k === 'sd' ? 0.222 : S; for (const [x, y] of spots[k]) { bezel(x, y, s, 0.018); this.hot('scr:' + (k === 'ewd' ? 'sys' : k), M(x, y, 0.009), s, s); } this.add(this.quads(spots[k].map(([x, y]) => [M(x, y, 0.009), s, s])), mats[k]); }
    bezel(-0.215, 0.15, 0.1, 0.013);
    this.add(this.quads([[M(-0.215, 0.15, 0.009), 0.1, 0.1]]), this.screen('isis', 192, 192, 6, (d, x) => drawISIS(d.g, d.w, x.ac)));
    // 기어 레버 · 표시등
    const gl = this.parts.gearLever = this.mover(0.215, 0.09, 0.01, (m) => { m.box(0, -0.006, 0.03, 0.012, 0.012, 0.06, C.metal); const w = new THREE.CylinderGeometry(0.02, 0.02, 0.016, 16); m.add(w, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 0, 0.065), 0xe8eaea); m.add(w, new THREE.Matrix4().makeRotationZ(Math.PI / 2).scale(new THREE.Vector3(0.45, 1.1, 0.45)).setPosition(0, 0, 0.065), 0x555c62); }, pm);
    gl.rotation.x = -0.2; this.gearAt = (t) => { gl.position.set(0.215, 0.09 - 0.1 * t, 0.012).applyMatrix4(pm); };
    const lamp = (list, col) => { const m = new THREE.MeshBasicMaterial({ color: col }); this.add(this.quads(list), m); return m; };
    this.parts.gearLamp = lamp([-1, 0, 1].map(i => [M(0.215 + i * 0.03, 0.238, 0.004), 0.022, 0.012]), 0x113311);
    this.grip('gear', gl, [0, 0, 0.065], 0.028); this.hot('gear', M(0.215, 0.055, 0.003), 0.1, 0.18); this.hot('grav', M(0.215, -0.1, 0.003), 0.045, 0.045);
    this.parts.abLamp = [1, 2, 3].map(n => { const x = 0.215 + (n - 2) * 0.036; this.hot('ab:' + n, M(x, 0.194, 0.003), 0.032, 0.034); return lamp([[M(x, 0.1876, 0.003), 0.014, 0.005]], 0x1a2420); });
    // 글레어실드: 창턱 모양을 따라가는 윗판 + 앞면
    const y = 1.3, zf = -15.42, F = WIN[0], S0 = WIN[1][0], far = [[-1.04, y + 0.02, S0[2]], [-0.96, y + 0.02, F[1][2]], [-0.05, y + 0.02, F[0][2]], [0.05, y + 0.02, F[0][2]], [0.96, y + 0.02, F[1][2]], [1.04, y + 0.02, S0[2]]];
    P.poly([[-1.08, y, zf], ...far, [1.08, y, zf]], C.glare, [1.25, 1.25, 0.8, 0.7, 0.7, 0.7, 0.7, 0.8].slice(0, 8));
    for (const s of [-1, 1]) P.poly([[s * -1.04, 1.32, S0[2]], [s * -1.08, y, zf], [s * -1.2, 1.3, -15.2]], C.glare);
    const fy0 = 1.196, fz = zf + 0.01;
    this.tq([[-1.08, y - 0.004, zf], [1.08, y - 0.004, zf], [1.08, fy0, fz], [-1.08, fy0, fz]], REG.glare, 70, 0, 2160, 100);
    P.poly([[-1.08, fy0, fz], [1.08, fy0, fz], [1.08, 1.2, -15.52], [-1.08, 1.2, -15.52]], C.black);
    const R = new THREE.CylinderGeometry(0.012, 0.012, 2.16, 8); P.add(R, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, y - 0.004, zf + 0.002), C.glare);
    const fm = (x, yy, dz = 0.006) => new THREE.Matrix4().makeTranslation(x, yy, zf + dz + 0.006);
    P.box(0, fy0 + 0.004, zf + 0.004, 0.7, 0.092, 0.012, 0x4d5964);
    this.add(this.quads([[fm(0, 1.246, 0.007), 0.68, 0.085]]), this.screen('fcu', 1024, 128, 6, (d, x) => drawFCU(d.g, d.w, d.h, x.ap, x.dim), (x) => x.ap && JSON.stringify([x.dim, x.ap.fcu, x.ap.lat, x.ap.vert, x.ap.ap, x.ap.athr, x.ap.armed])));
    for (const i of [0, 1, 2, 3]) P.add(new THREE.CylinderGeometry(0.011, 0.013, 0.02, 14), new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(-0.34 + 0.68 * (0.09 + i * 0.16) + 0.045 * 0, 1.212, zf + 0.022), 0x22272b);
    ['spd', 'hdg', 'alt', 'vs'].forEach((k, i) => this.hot('fcu:' + k, fm(-0.34 + 0.68 * (0.09 + i * 0.16), 1.242, 0.009), 0.103, 0.088));
    ['ap', 'athr', 'loc', 'appr'].forEach((k, i) => this.hot('btn:' + k, fm(-0.34 + 0.68 * (0.71 + i * 0.075), 1.244, 0.009), 0.046, 0.056));
    for (const s of [-1, 1]) { this.hot('btn:fd', fm(s * 0.53 + 0.06, 1.222, 0.004), 0.026, 0.03); this.hot('range', fm(s * 0.53 - 0.03, 1.226, 0.004), 0.046, 0.046); }
    this.parts.fdLamp = lamp([-1, 1].map(s => [fm(s * 0.53 + 0.06, 1.2183, 0.005), 0.0125, 0.005]), 0x1a2420);
    this.parts.mw = lamp([-1, 1].map(s => [fm(s * 0.77, 1.26), 0.055, 0.021]), 0x330000); this.parts.mc = lamp([-1, 1].map(s => [fm(s * 0.77, 1.223), 0.055, 0.021]), 0x332200);
  }

  /* ── 페데스탈 ── */
  buildPedestal() {
    const P = this.P, W = 0.23, m = new THREE.Matrix4().makeRotationX(0.08).setPosition(0, 0.62, -14.85), at = (x, z, y = 0) => new THREE.Vector3(x, y, z).applyMatrix4(m).toArray(), Z = (mm) => -0.53 + mm / 1000;
    this.tq([at(-W, -0.53), at(W, -0.53), at(W, 0.53), at(-W, 0.53)], REG.ped);
    for (const s of [-1, 1]) P.poly([at(s * W, -0.53), at(s * W, 0.53), [s * 0.2, 0.35, -14.35], [s * 0.2, 0.35, -15.4]], C.panel, [0.85, 0.85, 0.35, 0.35]);
    P.poly([at(-W, 0.53), at(W, 0.53), [0.2, 0.35, -14.35], [-0.2, 0.35, -14.35]], C.panel, [0.8, 0.8, 0.35, 0.35]);
    // MCDU 화면
    const flat = (x, z, y = 0.004) => m.clone().multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(x, y, z));
    this.add(this.quads([-1, 1].map(s => [flat(s * 0.114, Z(81)), 0.16, 0.108])), this.screen('mcdu', 320, 216, 1, (d, x) => drawMCDU(d.g, d.w, d.h, x), (x) => JSON.stringify(x.mcdu)));
    // 레버
    const lever = (x, mm, h, head) => { const g = this.mover(x, -0.03, Z(mm), (b) => { b.box(0, 0, 0, 0.016, h, 0.02, C.metal); head(b, h); }, m); return g; };
    const thr = (s) => lever(s * 0.049, 490, 0.17, (b, h) => { b.box(0, h - 0.005, 0, 0.055, 0.042, 0.06, 0x2a2f34).box(s * 0.029, h + 0.004, 0.0, 0.004, 0.022, 0.026, 0xb03028).box(0, h + 0.037, 0, 0.045, 0.004, 0.045, 0x3c434a); });
    this.parts.thr = [thr(-1), thr(1)];
    this.parts.flap = lever(0.166, 686, 0.1, (b, h) => b.box(0, h, 0, 0.05, 0.022, 0.03, 0xd9dddd)); this.parts.spd = lever(-0.164, 690, 0.1, (b, h) => b.box(0, h, 0, 0.045, 0.026, 0.045, 0x2a2f34));
    this.parts.flapZ = [Z(622), 0.032]; this.parts.spdZ = [Z(630), 0.11]; this.pedM = m;
    for (const g of this.parts.thr) this.grip('thr', g, [0, 0.185, 0], 0.036);
    this.grip('flap', this.parts.flap, [0, 0.11, 0], 0.03); this.grip('sb', this.parts.spd, [0, 0.113, 0], 0.03);
    const X = (mm) => (mm - 230) / 1000;
    for (const [a, mm] of [['thrToga', 372], ['thrMct', 421], ['thrCl', 482], ['thrIdle', 574], ['reverse', 612]]) this.hot('thr:' + a, flat(0, Z(mm)), 0.056, 0.034);
    [0, 0.5, 1].forEach((v, i) => this.hot('sb:' + v, flat(X(32), Z(630 + i * 55)), 0.05, 0.04)); [0, 1, 2, 3, 4].forEach(i => this.hot('flap:' + i, flat(X(430), Z(622 + i * 32)), 0.05, 0.03));
    this.hot('park', flat(0, Z(1000), 0.02), 0.1, 0.09);
    // 트림 휠 (추력 레버 양옆)
    const wh = this.parts.trim = this.mover(0, 0.0, Z(485), (b) => { for (const s of [-1, 1]) { b.add(new THREE.CylinderGeometry(0.115, 0.115, 0.022, 28), new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(s * 0.107, 0, 0), 0x1d2125); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; b.box(s * 0.107, Math.cos(a) * 0.108 - 0.008, Math.sin(a) * 0.108, 0.024, 0.016, 0.012, i ? 0xd6dadb : C.yellow); } } }, m); wh.position.y -= 0.075;
    this.parts.park = this.mover(0, 0.012, Z(1000), (b) => b.box(0, 0, 0, 0.022, 0.02, 0.075, 0xe3e6e6).add(new THREE.CylinderGeometry(0.022, 0.024, 0.014, 16), new THREE.Matrix4(), C.black), m);
    for (const s of [-1, 1]) P.add(new THREE.CylinderGeometry(0.009, 0.011, 0.03, 10), m.clone().multiply(new THREE.Matrix4().makeTranslation(s * 0.084, 0.012, Z(726))), 0xd6dadb);
  }

  /* ── 옆 콘솔 · 사이드스틱 · 틸러 ── */
  buildSides() {
    const P = this.P;
    for (const s of [-1, 1]) {
      const a = s * 0.88, b = s * 1.18, y = 0.74, z0 = -15.35, z1 = -14.2, c = [[Math.min(a, b), y, z0], [Math.max(a, b), y, z0], [Math.max(a, b), y, z1], [Math.min(a, b), y, z1]];
      this.tq(c, REG.side); P.poly([[a, y, z0], [a, y, z1], [a, 0.35, z1], [a, 0.35, z0]], C.panel, [0.8, 0.8, 0.35, 0.35]).poly([[a, y, z0], [b, y, z0], [b, 0.35, z0], [a, 0.35, z0]], C.panel, [0.7, 0.7, 0.35, 0.35]);
      const x = s * 1.0, z = -14.86; P.add(new THREE.CylinderGeometry(0.055, 0.065, 0.02, 20), new THREE.Matrix4().makeTranslation(x, y + 0.01, z), C.black).add(new THREE.CylinderGeometry(0.028, 0.045, 0.03, 16), new THREE.Matrix4().makeTranslation(x, y + 0.03, z), 0x2a2e33);
      const st = this.mover(x, y + 0.03, z, (m) => { m.add(new THREE.CylinderGeometry(0.013, 0.016, 0.07, 10), new THREE.Matrix4().makeTranslation(0, 0.035, 0), C.black).add(new THREE.CapsuleGeometry(0.021, 0.085, 4, 12), new THREE.Matrix4().makeRotationX(0.18).setPosition(0, 0.12, -0.004), 0x23272b).add(new THREE.SphereGeometry(0.027, 12, 8), new THREE.Matrix4().makeScale(1, 0.75, 1.15).setPosition(0, 0.178, -0.012), 0x2b3035).box(0.012, 0.194, -0.02, 0.012, 0.006, 0.012, 0xc42a22).box(0, 0.13, -0.034, 0.014, 0.03, 0.012, 0x3a4147); });
      this.grip('stick', st, [0, 0.14, 0], 0.045);
      if (s < 0) { this.parts.stick = st; this.parts.tiller = this.mover(-0.95, y + 0.012, -15.12, (m) => m.add(new THREE.CylinderGeometry(0.04, 0.043, 0.022, 20), new THREE.Matrix4(), C.black).box(0, 0.011, 0, 0.02, 0.022, 0.075, 0x39424a).box(0, 0.033, -0.03, 0.006, 0.002, 0.014, 0xe8ecee)); }
    }
  }
  buildOverhead() {
    const a = [0.36, 2.03, -15.2], b = [0.36, 2.25, -14.33];
    this.tq([[-b[0], b[1], b[2]], [b[0], b[1], b[2]], [a[0], a[1], a[2]], [-a[0], a[1], a[2]]], REG.over);
    for (const s of [-1, 1]) this.P.poly([[s * 0.36, 2.03, -15.2], [s * 0.36, 2.25, -14.33], [s * 0.38, 2.4, -14.33], [s * 0.38, 2.2, -15.2]], C.dark);
    this.P.poly([[-0.36, 2.03, -15.2], [0.36, 2.03, -15.2], [0.36, 2.2, -15.22], [-0.36, 2.2, -15.22]], C.dark);
  }

  /* ── 매 프레임 ── */
  /** 바깥 풍경이 보이는 화면 범위 (CSS px, 왼쪽 아래 기준). 창이 안 보이면 null */
  windowRect(cam, W, H) {
    const c = this.cam; c.fov = cam.fov; c.aspect = cam.aspect; c.updateProjectionMatrix();
    c.updateMatrixWorld(); const vm = c.matrixWorldInverse, ty = Math.tan(c.fov * DEG / 2), tx = ty * c.aspect, near = 0.02;
    let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
    // 창문 다각형을 시야(앞 · 좌 · 우 · 아래 · 위 평면)로 잘라 화면에 실제로 보이는 부분만
    const planes = [(v) => -v.z - near, (v) => v.x - v.z * tx, (v) => -v.x - v.z * tx, (v) => v.y - v.z * ty, (v) => -v.y - v.z * ty];
    for (const pane of this.panes) {
      let v = pane.map(p => new THREE.Vector3(...p).applyMatrix4(vm));
      for (const f of planes) {
        const out = [];
        for (let i = 0; i < v.length; i++) { const a = v[i], b = v[(i + 1) % v.length], fa = f(a), fb = f(b); if (fa >= 0) out.push(a); if ((fa >= 0) !== (fb >= 0)) out.push(a.clone().lerp(b, fa / (fa - fb))); }
        v = out;
      }
      for (const q of v) { const X = q.x / -q.z / tx, Y = q.y / -q.z / ty; x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
    }
    if (x0 >= x1 || y0 >= y1) return null;
    const px = Math.max(0, Math.floor((x0 + 1) / 2 * W) - 2), py = Math.max(0, Math.floor((y0 + 1) / 2 * H) - 2);
    return { x: px, y: py, w: Math.min(W, Math.ceil((x1 + 1) / 2 * W) + 2) - px, h: Math.min(H, Math.ceil((y1 + 1) / 2 * H) + 2) - py };
  }
  /** 시선: 기체 좌표에서 (rig.look 도) */
  aim(look) { this.cam.position.set(...AC.cockpitEye); this.cam.rotation.set(look.pitch * DEG, look.yaw * DEG, 0, 'YXZ'); }

  update(ac, ap, inst, ctx, warnings, dt, env) {
    const p = this.parts, c = ac.ctl, now = performance.now();
    p.stick.rotation.x = c.pitch * 16 * DEG; p.stick.rotation.z = -c.roll * 16 * DEG;
    p.tiller.rotation.y = -(ac.steer || 0) * 1.2;
    const lv = c.rev ? -0.15 - c.revAmt * 0.3 : c.lever;       // IDLE → TOGA, 역추력은 더 뒤로
    for (const h of p.thr) h.rotation.x = 0.08 + 0.42 - lv * 1.0;
    for (const [g, x, z0, st, v] of [[p.flap, 0.166, p.flapZ[0], p.flapZ[1], c.flapLever], [p.spd, -0.164, p.spdZ[0], p.spdZ[1], c.sbLever || 0]]) { g.position.set(x, -0.03, z0 + st * v).applyMatrix4(this.pedM); g.rotation.x = 0.08; }
    p.spd.position.y += c.sbArmed ? 0.02 : 0;                  // ARM: 살짝 당겨 올림
    p.trim.rotation.x = ac.ths * 9; p.park.rotation.y = c.parking ? 0 : 0.9;
    this.gearAt(this.gearT = (this.gearT ?? 1) + ((c.gearDown ? 1 : 0) - (this.gearT ?? 1)) * Math.min(1, dt * 8 + 0.02));
    p.gearLamp.color.setHex(ac.gearPos > 0.98 ? 0x30ff50 : ac.gearPos > 0.02 ? 0xff3020 : 0x113311);
    p.abLamp.forEach((m, i) => m.color.setHex(c.autobrake === i + 1 ? (ac.abActive ? 0x30ff50 : 0x3fd4ff) : 0x1a2420)); p.fdLamp.color.setHex(ap.fd ? 0x3ce36b : 0x1a2420);
    const red = warnings.some(w => w.level === 'red'), amber = warnings.some(w => w.level === 'amber'), blink = Math.floor(now / 400) % 2 === 0;
    p.mw.color.setHex(red && blink ? 0xff2020 : 0x3a0d0d); p.mc.color.setHex(amber ? 0xffb000 : 0x3a2a08);
    // 조명: 하늘빛 + 앞 · 옆 창으로 드는 햇빛 + 밤 실내등
    const day = env.hemi.intensity, sd = this._v.copy(env.sunDir).applyQuaternion(this._q.copy(ac.q).invert());
    const k = Math.max(0, Math.min(1, (0.55 - sd.z) / 0.8)) * (sd.y > -0.1 ? 1 : 0), night = env.time === 'night', dim = night ? 1 : env.time === 'day' ? 0 : 0.45;
    this.sun.position.copy(sd); this.sun.color.copy(env.sun.color); this.sun.intensity = env.sun.intensity * 0.55 * k;
    this.hemi.color.copy(env.hemi.color).lerp(WARM, dim * 0.8); this.hemi.groundColor.setHex(night ? 0x2a241c : 0x8a8e90); this.hemi.intensity = day * 2.3 + dim * 0.42;
    this.win.intensity = day * 0.7; this.tex.emissiveIntensity = dim * 0.85;
    // 화면: 가장 급한 것 하나만 갱신
    const x = this._x || (this._x = {}); Object.assign(x, ctx, { ac, ap, inst, warnings, dim });
    let best = null, bs = 0;
    for (const d of Object.values(this.disp)) { const s = (now - d.due) * d.hz; if (s >= 0 && (!best || s > bs)) { if (d === this.disp.nd && !x.nd) continue; if (d.sig) { const g = d.sig(x); if (g === d.last) { d.due = now + 1000 / d.hz; continue; } } best = d; bs = s; } }
    const first = !this.drawn; this.drawn = true;
    for (const d of first ? Object.values(this.disp) : best ? [best] : []) { if (d === this.disp.nd && !x.nd) continue; d.draw(d, x); if (d.sig) d.last = d.sig(x); d.t.needsUpdate = true; d.due = now + 1000 / d.hz; }
  }
}
/** 강조 테두리 (1×1 액자 모양) */
function ringGeo() { const s = new THREE.Shape(), h = new THREE.Path(), a = 0.5, b = 0.44; s.moveTo(-a, -a); s.lineTo(a, -a); s.lineTo(a, a); s.lineTo(-a, a); h.moveTo(-b, -b); h.lineTo(-b, b); h.lineTo(b, b); h.lineTo(b, -b); s.holes.push(h); return new THREE.ShapeGeometry(s); }
const WARM = new THREE.Color(0xffd9a8);

/* 하부 ECAM: 바퀴 · 브레이크 · 연료 · 경고 */
function drawSD(g, S, ac, warnings) {
  g.fillStyle = '#05070a'; g.fillRect(0, 0, S, S);
  g.font = `${S * 0.055}px monospace`; g.textBaseline = 'middle'; g.textAlign = 'center';
  g.fillStyle = '#fff'; g.fillText('WHEEL', S / 2, S * 0.07); g.fillRect(S * 0.4, S * 0.1, S * 0.2, 2);
  const gx = [S * 0.5, S * 0.22, S * 0.78], gy = [S * 0.2, S * 0.36, S * 0.36], names = ['NOSE', 'L', 'R'];
  for (let i = 0; i < 3; i++) {
    const ok = ac.gearPos > 0.98, tr = ac.gearPos > 0.02 && !ok;
    g.fillStyle = ok ? '#3ce36b' : tr ? '#ff3b30' : '#555';
    g.beginPath(); g.moveTo(gx[i] - S * 0.05, gy[i] - S * 0.03); g.lineTo(gx[i] + S * 0.05, gy[i] - S * 0.03); g.lineTo(gx[i], gy[i] + S * 0.04); g.closePath(); g.fill();
    g.fillStyle = '#9aa'; g.font = `${S * 0.04}px monospace`; g.fillText(names[i], gx[i], gy[i] + S * 0.08);
  }
  g.font = `${S * 0.05}px monospace`;
  const ab = ['', 'LO', 'MED', 'MAX'][ac.ctl.autobrake];
  g.fillStyle = ac.abActive ? '#3ce36b' : '#3fd4ff'; if (ab) g.fillText(`AUTO BRK ${ab}`, S / 2, S * 0.53);
  if (ac.ctl.parking) { g.fillStyle = '#ffb000'; g.fillText('PARK BRK ON', S / 2, S * 0.6); }
  g.strokeStyle = '#3a4552'; g.beginPath(); g.moveTo(S * 0.05, S * 0.66); g.lineTo(S * 0.95, S * 0.66); g.stroke();
  g.fillStyle = '#fff'; g.textAlign = 'left';
  g.fillText(`FOB ${Math.round(ac.fuel)} KG`, S * 0.06, S * 0.72); g.fillText(`GW  ${(ac.mass / 1000).toFixed(1)} T`, S * 0.06, S * 0.79);
  warnings.slice(0, 2).forEach((w, i) => { g.fillStyle = w.level === 'red' ? '#ff3b30' : '#ffb000'; g.fillText(w.id, S * 0.06, S * 0.87 + i * S * 0.06); });
}

/* 보조 계기: 자세 · 속도 · 고도 */
function drawISIS(g, S, ac) {
  g.save(); g.fillStyle = '#05070a'; g.fillRect(0, 0, S, S);
  g.beginPath(); g.rect(S * 0.22, S * 0.08, S * 0.54, S * 0.8); g.clip();
  g.translate(S * 0.49, S * 0.48); g.rotate(-ac.bank * DEG); const y = ac.pitch * S * 0.018;
  g.fillStyle = '#1f73c9'; g.fillRect(-S, -S * 2 + y, S * 2, S * 2); g.fillStyle = '#8a5a2b'; g.fillRect(-S, y, S * 2, S * 2); g.fillStyle = '#fff'; g.fillRect(-S, y - 1, S * 2, 2);
  for (const p of [-20, -10, 10, 20]) g.fillRect(-S * 0.1, y - p * S * 0.018, S * 0.2, 1.5);
  g.restore();
  g.fillStyle = '#ffd23f'; g.fillRect(S * 0.33, S * 0.47, S * 0.1, 4); g.fillRect(S * 0.55, S * 0.47, S * 0.1, 4); g.fillRect(S * 0.48, S * 0.47, 4, 4);
  g.font = `bold ${S * 0.095}px monospace`; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.textAlign = 'left';
  g.fillText(ac.ias < 30 ? '---' : Math.round(ac.ias), S * 0.02, S * 0.48); g.fillStyle = '#3ce36b'; g.textAlign = 'right'; g.fillText(Math.round(ac.altFt / 20) * 20, S * 0.99, S * 0.48);
  g.fillStyle = '#3fd4ff'; g.textAlign = 'center'; g.font = `${S * 0.08}px monospace`; g.fillText('1013', S / 2, S * 0.94);
}

/* FCU 표시창 */
function drawFCU(g, W, H, ap, dim) {
  g.fillStyle = dim === 1 ? '#14130f' : dim ? '#343c43' : '#4d5964'; g.fillRect(0, 0, W, H);
  if (!ap) return;
  const f = ap.fcu, latMan = ['NAV', 'LOC*', 'LOC', 'LAND', 'ROLL OUT'].includes(ap.lat);
  const items = [
    ['SPD', f.spdMan ? '---•' : String(f.spd)], ['HDG', latMan ? '---•' : String(f.hdg).padStart(3, '0')],
    ['ALT', String(f.alt).padStart(5, '0')], ['V/S', ap.vert === 'V/S' ? (f.vs >= 0 ? '+' : '-') + String(Math.abs(f.vs)).padStart(4, '0') : '-----'],
  ];
  g.textBaseline = 'middle'; g.textAlign = 'center';
  items.forEach(([l, v], i) => {
    const x = W * (0.09 + i * 0.16);
    g.fillStyle = '#050607'; g.beginPath(); g.roundRect(x - 74, H * 0.24, 148, H * 0.44, 6); g.fill();
    g.fillStyle = '#ffb000'; g.font = `bold ${H * 0.38}px monospace`; g.fillText(v, x, H * 0.47);
    g.fillStyle = '#eef'; g.font = `bold ${H * 0.16}px Arial`; g.fillText(l, x, H * 0.12);
  });
  const btn = [['AP1', ap.ap], ['A/THR', ap.athr], ['LOC', ap.armed.loc || (ap.lat || '').startsWith('LOC')], ['APPR', ap.armed.gs || ['G/S', 'LAND'].includes(ap.vert)]];
  btn.forEach(([l, on], i) => {
    const x = W * (0.71 + i * 0.075);
    g.fillStyle = '#1b1e22'; g.beginPath(); g.roundRect(x - 33, H * 0.22, 66, H * 0.6, 6); g.fill();
    for (let k = 0; k < 3; k++) { g.fillStyle = on ? '#3ce36b' : '#3a4048'; g.fillRect(x - 18, H * (0.3 + k * 0.08), 36, 5); }
    g.fillStyle = '#eef'; g.font = `bold ${H * 0.19}px Arial`; g.fillText(l, x, H * 0.68);
  });
}

/* MCDU: 비행계획 요약 */
function drawMCDU(g, W, H, x) {
  g.fillStyle = '#050607'; g.fillRect(0, 0, W, H); g.textBaseline = 'middle';
  const m = x.mcdu || {}, rows = m.rows || [];
  g.font = `bold ${H * 0.1}px monospace`; g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(m.title || 'KF-320', W / 2, H * 0.08);
  rows.slice(0, 6).forEach(([a, b, c], i) => { const y = H * (0.23 + i * 0.135); g.textAlign = 'left'; g.fillStyle = '#c9d6dd'; g.fillText(a, W * 0.03, y); g.textAlign = 'right'; g.fillStyle = c || '#3ce36b'; g.fillText(b, W * 0.97, y); });
}
