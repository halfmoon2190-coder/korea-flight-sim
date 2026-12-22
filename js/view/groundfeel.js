// 바닥에 닿아 있는 느낌: 기체 그림자 · 바퀴 밑 접지 그늘 · 조종석 흔들림(노면 요철, 이음매 덜컹임, 접지 충격)
import * as THREE from '../../vendor/three.module.min.js';
import { casterGeo } from '../world/traffic.js';

const rad = Math.PI / 180, WB = 12.6;                      // WB: 앞바퀴 ~ 주바퀴 m
export const SHAKE = { off: 0, normal: 1, strong: 1.8 };

/** 매끄러운 1차원 잡음 (-1~1) */
const hash = (i, k) => { const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };
const noise = (x, k) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hash(i, k) * (1 - u) + hash(i + 1, k) * u; };

/**
 * 노면 흔들림 (그래픽 없음 → tools/simtest.js에서 검사).
 * step(dt, { v 속력 m/s, wow, noseDown, onRunway, scale }) → { y m, pitch °, roll ° }, thump = 이번 프레임 덜컹임 세기(0~1)
 */
export class GroundShake {
  constructor() { this.reset(); }
  reset() { this.s = 0; this.a = 0; this.x = 0; this.vx = 0; this.p = 0; this.vp = 0; this.thump = 0; this.out = { y: 0, pitch: 0, roll: 0 }; }
  /** 접지 충격: 강하율 ft/min */
  touchdown(fpm) { const k = Math.min(1.6, Math.abs(fpm) / 250); this.vx -= 0.9 * k; this.vp -= 11 * k; this.thump = Math.max(this.thump, Math.min(1, 0.4 + k * 0.5)); }
  step(dt, { v, wow, noseDown = true, onRunway = false, scale = 1 }) {
    if (dt <= 0) return this.out;
    const roll = wow && v > 0.3, ds = roll ? v * dt : 0, s0 = this.s; this.s += ds;
    this.a += ((roll ? Math.min(1, v / 55) ** 0.6 : 0) - this.a) * Math.min(1, dt * 6);
    // 이음매: 활주로 15m, 유도로 · 계류장 7.5m마다 앞바퀴 → 주바퀴 순서로 덜컹
    const D = onRunway ? 15 : 7.5, hit = (o) => Math.floor((this.s + o) / D) !== Math.floor((s0 + o) / D);
    const k = Math.min(1, v / 5) / (1 + v / 22);
    if (roll && noseDown && hit(0)) { const q = k * (0.7 + 0.3 * hash(Math.floor(this.s / D), 5)); this.vx += 0.3 * q; this.vp += 6.5 * q; this.thump = Math.max(this.thump, 0.55 * q + 0.12); }
    if (roll && hit(-WB + 1000 * D)) { const q = k * (0.7 + 0.3 * hash(Math.floor(this.s / D), 6)); this.vx += 0.18 * q; this.vp -= 4 * q; this.thump = Math.max(this.thump, 0.4 * q + 0.08); }
    // 완충기: 감쇠 진동 (3Hz)
    const w = 2 * Math.PI * 3, z = 0.28; let t = Math.min(dt, 0.1);
    while (t > 0) { const h = Math.min(t, 1 / 120); t -= h; this.vx += (-w * w * this.x - 2 * z * w * this.vx) * h; this.x += this.vx * h; this.vp += (-w * w * this.p - 2 * z * w * this.vp) * h; this.p += this.vp * h; }
    const n = (l, i) => noise(this.s / l, i), a = this.a, o = this.out;
    o.y = scale * (this.x + a * 0.032 * n(9, 1));
    o.pitch = scale * (this.p + a * (0.24 * n(13, 2) + 0.11 * n(4.5, 3)));
    o.roll = scale * a * (0.26 * n(17, 4) + 0.08 * n(6, 7));
    return o;
  }
}

/** 위에서 본 접지 그늘 (바퀴 밑이 가장 진함) */
const TW = 42;
function contactTexture() {
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d'), k = S / TW;
  const blot = (px, pz, r, a) => { const X = S / 2 + px * k, Y = S / 2 + pz * k, R = r * k, g = x.createRadialGradient(X, Y, 0, X, Y, R); g.addColorStop(0, `rgba(0,0,0,${a})`); g.addColorStop(0.5, `rgba(0,0,0,${a * 0.55})`); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(X - R, Y - R, 2 * R, 2 * R); };
  for (let z = -13; z <= 13; z += 1) blot(0, z, 3.6, 0.13);
  for (const s of [-1, 1]) {
    for (let t = 0; t <= 1; t += 0.08) blot(s * (2 + 14 * t), 1 + 4.2 * t, 3.2 - 1.6 * t, 0.12 - 0.07 * t);
    for (let z = -5.5; z <= -1.5; z += 1) blot(s * 5.75, z, 1.9, 0.2);
    for (const d of [-0.48, 0.48]) { blot(s * 3.8 + d, 1.5, 1.1, 0.75); blot(d * 0.52, -11.1, 0.75, 0.7); }
  }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
}

export class GroundFeel {
  constructor(scene, shadows) {
    this.shake = new GroundShake();
    // 그림자만 만드는 기체 한 덩어리 (조종석 시점에서도 내 그림자가 바닥에 보임)
    if (shadows) {
      this.caster = new THREE.Mesh(casterGeo(), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: THREE.DoubleSide }));
      this.caster.castShadow = true; this.caster.renderOrder = -50; scene.add(this.caster);
    }
    const g = new THREE.PlaneGeometry(TW, TW); g.rotateX(-Math.PI / 2);
    this.mat = new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false, fog: false });
    this.blob = new THREE.Mesh(g, this.mat); this.blob.renderOrder = 3; scene.add(this.blob);
  }
  /** 매 프레임: 그림자 · 그늘 위치 */
  place(ac, view) {
    if (this.caster) { this.caster.visible = ac.ra < 250; this.caster.position.copy(ac.pos); this.caster.quaternion.copy(ac.q); }
    const k = Math.max(0, 1 - Math.max(0, ac.ra) / 7);
    this.blob.visible = k > 0.02 && view !== 'cockpit';
    if (this.blob.visible) { this.mat.opacity = k * k; this.blob.position.set(ac.pos.x, ac.groundAt(ac.pos.x, ac.pos.z) + 0.28, ac.pos.z); this.blob.rotation.y = -ac.heading * rad; }
  }
  /** 조종석 시점 흔들림을 카메라에 적용 */
  apply(cam) {
    const o = this.shake.out; cam.position.y += o.y;
    cam.quaternion.multiply(_q.setFromEuler(_e.set(o.pitch * rad, 0, o.roll * rad, 'YXZ')));
  }
}
const _q = new THREE.Quaternion(), _e = new THREE.Euler();
