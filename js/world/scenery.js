// 실제 건물 · 숲 (data/scenery, tools/build_scenery.py): 집은 실제 위치 · 크기 · 방향, 나무는 숲 지도 자리에 세움
// - 청크(16km) 자료를 받아 두고, 가까운 칸(건물 2km · 나무 1km)만 InstancedMesh로 만듦
// - 작은 것일수록 가까이 와야 보임: 보이는 거리 = K × 크기. 칸 안에서 큰 순서로 정렬해 count만 줄이고, 셰이더가 거리 끝에서 높이를 0으로 줄여 툭 튀어나오지 않게 함
import * as THREE from '../../vendor/three.module.min.js';
import { vertexDepth } from './depth.js';
import { mulberry } from './world.js';

const CHUNK = 16000, REC = 9, SINK = 3;
const HOUSE = { cell: 2000, max: 13000 }, TREE = { cell: 1000, max: 4200 };
/** 자동 단계: [보이는 거리 배율, 화면 해상도 배율]. 뒤로 갈수록 가벼움 */
const LEVELS = [[1, 1], [.85, 1], [.7, 1], [.57, 1], [.47, 1], [.47, .9], [.38, .9], [.38, .82], [.3, .82], [.3, .74], [.2, .7]];
const KQ = { low: 0.55, medium: 1, high: 1.45 }, KD = { off: 0, auto: 1, normal: 1, busy: 1.5 };
const KB = 360, KT = 155, NEAR_TREE = 900;                     // 보이는 거리(m) / 크기(m)
// 지붕색: build_scenery.py의 번호 순서
const ROOFS = [0xd9dad6, 0xb4b6b3, 0x8d9191, 0x5d6265, 0x5f8a6c, 0xb9683f, 0x94483a, 0x4b78a6, 0x7c5f4a, 0xe4ebea], GLASS = 9;

/** .bin → 배열 (큰 건물부터 정렬되어 있음). 좌표는 청크 왼쪽 위 기준 m */
export function decodeBuildings(buf) {
  const v = new DataView(buf), n = Math.floor(buf.byteLength / REC), out = new Array(n);
  for (let i = 0, o = 0; i < n; i++, o += REC) out[i] = { x: v.getUint16(o, true) / 4, z: v.getUint16(o + 2, true) / 4, w: v.getUint8(o + 4) / 2, l: v.getUint8(o + 5) / 2, a: v.getUint8(o + 6) / 256 * Math.PI, h: v.getUint8(o + 7) / 2, c: v.getUint8(o + 8) };
  return out;
}

/* ───────── 모양 ───────── */
function shape(quads) {
  const pos = [], nor = [], roof = [], wu = [], idx = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const [r, axis, ...p] of quads) {
    a.set(...p[0]); b.set(...p[1]).sub(a); c.set(...p[2]).sub(a); b.cross(c).normalize(); const v0 = pos.length / 3; for (let i = 1; i < p.length - 1; i++) idx.push(v0, v0 + i, v0 + i + 1);
    for (let k = 0; k < p.length; k++) { pos.push(...p[k]); nor.push(b.x, b.y, b.z); roof.push(r); wu.push(axis === 'x' ? p[k][0] + 0.5 : p[k][2] + 0.5, axis === 'x' ? 0 : 1); }
  }
  const g = new THREE.BufferGeometry(); for (const [n, d, s] of [['position', pos, 3], ['normal', nor, 3], ['roof', roof, 1], ['wu', wu, 2]]) g.setAttribute(n, new THREE.Float32BufferAttribute(d, s));
  g.setIndex(idx); return g;
}
const walls = (t) => [
  [0, 'x', [-.5, 0, .5], [.5, 0, .5], [.5, t, .5], [-.5, t, .5]], [0, 'x', [.5, 0, -.5], [-.5, 0, -.5], [-.5, t, -.5], [.5, t, -.5]],
  [0, 'z', [.5, 0, .5], [.5, 0, -.5], [.5, t, -.5], [.5, t, .5]], [0, 'z', [-.5, 0, -.5], [-.5, 0, .5], [-.5, t, .5], [-.5, t, -.5]]];
const flatGeo = () => shape([...walls(1), [1, 'x', [-.5, 1, .5], [.5, 1, .5], [.5, 1, -.5], [-.5, 1, -.5]]]);
function hipGeo() {                                  // 모임지붕: 처마가 벽보다 조금 나옴
  const e = 0.7, o = 0.56, k = 0.24;
  return shape([...walls(e + .02), [1, 'x', [o, e, o], [o, e, -o], [0, 1, -k], [0, 1, k]], [1, 'x', [-o, e, -o], [-o, e, o], [0, 1, k], [0, 1, -k]], [1, 'x', [-o, e, o], [o, e, o], [0, 1, k]], [1, 'x', [o, e, -o], [-o, e, -o], [0, 1, -k]]]);
}
/** 나무 덩어리 (far: 멀리서 쓰는 단순한 모양) */
function treeGeo(far) {
  const S = far ? 4 : 5, rings = far ? [[0.1, 0.38, 0.5], [0.58, 0.5, 0.92]] : [[0.02, 0.30, 0.42], [0.42, 0.52, 0.8], [0.8, 0.33, 1.08]], R = rings.length - 1, pos = [], nor = [], col = [], idx = [];
  const put = (x, y, z, s) => { const n = new THREE.Vector3(x, (y - 0.35) * 0.9 + 0.25, z).normalize(); pos.push(x, y, z); nor.push(n.x, n.y, n.z); col.push(s, s, s); };
  rings.forEach(([y, r, s], j) => { for (let i = 0; i < S; i++) { const a = (i + j * 0.5) / S * Math.PI * 2, q = r * (0.88 + 0.24 * ((i * 7 + j * 3) % 5) / 4); put(Math.cos(a) * q, y, Math.sin(a) * q, s); } });
  put(0.03, 1, -0.02, 1.2);
  for (let j = 0; j < R; j++) for (let i = 0; i < S; i++) { const a = j * S + i, b = j * S + (i + 1) % S, c = a + S, d = b + S; idx.push(a, c, b, b, c, d); }
  for (let i = 0; i < S; i++) idx.push(R * S + i, (R + 1) * S, R * S + (i + 1) % S);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
  return g;
}

/* ───────── 재질 ───────── */
/** 창문 무늬 한 칸(폭 4m × 층 3.1m): 밝기 = 벽, 투명도 채널 대신 파랑이 낮은 곳 = 창 */
function wallTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, 32, 32); x.fillStyle = '#dcdcdc'; x.fillRect(0, 0, 32, 2);
  x.fillStyle = '#4c4c4c'; x.fillRect(7, 8, 18, 14); x.fillStyle = '#787878'; x.fillRect(15, 8, 2, 14);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 2; return t;
}
const FADE = (k, max) => `
  float sSize = ${k === 'uKB' ? 'sqrt(length(instanceMatrix[1].xyz) * length(instanceMatrix[2].xyz))' : 'length(instanceMatrix[1].xyz)'};
  float sFar = min(${k} * sSize, ${max.toFixed(1)}), sDist = distance((modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz, cameraPosition);
  float sIn = 1.0 - smoothstep(sFar * 0.82, sFar, sDist);`;
function houseMaterial(U) {
  const m = new THREE.MeshLambertMaterial();
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float roof; attribute vec2 wu; uniform float uKB; varying vec2 vFac; varying vec3 vKind;')
      .replace('#include <color_vertex>', `vec3 tone = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          tone = instanceColor;
        #endif
        float glass = step(1.5, tone.r); tone.r -= 2.0 * glass; float rnd = fract(sin(dot(instanceMatrix[3].xz, vec2(12.99, 78.23))) * 43758.5);
        vec3 wall = rnd < 0.45 ? vec3(0.80, 0.78, 0.73) : rnd < 0.7 ? vec3(0.70, 0.64, 0.55) : rnd < 0.88 ? vec3(0.62, 0.63, 0.63) : vec3(0.60, 0.42, 0.34);
        if (length(instanceMatrix[1].xyz) > 17.0) wall = mix(wall, vec3(0.88, 0.87, 0.84), 0.75);      // 아파트는 밝은 벽
        vColor.xyz = mix(mix(wall, tone, glass), tone, roof);
        float sH = length(instanceMatrix[1].xyz), sL = wu.y < 0.5 ? length(instanceMatrix[0].xyz) : length(instanceMatrix[2].xyz);
        vFac = vec2(wu.x * max(1.0, floor(sL / 4.0 + 0.5)), (position.y * sH - ${SINK.toFixed(1)}) / 3.1); vKind = vec3(roof, glass, rnd);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>${FADE('uKB', HOUSE.max)} transformed.y *= sIn;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uWall; uniform float uNight; varying vec2 vFac; varying vec3 vKind;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float win = texture2D(uWall, vFac).r, isW = (1.0 - step(0.5, vKind.x)) * (1.0 - vKind.y) * step(0.0, vFac.y);
        diffuseColor.rgb *= mix(1.0, win, isW);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (uNight > 0.01) {
          vec2 q = floor(vFac); float blur = clamp(fwidth(vFac.x) * 1.5, 0.0, 1.0);
          float lit = mix(step(0.62, fract(sin(dot(q + vKind.z * 91.0, vec2(41.3, 17.7))) * 9137.3)), 0.38, blur);
          totalEmissiveRadiance += vec3(1.0, 0.78, 0.46) * clamp((0.9 - win) * 1.6, 0.0, 1.0) * lit * isW * uNight * 0.8;
        }`);
    vertexDepth(s);
  };
  m.vertexColors = false; m.customProgramCacheKey = () => 'scnHouse';
  return m;
}
function treeMaterial(U) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (s) => {
    s.uniforms.uKT = U.uKT;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uKT;').replace('#include <begin_vertex>', `#include <begin_vertex>${FADE('uKT', TREE.max)} transformed *= sIn;`);
    vertexDepth(s);
  };
  m.customProgramCacheKey = () => 'scnTree';
  return m;
}

/* ───────── 배치 ───────── */
export class Scenery {
  /** index: data/scenery/index.json, terrain: 높이 계산 */
  constructor(terrain, quality, index) {
    this.t = terrain; this.ix = index; this.q = KQ[quality] || 1; this.density = 'auto'; this.level = 3; [this.auto, this.res] = LEVELS[3]; this.gov = { low: 0, good: 0, cap: 0, wait: 4, age: 0, up: false }; this.tiles = new Map(); this.cells = new Map(); this.group = new THREE.Group(); this.lights = new THREE.Group();
    this.at = new THREE.Vector3(1e9, 0, 0); this.night = false;
    this.U = { uKB: { value: 0 }, uKT: { value: 0 }, uNight: { value: 0 }, uWall: { value: wallTexture() } };
    this.geo = { flat: flatGeo(), hip: hipGeo(), tree: treeGeo(false), treeFar: treeGeo(true) }; this.mat = { house: houseMaterial(this.U), tree: treeMaterial(this.U) };
    this.lightMat = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, fog: true });
    this.setDensity('auto');
  }
  /** 이 자리에 실제 건물 자료가 있는지 */
  has(x, z) { return !!this.ix?.tiles[Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK)]; }
  setDensity(d) {
    this.density = d in KD ? d : 'auto'; const k = KD[this.density] * this.q * (this.density === 'auto' ? this.auto : 1);
    this.kb = this.U.uKB.value = KB * k; this.kt = this.U.uKT.value = KT * k; this.group.visible = k > 0; this.at.x = 1e9;
    this.lights.visible = this.night && k > 0; if (!k) for (const key of [...this.cells.keys()]) this.drop(key);
  }
  /** 자동 단계 적용 */
  setLevel(i) { this.level = Math.max(0, Math.min(LEVELS.length - 1, i | 0)); [this.auto, this.res] = LEVELS[this.level]; this.setDensity(this.density); }
  /** 지금 쓸 해상도 배율 (실제 자료가 보이는 곳에서 '자동'일 때만 낮춤) */
  get resScale() { return this.density === 'auto' && this.cells.size ? this.res : 1; }
  /** 자동: 1초마다 fps를 받아 단계를 조절. lo 미만이면 빨리 내리고, hi 이상이 이어지면 천천히 올림. 바뀌었으면 true */
  govern(fps, lo = 55, hi = 58.5) {
    if (this.density !== 'auto' || !this.cells.size) return false;
    const g = this.gov; g.low = fps < lo ? g.low + 1 : 0; g.good = fps >= hi ? g.good + 1 : 0; if (g.wait > 0) { g.wait--; g.low = 0; }
    let l = this.level; if (++g.age > 180) g.cap = 0;                                  // 3분 뒤에는 다시 올려 봄
    if (g.low >= 2) { if (g.up) { g.cap = l + 1; g.age = 0; } l += fps < lo * .8 ? 2 : 1; g.up = false; g.low = 0; g.wait = 2; }
    else if (g.good >= 8 && l > g.cap) { l--; g.up = true; g.good = 0; g.wait = 1; }
    l = Math.min(LEVELS.length - 1, l); if (l === this.level) return false; this.setLevel(l); return true;
  }
  setNight(on) { this.night = on; this.lights.visible = on && this.density !== 'off'; }
  setLight({ level }) { this.U.uNight.value = level; }

  load(key) {
    if (this.tiles.has(key)) return this.tiles.get(key).done;
    const f = this.ix.tiles[key], T = { b: null, w: null }; this.tiles.set(key, T);
    T.done = (async () => {
      const [i, j] = key.split(',').map(Number), url = 'data/scenery/' + f, get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(u); return r; };
      const [buf, blob] = await Promise.all([get(url + '.bin').then(r => r.arrayBuffer()), get(url + '.png').then(r => r.blob())]), rest = () => { const t = performance.now(); return t - this.brk < 7 ? null : new Promise(r => setTimeout(() => { this.brk = performance.now(); r(); })); };
      // 풀기는 한 조각씩, 단계마다 쉬어 가며 (큰 도시 조각을 한꺼번에 풀면 화면이 멈칫함)
      const turn = this.turn || Promise.resolve(); let free; this.turn = new Promise(r => { free = r; }); await turn; this.brk = performance.now();
      try {
        const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' }), n = bmp.width, cv = document.createElement('canvas'); cv.width = cv.height = n;
        const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0); bmp.close(); const w = new Uint8Array(n * n);
        for (let y = 0; y < n; y += 200) { const h = Math.min(200, n - y), px = g.getImageData(0, y, n, h).data; for (let k = 0, o = y * n; k < n * h; k++) w[o + k] = px[k * 4] > 127 ? 1 : 0; await rest(); }
        const by = new Map(); for (let o = 0; o < buf.byteLength; o += 9 * 4000) { for (const b of decodeBuildings(buf.slice(o, o + 9 * 4000))) { const c = Math.floor(b.x / HOUSE.cell) + ',' + Math.floor(b.z / HOUSE.cell); if (!by.has(c)) by.set(c, []); by.get(c).push(b); } await rest(); }
        const gnd = T.gnd = this.ground(i * CHUNK, j * CHUNK, CHUNK), lamp = await this.lamps(i, j, by, rest, gnd);      // 땅 높이 격자는 집 · 나무 칸도 같이 씀 if (this.tiles.get(key) !== T) return lamp.geometry.dispose();
        T.lamp = lamp; this.lights.add(lamp); T.w = w; T.n = n; T.b = by; this.at.x = 1e9;
      } finally { free(); }
    })().catch(() => { T.failed = true; });                    // 못 받으면 나무 · 집 없이 계속
    return T.done;
  }
  /** 밤에 멀리서 보이는 집 불빛 */
  async lamps(i, j, by, rest, gnd) {
    let q = 0; const p = [], c = [], r = mulberry(i * 131 + j), W = [[1, .82, .5], [1, .95, .85], [1, .7, .35]];
    for (const L of by.values()) for (const b of L) { if (++q % 200 === 0) await rest(); if (b.c === GLASS || r() > 0.3 + b.h / 25) continue; const x = i * CHUNK + b.x, z = j * CHUNK + b.z, t = W[(r() * 3) | 0]; for (let k = 0; k < 1 + b.h / 15; k++) { p.push(x + (r() - .5) * b.l, gnd(x, z) + 2 + r() * b.h, z + (r() - .5) * b.l); c.push(t[0] * .75, t[1] * .75, t[2] * .75); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); return new THREE.Points(g, this.lightMat);
  }
  near(pos, r) { return Object.keys(this.ix?.tiles || {}).filter(k => { const [i, j] = k.split(',').map(Number); return Math.hypot(Math.max(0, Math.abs((i + .5) * CHUNK - pos.x) - CHUNK / 2), Math.max(0, Math.abs((j + .5) * CHUNK - pos.z) - CHUNK / 2)) < r; }).sort((a, b) => this.dist(a, pos) - this.dist(b, pos)); }
  dist(k, pos) { const [i, j] = k.split(',').map(Number); return Math.hypot((i + .5) * CHUNK - pos.x, (j + .5) * CHUNK - pos.z); }
  preload(pos) { return this.density === 'off' ? null : Promise.all(this.near(pos, 30000).map(k => this.load(k))); }

  drop(key) { const c = this.cells.get(key); this.cells.delete(key); for (const m of c.mesh) { this.group.remove(m); m.dispose(); } }
  /** 인스턴스 묶음: list = { m: Matrix4 값 16개, c: 색, s: 크기 } 큰 순서 */
  mesh(geo, mat, list, x, z, y0, y1, half) {
    const im = new THREE.InstancedMesh(geo, mat, list.length), a = im.instanceMatrix.array, c = im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3), size = new Float32Array(list.length);
    list.forEach((q, k) => { a.set(q.m, k * 16); c.array.set(q.c, k * 3); size[k] = q.s; });
    im.position.set(x, 0, z); im.matrixAutoUpdate = false; im.updateMatrix(); im.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, (y0 + y1) / 2, 0), Math.hypot(half * 1.5, (y1 - y0) / 2 + 40)); im.userData.size = size; this.group.add(im); return im;
  }
  /** 조각 안의 땅 높이: 50m 격자에서 필요한 점만 계산하고 사이는 보간 (공항 근처는 한 점 계산이 느림) */
  ground(ox, oz, size) {
    const G = 50, n = size / G + 2, H = new Float32Array(n * n).fill(NaN), at = (i, j) => { const k = j * n + i; return H[k] === H[k] ? H[k] : (H[k] = Math.max(0, this.t.height(ox + i * G, oz + j * G))); };
    return (x, z) => { const u = (x - ox) / G, v = (z - oz) / G, i = Math.min(n - 2, Math.max(0, u | 0)), j = Math.min(n - 2, Math.max(0, v | 0)), a = u - i, b = v - j; return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b; };
  }
  houses(T, i, j, ci, cj) {
    const L = T.b.get(ci + ',' + cj) || [], hip = [], flat = [], cx = i * CHUNK + (ci + .5) * HOUSE.cell, cz = j * CHUNK + (cj + .5) * HOUSE.cell, col = new THREE.Color(), gnd = T.gnd; let y0 = 1e9, y1 = -1e9;
    for (const b of L) {
      const x = i * CHUNK + b.x, z = j * CHUNK + b.z, y = gnd(x, z), hipped = b.h < 8 && b.w < 14 && b.c >= 2 && b.c !== 4, H = (hipped ? b.h + 1 + b.w * .12 : b.h) + SINK, s = Math.sin(b.a), c = Math.cos(b.a), v = 0.86 + ((b.x * 7 + b.z * 13) % 1 + 1) % 1 * 0.22;
      col.setHex(ROOFS[b.c]).multiplyScalar(v); const g = b.c === GLASS;
      (hipped ? hip : flat).push({ m: [c * b.w, 0, s * b.w, 0, 0, H, 0, 0, -s * b.l, 0, c * b.l, 0, x - cx, y - SINK, z - cz, 1], c: g ? [2.62, .66, .63] : [col.r, col.g, col.b], s: Math.sqrt(H * b.l) }); y0 = Math.min(y0, y); y1 = Math.max(y1, y + H);
    }
    return [hip, flat].map((l, k) => l.length && this.mesh(k ? this.geo.flat : this.geo.hip, this.mat.house, l.sort((a, b) => b.s - a.s), cx, cz, y0, y1, HOUSE.cell / 2)).filter(Boolean);
  }
  trees(T, i, j, ci, cj) {
    const N = TREE.cell / 10, W = T.w, n = T.n, r = mulberry((i * 977 + j) * 4096 + ci * 64 + cj), out = [], ox = i * CHUNK + ci * TREE.cell, oz = j * CHUNK + cj * TREE.cell, cx = ox + TREE.cell / 2, cz = oz + TREE.cell / 2, gnd = T.gnd; let y0 = 1e9, y1 = -1e9;
    const at = (x, y) => x >= 0 && y >= 0 && x < n && y < n ? W[y * n + x] : 0;
    for (let v = 0; v < N; v++) for (let u = 0; u < N; u++) {
      const px = ci * N + u, py = cj * N + v, a = r(), b = r(), c = r(), e = r(), f = r(); if (!at(px, py)) continue;
      const deep = at(px - 1, py) + at(px + 1, py) + at(px, py - 1) + at(px, py + 1) === 4 && at(px - 2, py) && at(px, py + 2);
      if (a > (deep ? 0.17 : 0.5)) continue;                 // 숲 안쪽은 크게 드문드문, 가장자리와 밭 둘레는 작게 촘촘히
      const x = ox + (u + b) * 10, z = oz + (v + c) * 10, y = gnd(x, z); if (y < 0.8) continue;
      const h = deep ? 9 + 9 * e * e : 5 + 6 * e, w = h * (deep ? 1.35 + .5 * f : .8 + .4 * f), q = f * 6.28, C = Math.cos(q) * w, S = Math.sin(q) * w, k = .8 + .45 * r(), hue = r();
      out.push({ m: [C, 0, S, 0, 0, h, 0, 0, -S, 0, C, 0, x - cx, y - .8, z - cz, 1], c: [(.050 + .055 * hue) * k, (.135 + .04 * hue) * k, .040 * k], s: h }); y0 = Math.min(y0, y); y1 = Math.max(y1, y + h);
    }
    return out.length ? [this.mesh(this.geo.tree, this.mat.tree, out.sort((a, b) => b.s - a.s), cx, cz, y0, y1, TREE.cell / 2)] : [];
  }

  /** 매 프레임: 60m 이상 움직였을 때만 다시 계산, 칸은 한 번에 budget ms까지 만듦 */
  update(cam, budget = 3) {
    if (!this.ix || this.density === 'off') return 0;
    if (cam.distanceTo(this.at) < 60 && !this.more) return 0;
    this.at.copy(cam); this.more = false;
    for (const k of this.near(cam, 70000)) if (!this.tiles.has(k)) this.load(k);
    for (const [k, T] of this.tiles) if (T.b && this.dist(k, cam) > 100000) { this.lights.remove(T.lamp); T.lamp.geometry.dispose(); this.tiles.delete(k); }
    const jobs = [], want = new Set();
    for (const [kind, D, far] of [['h', HOUSE, HOUSE.max], ['t', TREE, Math.min(TREE.max, this.kt * 18)]]) {
      const c0 = Math.floor((cam.x - far) / D.cell), c1 = Math.floor((cam.x + far) / D.cell), r0 = Math.floor((cam.z - far) / D.cell), r1 = Math.floor((cam.z + far) / D.cell), per = CHUNK / D.cell;
      for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) {
        const i = Math.floor(c / per), j = Math.floor(r / per), T = this.tiles.get(i + ',' + j); if (!T?.b) continue;
        const key = `${kind}${c},${r}`, dx = Math.max(0, Math.abs((c + .5) * D.cell - cam.x) - D.cell / 2), dz = Math.max(0, Math.abs((r + .5) * D.cell - cam.z) - D.cell / 2); let C = this.cells.get(key);
        const flat = Math.hypot(dx, dz); if (flat > far) continue;
        const d = Math.hypot(flat, Math.max(0, cam.y - (C ? C.top : 0) - (C ? 0 : 1950)));             // 높이를 아직 모르면 한라산 높이로 넉넉하게
        if (d > far) continue;
        want.add(key);
        if (!C) { jobs.push({ key, kind, T, i, j, ci: c - i * per, cj: r - j * per, d }); continue; }
        this.trim(C, d);
      }
    }
    for (const k of [...this.cells.keys()]) if (!want.has(k)) this.drop(k);
    jobs.sort((a, b) => a.d - b.d); const t0 = performance.now(); let left = jobs.length;
    for (const J of jobs) {
      if (left < jobs.length && performance.now() - t0 > budget) break;
      const mesh = this[J.kind === 'h' ? 'houses' : 'trees'](J.T, J.i, J.j, J.ci, J.cj), C = { mesh, kind: J.kind, top: Math.max(0, ...mesh.map(m => m.boundingSphere.center.y + 60)) };
      this.cells.set(J.key, C); this.trim(C, J.d); left--;
    }
    this.more = left > 0; return left;
  }
  /** 이 거리에서 보일 만큼 큰 것까지만 그림 */
  trim(C, d) {
    const k = C.kind === 'h' ? this.kb : this.kt;
    for (const m of C.mesh) { const s = m.userData.size, need = d / k; let a = 0, b = s.length; while (a < b) { const q = (a + b) >> 1; if (s[q] >= need) a = q + 1; else b = q; } m.count = a; m.visible = a > 0; if (C.kind === 't') m.geometry = d > NEAR_TREE ? this.geo.treeFar : this.geo.tree; }
  }
}
