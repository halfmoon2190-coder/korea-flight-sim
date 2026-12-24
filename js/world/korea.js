// 2단계 월드: 한반도 지형 + 인천 · 김해 · 제주 공항
import * as THREE from '../../vendor/three.module.min.js';
import { toWorld, toLatLon, convergence, greatCircle } from '../geo/proj.js';
import { AIRPORTS } from '../geo/airports.js';
import { loadHeightmaps, Terrain, TerrainRenderer, CITIES } from './terrain.js';
import { buildRunway } from './runway.js';
import { mulberry } from './world.js';
import { TaxiNet, taxiPads } from './taxinet.js';
import { attachOsm } from './osmnet.js';
import { buildOsmFacilities } from './osmfacilities.js';
import { Scenery } from './scenery.js';
import { buildTraffic } from './traffic.js';
import { asphaltTexture, ASPHALT_M, concreteTexture, CONCRETE_M, pavementMaterial, planarUV } from './textures.js';

/** 공항 정의 → 월드 좌표 기하 */
function prepareAirport(ap) {
  const elev = ap.elevFt * 0.3048;
  const runways = ap.runways.map(r => {
    const A = toWorld(...r.a), B = toWorld(...r.b);
    const dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz);
    const dir = { x: dx / len, z: dz / len };
    return {
      ...r, A, B, dir,
      center: { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 },
      hdg: (Math.atan2(dir.x, -dir.z) * 180 / Math.PI + 360) % 360,
      L: r.lenFt * 0.3048, W: Math.round(r.widFt * 0.3048),
    };
  });
  const local = (ref, u, v) => {
    const r = runways.find(x => x.le === ref) || runways[0];
    const rt = { x: -r.dir.z, z: r.dir.x };
    return { x: r.center.x + r.dir.x * u + rt.x * v, z: r.center.z + r.dir.z * u + rt.z * v, dir: r.dir, rt };
  };
  const terminals = ap.terminals.map(t => {
    const p = local(t.ref, t.u, t.v);
    return { ...t, center: { x: p.x, z: p.z }, dir: p.dir, rt: p.rt };
  });
  const tw = local(ap.tower.ref, ap.tower.u, ap.tower.v);
  const c = toWorld(ap.lat, ap.lon);
  return { elev, runways, terminals, tower: new THREE.Vector3(tw.x, elev + 60, tw.z), pos: c, conv: convergence(ap.lon) };
}

export async function createKoreaWorld(scene, quality, onProgress) {
  const hm = await loadHeightmaps('data/terrain/', (f) => onProgress?.(f * 0.7));
  const airports = AIRPORTS.map(ap => ({ ...ap, geo: prepareAirport(ap) }));
  // 공항 시설: OpenStreetMap 데이터(data/osm)가 있으면 실제 배치, 없으면 근사 배치
  const osmData = await Promise.all(airports.map(ap => fetch(`data/osm/${ap.icao}.json`).then(r => r.ok ? r.json() : null).catch(() => null)));
  airports.forEach((ap, i) => {
    if (attachOsm(ap, osmData[i])) return;
    ap.net = new TaxiNet(ap); ap.geo.extraPads = taxiPads(ap.net);
  });
  const terrain = new Terrain(hm, airports);
  const sat = await fetch('data/sat/index.json').then(r => r.ok ? r.json() : null).catch(() => null);   // 위성사진 (있는 지역만)
  const tr = new TerrainRenderer(terrain, quality, sat);
  const group = new THREE.Group();
  group.add(tr.group);

  // ── 공항 시설 ──
  const runways = [], facs = [];
  let lightLevel = 0;
  for (const ap of airports) {
    ap.runwayObjs = [];
    for (const r of ap.geo.runways) {
      const rwy = buildRunway({
        id: `${r.le}/${r.he}`, x: r.center.x, z: r.center.z, hdg: r.hdg, length: r.L, width: r.W,
        names: [r.le, r.he], elev: ap.geo.elev, layered: false,
      });
      rwy.airport = ap;
      group.add(rwy.group);
      runways.push(rwy); ap.runwayObjs.push(rwy);
    }
    const fac = ap.geo.osmGeo ? buildOsmFacilitiesAll(ap, quality) : buildFacilities(ap, quality);
    group.add(fac); facs.push(fac);
    if (ap.geo.osmGeo) { ap.traffic = buildTraffic(ap, quality, fac.userData.flood); fac.add(ap.traffic.group); }
  }
  onProgress?.(0.8);

  // ── 도시 건물 · 야간 불빛 ──
  const scn = new Scenery(terrain, quality, await fetch('data/scenery/index.json').then(r => r.ok ? r.json() : null).catch(() => null));   // 실제 건물 · 숲 (있는 지역만)
  group.add(scn.group, scn.lights);
  // 실제 건물 자료가 있는 조각에 드는 상자 건물은 old로 나눠, 실제 건물을 껐을 때만 보임 (한 도시가 자료 경계에 걸칠 수 있음)
  const cities = buildCities(terrain, quality, CITIES, (x, z) => !scn.has(x, z)), old = buildCities(terrain, quality, CITIES, (x, z) => scn.has(x, z));
  group.add(cities.group, cities.lights, old.group, old.lights);
  let night = false;
  const showCities = () => { const off = scn.density === 'off' || !scn.ix; old.group.visible = off; old.lights.visible = off && night; cities.lights.visible = night; };
  scn.setNight(false); showCities();
  onProgress?.(0.9);

  return {
    kind: 'korea', group, runways, airports, terrain, terrainRenderer: tr,
    groundAt: (x, z) => terrain.groundAt(x, z),
    isWater: (x, z) => terrain.isWater(x, z),
    hdgOffset(x, z) { return convergence(toLatLon(x, z).lon); },
    towerFor(pos) {
      let best = null, bd = Infinity;
      for (const ap of airports) { const d = Math.hypot(pos.x - ap.geo.tower.x, pos.z - ap.geo.tower.z); if (d < bd) { bd = d; best = ap.geo.tower; } }
      return best;
    },
    prime(camPos) { tr.prime(camPos); scn.update(camPos, 400); },
    setSat(on) { tr.setSat(on); },
    /** 출발지 주변 위성사진 미리 받기 (늦으면 기다리지 않음) */
    preload(icao, ms = 5000) { const at = airports.find(a => a.icao === icao).geo.pos, p = [tr.preload(at), scn.preload(at)].filter(Boolean); return p.length && Promise.race([Promise.all(p), new Promise(r => setTimeout(r, ms))]); },
    setNight(on) { night = on; scn.setNight(on); showCities(); },
    /** 나무 · 집 (실제 자료가 있는 지역): off/normal/busy */
    setScenery(d) { scn.setDensity(d); showCities(); },
    scenery: scn,
    /** 계류장 투광등 밝기 0~1 (가까운 주기장까지 거리) */
    floodAt(p) {
      if (!lightLevel) return 0;
      let d = Infinity;
      for (const ap of airports) { if (Math.abs(p.x - ap.geo.pos.x) > 8000 || Math.abs(p.z - ap.geo.pos.z) > 8000 || p.y - ap.geo.elev > 60) continue; for (const s of ap.net.stands) d = Math.min(d, Math.hypot(p.x - s.x, p.z - s.z)); }
      return lightLevel * Math.max(0, Math.min(1, (150 - d) / 110));
    },
    /** 시간대 조명: level 0(낮)~1(밤) 공항 불빛, sun 해 방향, shadow 건물 그림자 진하기 */
    setLight(o) { lightLevel = o.level; scn.setLight(o); for (const f of facs) f.traverse(x => x.userData.setLight?.(o)); },
    /** 주기된 비행기 · 차량 배치 (비행 시작마다). keep: { ICAO: [비워 둘 주기장] } */
    planTraffic(seed, density, keep = {}) { airports.forEach((ap, i) => ap.traffic?.setPlan({ seed: seed + i * 977, density, keep: keep[ap.icao] || [] })); for (const ap of airports) ap.jetBridges?.setPlan(ap.traffic?.plan?.planes || [], keep[ap.icao]?.[0]); },
    /** 내 게이트 탑승교: 게이트 대기 · 주기 완료면 붙고, 푸시백 요청부터 물러남 */
    updateBridges(dt, taxi) {
      const s = taxi.stand, mine = s && (taxi.stage === 'gate' || taxi.stage === 'parked');
      for (const ap of airports) { if (s && ap === taxi.ap) ap.jetBridges?.setMine(s, mine); ap.jetBridges?.update(dt); }
    },
    touchingParked: (pos, hdg) => airports.some(ap => ap.traffic?.touching(pos, hdg)),
    update(camPos, acPos, dt = 0) {
      tr.update(camPos); scn.update(camPos);
      for (const ap of airports) ap.traffic?.update(dt, camPos);
      for (const r of runways) {
        if (Math.abs(camPos.x - r.center.x) < 25000 && Math.abs(camPos.z - r.center.z) < 25000) r.updatePapi(camPos);
      }
    },
    nav(acPos, destIcao) {
      const ap = airports.find(a => a.icao === destIcao);
      if (!ap) return null;
      const ll = toLatLon(acPos.x, acPos.z);
      const gc = greatCircle(ll.lat, ll.lon, ap.lat, ap.lon);
      return { ap, distNm: gc.dist / 1852, brgTrue: gc.brg, lat: ll.lat, lon: ll.lon };
    },
  };
}

/* 유도로 · 계류장 · 터미널 · 관제탑 */
function buildFacilities(ap, quality) {
  const g = new THREE.Group();
  const elev = ap.geo.elev;
  const conc = new THREE.MeshLambertMaterial({ color: 0x8e8e8a, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  const termMat = new THREE.MeshLambertMaterial({ color: 0xc0ccd4 });
  const roofMat = new THREE.MeshLambertMaterial({ color: 0x6f8796 });
  const plane = (cx, cz, dir, len, wid, y) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(wid, len), conc);
    m.geometry.rotateX(-Math.PI / 2);
    m.position.set(cx, elev + y, cz);
    m.rotation.y = -Math.atan2(dir.x, -dir.z);
    m.receiveShadow = quality !== 'low';
    g.add(m); return m;
  };
  g.add(buildTaxiways(ap, quality));
  for (const t of ap.geo.terminals) {
    // 계류장 (터미널 앞, 활주로 쪽)
    const side = Math.sign(t.v) || 1;
    const ac = { x: t.center.x - t.rt.x * side * (t.wid / 2 + t.apron / 2), z: t.center.z - t.rt.z * side * (t.wid / 2 + t.apron / 2) };
    plane(ac.x, ac.z, t.dir, t.len + 120, t.apron, 0.06);
    const b = new THREE.Mesh(new THREE.BoxGeometry(t.wid, t.h, t.len), termMat);
    b.position.set(t.center.x, elev + t.h / 2, t.center.z);
    b.rotation.y = -Math.atan2(t.dir.x, -t.dir.z);
    b.castShadow = b.receiveShadow = quality !== 'low';
    g.add(b);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(t.wid + 14, 3, t.len + 20), roofMat);
    roof.position.set(t.center.x, elev + t.h + 1.5, t.center.z); roof.rotation.y = b.rotation.y;
    g.add(roof);
  }
  // 탑승교: 주기장마다 터미널 벽에서 22m
  for (const st of ap.net.stands) {
    const t = ap.geo.terminals[st.term];
    const side = Math.sign(t.v) || 1, out = { x: -t.rt.x * side, z: -t.rt.z * side };
    const du = (st.x - t.center.x) * t.dir.x + (st.z - t.center.z) * t.dir.z;
    const fx = t.center.x + t.dir.x * du + out.x * t.wid / 2, fz = t.center.z + t.dir.z * du + out.z * t.wid / 2;
    const jb = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 22), termMat);
    jb.position.set(fx + out.x * 11 - t.dir.x * 3, elev + 5, fz + out.z * 11 - t.dir.z * 3);
    jb.rotation.y = -Math.atan2(out.x, -out.z);
    g.add(jb);
  }
  const tw = ap.geo.tower;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4, 6, 60, 12), new THREE.MeshLambertMaterial({ color: 0xd8d8d0 }));
  shaft.position.set(tw.x, elev + 30, tw.z); g.add(shaft);
  const cab = new THREE.Mesh(new THREE.CylinderGeometry(10, 8, 9, 12), new THREE.MeshLambertMaterial({ color: 0x2c4a5c }));
  cab.position.set(tw.x, elev + 64, tw.z); g.add(cab);
  return g;
}

/* OSM 공항: 유도로(네트워크) + 계류장 · 건물 · 탑승교 · 관제탑 */
function buildOsmFacilitiesAll(ap, quality) {
  const g = buildOsmFacilities(ap, quality);
  g.add(buildTaxiways(ap, quality, g.userData.flood));
  return g;
}

/* 도시 건물 (도시마다 인스턴스 1개) */
function buildCities(terrain, quality, list, keep) {
  const g = new THREE.Group();
  const dens = quality === 'low' ? 0.35 : quality === 'medium' ? 0.7 : 1.1;
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const rnd = mulberry(42);
  const m = new THREE.Matrix4(), col = new THREE.Color();
  const lp = [], lc = [];
  const warm = [new THREE.Color(1.0, 0.82, 0.5), new THREE.Color(1.0, 0.95, 0.85), new THREE.Color(1.0, 0.7, 0.35)];
  for (const ct of list) {
    const n = Math.round(Math.min(4000, ct.r * ct.r / 1e6 * 22 * dens));
    if (!Array.from({ length: 25 }, (_, q) => keep(ct.x + (q % 5 - 2) * ct.r * .53, ct.z + ((q / 5 | 0) - 2) * ct.r * .53)).some(Boolean)) continue;
    const inst = new THREE.InstancedMesh(box, mat, n);
    let k = 0;
    for (let i = 0; i < n * 2 && k < n; i++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * ct.r * 1.05;
      const x = ct.x + Math.cos(a) * d, z = ct.z + Math.sin(a) * d;
      if (!keep(x, z)) continue;
      const h0 = terrain.height(x, z);
      if (h0 <= 1 || h0 > 220) continue;
      if (terrain.airportWeight(x, z)) continue;
      const hn = terrain.height(x + 60, z);
      if (Math.abs(hn - h0) > 18) continue;
      const core = 1 - d / (ct.r * 1.05);
      const tall = rnd() < core * 0.5;
      const w = 15 + rnd() * 30, dd = 15 + rnd() * 30;
      const hh = tall ? 30 + rnd() * (ct.r > 9000 ? 120 : 70) : 8 + rnd() * 18;
      m.makeScale(w, hh, dd); m.setPosition(x, h0 - 2, z);
      inst.setMatrixAt(k, m);
      const s = 0.65 + rnd() * 0.35;
      inst.setColorAt(k, col.setRGB(s, s * (0.96 + rnd() * 0.04), s * (0.9 + rnd() * 0.1)));
      k++;
      // 야간 불빛 (건물마다 1~3개)
      for (let q = 0; q < 1 + (tall ? 2 : 0); q++) {
        lp.push(x + (rnd() - 0.5) * 60, h0 + 2 + rnd() * hh * 0.8, z + (rnd() - 0.5) * 60);
        const wc = warm[(rnd() * 3) | 0]; lc.push(wc.r, wc.g, wc.b);
      }
    }
    inst.count = k;
    inst.computeBoundingSphere();
    g.add(inst);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
  lg.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
  const lights = new THREE.Points(lg, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, vertexColors: true, fog: true }));
  lights.frustumCulled = false;
  return { group: g, lights };
}

/* 유도로 포장 · 중심선 · 정지 위치 표지 · 유도로 등 (네트워크에서 생성) */
function buildTaxiways(ap, quality, flood = null) {
  const net = ap.net, elev = ap.geo.elev, og = !!ap.geo.osmGeo;
  const g = new THREE.Group();
  const conc = [], yel = [], red = [], blue = [], shoulder = [], green = [], lane = [];
  const quad = (arr, a, b, w, y) => {
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
    if (L < 0.5) return;
    const nx = -dz / L * w / 2, nz = dx / L * w / 2;
    const p = [[a.x + nx, a.z + nz], [b.x + nx, b.z + nz], [b.x - nx, b.z - nz], [a.x - nx, a.z - nz]];
    for (const k of [0, 2, 1, 0, 3, 2]) arr.push(p[k][0], elev + y, p[k][1]);
  };
  const disc = (arr, c, r, y) => {
    const n = 12;
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      arr.push(c.x, elev + y, c.z, c.x + Math.cos(a1) * r, elev + y, c.z + Math.sin(a1) * r, c.x + Math.cos(a0) * r, elev + y, c.z + Math.sin(a0) * r);
    }
  };
  const trim = (n, other) => {
    if (n.kind !== 'rwy') return n;
    const d = Math.hypot(other.x - n.x, other.z - n.z), t = (n.rwy.W / 2 - 1) / d;
    return { x: n.x + (other.x - n.x) * t, z: n.z + (other.z - n.z) * t };
  };
  // 활주로 안쪽에는 유도로 포장을 그리지 않음 (표지를 덮지 않게): 구간 a→b에서 활주로 밖 부분만
  const inRwy = (p) => ap.geo.runways.some(r => { const dx = p.x - r.A.x, dz = p.z - r.A.z, u = dx * r.dir.x + dz * r.dir.z; return Math.abs(-dx * r.dir.z + dz * r.dir.x) < r.W / 2 - 1 && u > -1 && u < r.L + 1; });
  const outside = (a, b) => {
    const ia = inRwy(a), ib = inRwy(b);
    if (!ia && !ib) return [a, b];
    if (ia && ib) return null;
    let lo = 0, hi = 1;                    // lo = a쪽
    for (let i = 0; i < 12; i++) { const t = (lo + hi) / 2; if (inRwy({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }) === ia) lo = t; else hi = t; }
    const m = { x: a.x + (b.x - a.x) * lo, z: a.z + (b.z - a.z) * lo };
    return ia ? [m, b] : [a, m];
  };
  let gAcc = 0;
  for (const e of net.edges) {
    if (e.dead) continue;
    const A = net.nodes[e.a], B = net.nodes[e.b];
    const a = trim(A, B), b = trim(B, A);
    const o = e.kind === 'stand' ? null : outside(a, b);
    if (o) quad(e.kind === 'apron' && og ? lane : conc, o[0], o[1], e.width || 23, 0.14);   // 계류장 통로는 콘크리트
    if (o && (e.kind === 'twy' || e.kind === 'conn')) quad(shoulder, o[0], o[1], (e.width || 23) + 14, 0.07);     // 갓길 (계류장 · 활주로보다 아래)
    if (e.kind !== 'stand') {              // 중심선 등 (초록, 밤에만) — 30m 간격
      const L = Math.hypot(b.x - a.x, b.z - a.z); gAcc += L;
      while (gAcc >= 30) { gAcc -= 30; const t = 1 - gAcc / L; green.push(a.x + (b.x - a.x) * t, elev + 0.3, a.z + (b.z - a.z) * t); }
    }
    quad(yel, a, b, 0.45, 0.22);
    // 유도로 등 (파랑, 가장자리) — 60m 간격
    if (e.kind !== 'stand' && e.kind !== 'apron') {
      const L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.floor(L / 60);
      const nx = -(b.z - a.z) / L * 12.5, nz = (b.x - a.x) / L * 12.5;
      for (let i = 1; i < n; i++) {
        const t = i / n, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
        blue.push(x + nx, elev + 0.5, z + nz, x - nx, elev + 0.5, z - nz);
      }
    }
  }
  // 교차점 모서리를 둥글게
  for (const n of net.nodes) {
    if (n.kind === 'rwy' || n.kind === 'stand' || inRwy(n)) continue;
    const es = net.adj.get(n.id).filter(e => e.kind !== 'stand');
    if (es.length < 2) continue;
    if (es.length === 2) {          // 꺾인 곳의 바깥쪽 틈만 삼각형으로 메움
      const [p, q] = es.map(e => net.other(e, n.id));
      const la = Math.hypot(n.x - p.x, n.z - p.z) || 1, lb = Math.hypot(q.x - n.x, q.z - n.z) || 1;
      const ax = (n.x - p.x) / la, az = (n.z - p.z) / la, bx = (q.x - n.x) / lb, bz = (q.z - n.z) / lb;
      const c = ax * bx + az * bz, side = Math.sign(ax * bz - az * bx) || 1;       // 오른쪽으로 꺾이면 왼쪽이 바깥
      if (c > 0.9999) continue;
      const wedge = (arr, hw, y) => arr.push(n.x, elev + y, n.z, n.x + az * hw * side, elev + y, n.z - ax * hw * side, n.x + bz * hw * side, elev + y, n.z - bx * hw * side);
      const w = Math.max(...es.map(e => e.width || 23)) / 2, ln = es.every(e => e.kind === 'apron') && og;
      wedge(ln ? lane : conc, w, 0.14);
      if (!ln) wedge(shoulder, w + 7, 0.07);
      if (c > 0.6) continue;
    }
    disc(og && es.every(e => e.kind === 'apron') ? lane : conc, n, es.length > 2 ? 15 : Math.max(...es.map(e => e.width || 23)) / 2, 0.135);
  }
  // 정지 위치 표지 (노란 실선 2 + 점선 2 대신 굵은 띠 2개) · 정지선 등(빨강)
  for (const h of net.holds) {
    const R = net.nodes[h.toward];
    const dx = R.x - h.x, dz = R.z - h.z, L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
    for (const off of [-1.2, 1.2]) {
      const c = { x: h.x + ux * off, z: h.z + uz * off };
      quad(yel, { x: c.x - uz * 11.5, z: c.z + ux * 11.5 }, { x: c.x + uz * 11.5, z: c.z - ux * 11.5 }, 0.6, 0.23);
    }
    for (let k = -2; k <= 2; k++) red.push(h.x - ux * 3 - uz * k * 4.5, elev + 0.45, h.z - uz * 3 + ux * k * 4.5);
  }
  const mesh = (arr, mat, uvSize) => {
    if (!arr.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    if (uvSize) geo.setAttribute('uv', planarUV(arr, ap.geo.pos, ap.geo.runways[0].dir, uvSize));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = quality !== 'low';
    g.add(m);
  };
  const macro = quality === 'low' ? 0 : 0.5;
  mesh(shoulder, pavementMaterial({ color: 0x62635f, map: asphaltTexture(), side: THREE.DoubleSide }, { macro, flood }), ASPHALT_M * 1.3);
  mesh(conc, pavementMaterial({ color: 0x8b8b88, map: asphaltTexture(), side: THREE.DoubleSide }, { macro, flood }), ASPHALT_M);
  mesh(lane, pavementMaterial({ color: 0xb2b1aa, map: concreteTexture(), side: THREE.DoubleSide }, { macro: macro * 0.64, flood }), CONCRETE_M);
  mesh(yel, pavementMaterial({ color: 0xe8c020, side: THREE.DoubleSide }, { macro: 0, flood }));
  const pts = (arr, color, size) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    return new THREE.Points(geo, new THREE.PointsMaterial({ color, size, sizeAttenuation: false, fog: false }));
  };
  g.add(pts(blue, 0x3060ff, 1.6));
  const gl = pts(green, 0x35e06a, 1.5); gl.visible = false; g.add(gl);
  g.userData.setLight = ({ level }) => { gl.visible = level > 0.3; };
  // 정지선 등: 항상 켜 둔 고정 표시 (경로상 활성 정지선은 지상 활주 안내에서 따로 그림)
  const stop = pts(red, 0x801010, 1.4);
  g.add(stop);
  return g;
}
