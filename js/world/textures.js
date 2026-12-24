// 공항 표면 · 건물 질감 — 모두 코드로 그려 만듦 (내려받는 이미지 파일 없음)
import * as THREE from '../../vendor/three.module.min.js';
import { mulberry } from './world.js';

const cache = new Map();
const once = (k, f) => { if (!cache.has(k)) cache.set(k, f()); return cache.get(k); };

function canvas(w, h = w) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
function toTex(c, { srgb = true, wrap = true, aniso = 4 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (wrap) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}
function grain(x, w, h, n, rnd, lo, hi, a, s = 1.5) {
  for (let i = 0; i < n; i++) { const g = lo + rnd() * (hi - lo) | 0; x.fillStyle = `rgba(${g},${g},${g},${a})`; x.fillRect(rnd() * w, rnd() * h, s, s); }
}
/** 가장자리가 이어지는 얼룩 */
export function blot(x, S, px, py, r, col, a) {
  for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
    if (px + ox < -r || px + ox > S + r || py + oy < -r || py + oy > S + r) continue;
    const g = x.createRadialGradient(px + ox, py + oy, 0, px + ox, py + oy, r);
    g.addColorStop(0, `rgba(${col},${a})`); g.addColorStop(1, `rgba(${col},0)`);
    x.fillStyle = g; x.fillRect(px + ox - r, py + oy - r, r * 2, r * 2);
  }
}

/** 큰 얼룩 노이즈 (평균 0.5, 이어 붙임 가능) — 반복 무늬를 흐트러뜨리는 용도 */
export const noiseTexture = () => once('noise', () => makeNoise(77, [[4, 1], [8, 0.7], [16, 0.5], [32, 0.35], [64, 0.25], [128, 0.2]], 170));
/** 잔디결: 잔 무늬만 — 멀어지면 고르게 사라져 바둑판 무늬가 남지 않음 */
const grassNoise = () => once('grassN', () => makeNoise(31, [[32, 0.5], [64, 0.8], [128, 1]], 260));
function makeNoise(seed, oct, gain) {
  const S = 256, rnd = mulberry(seed), v = new Float32Array(S * S);
  for (const [n, amp] of oct) {
    const g = Float32Array.from({ length: n * n }, () => rnd());
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const fx = x / S * n, fy = y / S * n, ix = fx | 0, iy = fy | 0;
      let tx = fx - ix, ty = fy - iy; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
      const at = (a, b) => g[(b % n) * n + a % n];
      v[y * S + x] += amp * ((at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx) * (1 - ty) + (at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx) * ty);
    }
  }
  let m = 0; for (const q of v) m += q; m /= v.length;
  const [c, x] = canvas(S), d = x.createImageData(S, S);
  for (let i = 0; i < v.length; i++) { d.data.fill(Math.max(0, Math.min(255, 128 + (v[i] - m) * gain)), i * 4, i * 4 + 3); d.data[i * 4 + 3] = 255; }
  x.putImageData(d, 0, 0);
  return toTex(c, { srgb: false, aniso: 1 });
}

/** 계류장 콘크리트: 7.5m 판 4×4 (타일 30m) */
export const CONCRETE_M = 30;
export const concreteTexture = () => once('conc', () => {
  const S = 1024, n = 4, k = S / n, rnd = mulberry(5), [c, x] = canvas(S);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const g = 222 + rnd() * 16 | 0; x.fillStyle = `rgb(${g},${g - 1},${g - 6})`; x.fillRect(i * k, j * k, k, k); }
  for (let i = 0; i < 16; i++) blot(x, S, rnd() * S, rnd() * S, 40 + rnd() * 120, '110,106,98', 0.10 + rnd() * 0.08);
  for (let i = 0; i < 9; i++) blot(x, S, rnd() * S, rnd() * S, 6 + rnd() * 14, '50,46,42', 0.22);      // 기름 자국
  grain(x, S, S, 26000, rnd, 150, 255, 0.22, 2);
  x.strokeStyle = 'rgba(84,82,76,0.5)'; x.lineWidth = 3;
  for (let i = 0; i < n; i++) { x.beginPath(); x.moveTo(i * k, 0); x.lineTo(i * k, S); x.moveTo(0, i * k); x.lineTo(S, i * k); x.stroke(); }
  return toTex(c);
});

/** 유도로 · 활주로 아스팔트 (타일 24m) */
export const ASPHALT_M = 24;
export const asphaltTexture = () => once('asph', () => {
  const S = 512, rnd = mulberry(9), [c, x] = canvas(S);
  x.fillStyle = '#d2d2d0'; x.fillRect(0, 0, S, S);
  for (let i = 0; i < 14; i++) blot(x, S, rnd() * S, rnd() * S, 30 + rnd() * 90, rnd() < 0.5 ? '90,90,90' : '250,250,245', 0.12);
  grain(x, S, S, 30000, rnd, 120, 255, 0.28);
  x.strokeStyle = 'rgba(70,70,70,0.35)'; x.lineWidth = 1.5;      // 시공 이음 · 보수한 균열
  for (const p of [0.25, 0.75]) { x.beginPath(); x.moveTo(0, S * p); x.lineTo(S, S * p); x.stroke(); }
  // 보수 포장 · 가로 이음매 (굴러갈 때 바닥이 지나가는 것이 보이게)
  for (const [a, b, w, h, d] of [[0.08, 0.3, 0.13, 0.16, 1], [0.58, 0.05, 0.2, 0.12, 0], [0.4, 0.62, 0.1, 0.26, 1], [0.78, 0.8, 0.15, 0.13, 0]]) { x.fillStyle = d ? 'rgba(60,60,62,0.09)' : 'rgba(255,255,250,0.09)'; x.fillRect(a * S, b * S, w * S, h * S); x.strokeStyle = 'rgba(40,40,40,0.22)'; x.lineWidth = 1; x.strokeRect(a * S, b * S, w * S, h * S); }
  x.strokeStyle = 'rgba(50,50,50,0.34)'; x.lineWidth = 2;
  for (const p of [0.02, 0.52]) { x.beginPath(); x.moveTo(S * p, 0); x.lineTo(S * p, S); x.stroke(); }
  x.strokeStyle = 'rgba(45,45,45,0.35)'; x.lineWidth = 1.2;
  for (let i = 0; i < 5; i++) { let a = rnd() * S, b = rnd() * S; x.beginPath(); x.moveTo(a, b); for (let j = 0; j < 9; j++) { a += (rnd() - 0.5) * 40; b += rnd() * 22; x.lineTo(a, b); } x.stroke(); }
  return toTex(c);
});

/** 착륙 타이어 자국: 가로 = 활주로 방향, 세로 = 폭 (투명 배경) */
export const rubberTexture = () => once('rubber', () => {
  const Wd = 1024, H = 256, rnd = mulberry(21), [c, x] = canvas(Wd, H);
  for (let i = 0; i < 520; i++) {
    const side = rnd() < 0.5 ? -1 : 1;
    const y = H / 2 + side * (24 + (rnd() + rnd() + rnd() - 1.5) * 26) + (rnd() - 0.5) * 14;
    const s = Math.pow(rnd(), 1.4) * 0.72 * Wd, L = 50 + rnd() * 240, a = 0.05 + rnd() * 0.12;
    const g = x.createLinearGradient(s, 0, s + L, 0);
    g.addColorStop(0, 'rgba(18,18,18,0)'); g.addColorStop(0.12, `rgba(18,18,18,${a})`); g.addColorStop(0.7, `rgba(18,18,18,${a * 0.8})`); g.addColorStop(1, 'rgba(18,18,18,0)');
    x.fillStyle = g; x.fillRect(s, y, L, 2 + rnd() * 3);
  }
  return toTex(c, { wrap: false });
});

/**
 * 건물 외벽 { map, glow(밤 창문 불빛), w, h(타일 크기 m) }
 * terminal 유리 커튼월 · hangar 골판 · other 창문 줄
 */
export function facade(kind) {
  return once('fac-' + kind, () => {
    const Wd = 512, H = 256, rnd = mulberry(kind.length * 13 + 3), [c, x] = canvas(Wd, H), [e, y] = canvas(Wd, H);
    y.fillStyle = kind === 'other' ? '#17130e' : '#352d22'; y.fillRect(0, 0, Wd, H);       // 투광등이 벽에 비치는 약한 빛
    if (kind === 'terminal') {              // 32m × 10m: 2m 유리판 16칸 × 2.5m 4단
      const cw = Wd / 16, ch = H / 4;
      for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) {
        const s = rnd(), g = x.createLinearGradient(0, j * ch, 0, (j + 1) * ch);
        const b = 150 + s * 26, spandrel = j === 3;
        if (spandrel) { x.fillStyle = `rgb(${150 + s * 10 | 0},${160 + s * 10 | 0},${166 + s * 10 | 0})`; } else {
          g.addColorStop(0, `rgb(${b * 0.86 | 0},${b * 1.08 | 0},${b * 1.22 | 0})`); g.addColorStop(1, `rgb(${b * 0.58 | 0},${b * 0.76 | 0},${b * 0.86 | 0})`); x.fillStyle = g;
        }
        x.fillRect(i * cw, j * ch, cw, ch);
        if (!spandrel) { const a = 0.45 + rnd() * 0.5; y.fillStyle = `rgba(255,${214 + rnd() * 20 | 0},160,${a})`; y.fillRect(i * cw + 2, j * ch + 2, cw - 4, ch - 4); }
      }
      x.fillStyle = 'rgba(235,240,243,0.9)';
      for (let i = 0; i < 16; i++) x.fillRect(i * cw - 1, 0, i % 4 ? 2 : 6, H);
      for (let j = 0; j < 4; j++) x.fillRect(0, j * ch - 1, Wd, j === 3 ? 4 : 2);
    } else if (kind === 'hangar') {         // 골판 벽 + 위쪽 채광창
      for (let i = 0; i < 64; i++) { x.fillStyle = i % 2 ? '#d9dcdc' : '#c3c8c9'; x.fillRect(i * 8, 0, 8, H); }
      x.fillStyle = '#7f97a4'; x.fillRect(0, 20, Wd, 34);
      x.fillStyle = '#dfe3e3'; for (let i = 0; i < 16; i++) x.fillRect(i * 32, 20, 3, 34);
      y.fillStyle = 'rgba(255,226,170,0.55)'; y.fillRect(0, 22, Wd, 30);
      grain(x, Wd, H, 4000, rnd, 120, 220, 0.12, 2);
    } else {                                // 32m × 8m: 4m 층 2개, 창문 줄
      x.fillStyle = '#e4dfd5'; x.fillRect(0, 0, Wd, H); grain(x, Wd, H, 9000, rnd, 170, 255, 0.18, 2);
      for (let j = 0; j < 2; j++) {
        x.fillStyle = 'rgba(120,114,104,0.5)'; x.fillRect(0, j * 128, Wd, 3);
        for (let i = 0; i < 12; i++) {
          const X = i * Wd / 12 + 9, Y = j * 128 + 36, w = Wd / 12 - 18, h = 58, s = rnd();
          x.fillStyle = `rgb(${62 + s * 40 | 0},${82 + s * 44 | 0},${98 + s * 46 | 0})`; x.fillRect(X, Y, w, h);
          x.fillStyle = 'rgba(245,245,240,0.85)'; x.fillRect(X + w / 2 - 1, Y, 2, h); x.fillRect(X - 2, Y + h, w + 4, 4);
          if (rnd() < 0.38) { y.fillStyle = `rgba(255,${205 + rnd() * 40 | 0},150,${0.4 + rnd() * 0.5})`; y.fillRect(X, Y, w, h); }
        }
      }
    }
    return { map: toTex(c), glow: toTex(e), w: 32, h: kind === 'terminal' ? 10 : kind === 'hangar' ? 14 : 8 };
  });
}

/** 탑승교 옆면: 패널 + 가운데 창문 띠 (맨 아래 한 줄은 지붕 · 바닥용 단색) */
export const bridgeTexture = () => once('bridge', () => {
  const [c, x] = canvas(256, 64);
  x.fillStyle = '#d5dade'; x.fillRect(0, 0, 256, 64);
  x.fillStyle = '#5d7686'; x.fillRect(0, 16, 256, 18);
  x.fillStyle = '#eef1f3'; for (let i = 0; i < 16; i++) x.fillRect(i * 16, 14, 2, 22);
  x.fillStyle = '#a9b1b7'; x.fillRect(0, 46, 256, 3);
  return toTex(c);
});

/* ───────── 재질: 큰 얼룩(반복 무늬 완화) + 밤 투광등 빛 ───────── */
const V_DECL = '#include <common>\nvarying vec2 vWp;', V_SET = '#include <begin_vertex>\nvec4 wp0 = vec4(position, 1.0);\n#ifdef USE_INSTANCING\nwp0 = instanceMatrix * wp0;\n#endif\nvWp = (modelMatrix * wp0).xz;';
/**
 * flood = { tex, box: Vector4(x0, z0, 1/w, 1/h), level: {value} } 이면 바닥에 투광등 빛을 더함
 */
export function pavementMaterial(params, { macro = 0.5, flood = null } = {}) {
  const m = new THREE.MeshLambertMaterial(params);
  const uniforms = { uNoise: { value: noiseTexture() }, uMacro: { value: macro } };
  if (flood) { uniforms.uFl = { value: flood.tex }; uniforms.uFlBox = { value: flood.box }; uniforms.uFlK = flood.level; }
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace('#include <common>', V_DECL).replace('#include <begin_vertex>', V_SET);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vWp; ${macro ? 'uniform sampler2D uNoise; uniform float uMacro;' : ''}
        ${flood ? 'uniform sampler2D uFl; uniform vec4 uFlBox; uniform float uFlK;' : ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        ${macro ? 'diffuseColor.rgb *= 1.0 + (texture2D(uNoise, vWp / 190.0).r - 0.5) * 1.5 * uMacro;' : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        ${flood ? 'if (uFlK > 0.0) totalEmissiveRadiance += diffuseColor.rgb * texture2D(uFl, (vWp - uFlBox.xy) * uFlBox.zw).rgb * uFlK;' : ''}`);
  };
  m.customProgramCacheKey = () => 'pave' + (flood ? 1 : 0) + (macro ? 1 : 0);
  return m;
}

/** 잔디 · 땅의 가까운 질감: 지형 재질에 덧씌움 (먼 곳은 밉맵 평균 0.5라 영향 없음) */
export const grassUniform = () => ({ value: grassNoise() });
export function groundDetail(mat) {
  const g = { value: grassNoise() };
  mat.onBeforeCompile = (s) => {
    s.uniforms.uGrass = g;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uGrass;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float gN = (texture2D(uGrass, vMapUv * 26.0).r - 0.5) * 0.75;
        diffuseColor.rgb *= 1.0 + gN * vec3(1.0, 0.8, 0.9);`);
  };
  mat.customProgramCacheKey = () => 'groundDetail';
  return mat;
}

/** 위치 배열 → 평면 좌표 UV (원점 o, 방향 d, 타일 크기 m) */
export function planarUV(pos, o, d, size) {
  const uv = new Float32Array(pos.length / 3 * 2);
  for (let i = 0, k = 0; i < pos.length; i += 3) {
    const x = pos[i] - o.x, z = pos[i + 2] - o.z;
    uv[k++] = (x * d.x + z * d.z) / size; uv[k++] = (-x * d.z + z * d.x) / size;
  }
  return new THREE.BufferAttribute(uv, 2);
}
