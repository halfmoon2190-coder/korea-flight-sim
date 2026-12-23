// 시험 공용: 활주로 · 가상의 초보자(안내에 나온 키만 누름) · 실제 지형
import fs from 'fs';
import path from 'path';
import { Vector3 } from '../vendor/three.module.min.js';
import { AC } from '../js/sim/a320.js';
import { FlightPlan } from '../js/nav/fms.js';
import { applyReroute } from '../js/nav/reroute.js';
import { Coach } from '../js/ops/coach.js';
import { KT, FT, DEG } from '../js/sim/atmo.js';

const DT = 1 / 120, V = process.argv.includes('-v');

export function makeRunway({ x, z, hdg, length, width, names, elev = 0 }) {
  const h = hdg * DEG, dir = new Vector3(Math.sin(h), 0, -Math.cos(h)), c = new Vector3(x, elev, z);
  const thrA = c.clone().addScaledVector(dir, -length / 2), thrB = c.clone().addScaledVector(dir, length / 2);
  return { L: length, W: width, center: c, dir,
    ends: [{ name: names[0], thr: thrA, dir: dir.clone(), hdg }, { name: names[1], thr: thrB, dir: dir.clone().negate(), hdg: (hdg + 180) % 360 }],
    local(end, pos) { const d = new Vector3().subVectors(pos, end.thr); return { u: d.x * end.dir.x + d.z * end.dir.z, v: -d.x * end.dir.z + d.z * end.dir.x }; } };
}

/** 화면의 버튼 · 키와 같은 동작 (main.js handleAction / fcuAction 축약) */
function api(ac, ap, world) {
  const c = ac.ctl;
  const A = {
    setFlap(n) { const from = c.flapLever; c.flapLever = Math.max(0, Math.min(4, n)); if (c.flapLever === 1 && from !== 1) ac.is1F = ac.wow || (from >= 2 && ac.ias < 210); },
    act(a) {
      if (a === 'gear') { if (!(ac.wow && c.gearDown)) c.gearDown = !c.gearDown; }
      else if (a === 'spoilerArm') c.sbArmed = !c.sbArmed; else if (a === 'parking') c.parking = !c.parking;
      else if (a === 'spoiler') c.sbLever = c.sbLever >= 1 ? 0 : c.sbLever >= 0.5 ? 1 : 0.5;
      else if (a === 'reverse') { if (ac.wow) { c.rev = !c.rev; c.revAmt = c.rev ? 0.8 : 0; if (c.rev) c.lever = 0; } }
      else if (a === 'autobrake') c.autobrake = (c.autobrake + 1) % 4;
      else if (a.startsWith('thr')) { c.rev = false; c.lever = { thrIdle: 0, thrCl: AC.detents.CL, thrMct: AC.detents.MCT, thrToga: 1 }[a]; }
      else if (a === 'reroute') { const t = performance.now(), pl = applyReroute(world, ac, ap); A.rr = (A.rr || 0) + 1; A.rrMs = Math.max(A.rrMs || 0, performance.now() - t); if (!pl) A.rrFail = (A.rrFail || 0) + 1; }
      else if (a !== 'timeUp') throw new Error('알 수 없는 동작 ' + a);
    },
    fcu(a) { ({ ap: () => ap.toggleAP(), athr: () => ap.toggleATHR(), appr: () => ap.armAppr(), fd: () => { ap.fd = !ap.fd; }, hdgPush: () => ap.pushHdg(), altPush: () => ap.pushAlt() })[a](); },
  };
  return A;
}
const KEY = { Y: 'reroute', G: 'gear', K: 'autobrake', T: 'reverse', N: 'parking', 1: 'thrIdle', 2: 'thrCl', 4: 'thrToga', 'Shift+/': 'spoilerArm', '/': 'spoiler' };
const FCU = { A: 'ap', 'Shift+A': 'athr', 'Shift+L': 'appr', D: 'fd', 'HDG 누름': 'hdgPush', 'ALT 누름': 'altPush' };
const ramp = (cur, t, up, rel) => t === 0 ? Math.sign(cur) * Math.max(0, Math.abs(cur) - rel * DT) : Math.max(-1, Math.min(1, cur + Math.sign(t) * (cur * t < 0 ? rel : up) * DT));

/** 가상의 초보자. how 'keys': 안내에 적힌 키를 누름, 'button': 안내 창의 [대신 하기] 버튼 */
export function fly({ ac, ap, how, world = { groundAt: () => 0 }, skip = [], alt = false, react = 0.6, wind = null, idle = 0, first = null, hold = null, max = 3600, onStep }) {
  const coach = new Coach(), A = api(ac, ap, world), c = ac.ctl, taxi = { active: false, stage: null };
  for (const s of skip) coach.skipped.add(s);
  let sp = ac.speeds(), flown = !ac.wow, p = 0, r = 0, held = new Set(), seen = '', seenT = 0, pressAt = 0, flySeen = '', flyT = 0, flyOn = null, out = null, stopT = 0, ga = 0;
  const vapp = sp.vapp, log = [], ids = new Set();
  ap.speeds = sp;
  if (first) { A.act(first); if (!ap.ap) A.fcu('ap'); A.act('thrCl'); if (!ap.athr) A.fcu('athr'); }
  let free = false, low = 9e9;                 // 최종 접근 전까지 땅과의 최소 여유(ft)
  for (let i = 0; i < max / DT; i++) {
    const t = i * DT;
    if (wind) ac.wind = wind;
    if (i % 240 === 0) { sp = ac.speeds(); sp.vapp = vapp; ap.speeds = sp; }
    if (!ac.wow) flown = true;
    if (i % 6 === 0) {
      const w = ac.warnings();
      out = coach.update(6 * DT, { ac, ap, sp, taxi, flown, warnings: w, atcWait: false, ff: { scale: 1, auto: false, allowed: false } });
      const s = out.step;
      if (s.id !== seen) {
        seen = s.id; seenT = t; pressAt = 0; ids.add(s.id); log.push(`${t.toFixed(0).padStart(5)}s ${Math.round(ac.altFt).toString().padStart(6)}ft ${Math.round(ac.ias)}kt [${s.tone}] ${s.title}`); if (V) console.log('   ' + log.at(-1));
        onStep?.(s, ac);
      }
      // 안내를 읽고 반응하는 시간
      const rt = s.tone === 'now' || s.tone === 'warn' ? react : 2;
      held = new Set();
      free = hold ? hold(t) : false;
      if (t < idle || free) { seenT = flyT = t; flyOn = null; } else if (t - seenT >= rt) {
        if (alt && s.alt) { s.alt.run(A); alt = false; }
        else if (s.tone === 'do' && s.run && how === 'button') { if (t >= pressAt) { s.run(A); pressAt = t + 2; } }
        else if (s.tone !== 'wait' || s.id === 'slow') for (const [k] of s.keys) {
          if ('↑↓'.includes(k) && s.id === 'wSINK') { if ((t - seenT) % 0.8 < 0.3) held.add(k); } else if ('↑↓←→WSB'.includes(k)) held.add(k);
          else if (t >= pressAt) {
            for (let n = 0; n < (s.times || 1); n++) { if (k === 'F') A.setFlap(c.flapLever + 1); else if (k === 'R') A.setFlap(c.flapLever - 1); else if (KEY[k]) A.act(KEY[k]); else if (FCU[k]) A.fcu(FCU[k]); else s.run?.(A); }
          }
        }
        if (t >= pressAt && how === 'keys') pressAt = t + 2;
      }
      if (s.tone === 'now' || s.tone === 'warn') flyOn = null;
      // 조종 방향 안내를 따라 누르고 떼기
      const f = out.fly, fk = f && !f.ok ? f.id : '';
      if (fk !== flySeen) { flySeen = fk; flyT = t; }
      if (t - flyT >= react * 0.6) flyOn = f && !f.ok && (!f.tap || (t - flyT) % 0.8 < 0.3) ? f.keys.map(k => k[0]) : null;      // '톡톡': 0.3초 누르고 0.5초 쉼
      if (flyOn) for (const k of flyOn) held.add(k);
    }
    if (V && i % 360 === 0 && out.step.id !== 'cruise' && !ap.ap) console.log(`        t${t.toFixed(0)} alt ${Math.round(ac.altFt)} ias ${Math.round(ac.ias)} fpa ${ac.fpa.toFixed(1)} bank ${ac.bank.toFixed(0)} gs ${ap.loc?.gsDev.toFixed(2)} v ${ap.loc?.v.toFixed(0)} lev ${c.lever.toFixed(2)} | ${out.fly?.text || '-'} [${[...held]}]`);
    p = ramp(p, held.has('↓') ? 1 : held.has('↑') ? -1 : 0, 1.45, 4); r = ramp(r, held.has('→') ? 1 : held.has('←') ? -1 : 0, 2.1, 5);
    c.pitch = p; c.roll = free ? free.roll : r; c.gndSteer = r; c.rudder = 0;
    if (!c.rev) c.lever = Math.max(0, Math.min(1, c.lever + (held.has('W') ? 0.35 : held.has('S') ? -0.45 : 0) * DT));
    c.brake = held.has('B') ? Math.min(1, c.brake + 2.5 * DT) : 0;
    ap.update(DT); ac.step(DT);
    while (ap.events.length) if (ap.events.shift() === 'go_around') { ga++; ap.plan = new FlightPlan(world, { start: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9 }, end: ap.app.end, cruiseAlt: ap.fcu.alt * FT }); }
    if (ac.crashed) break;
    if (i % 60 === 0 && !ac.wow && ap.lastGuide?.toRwy > 9.5 * 1852) low = Math.min(low, ac.raFt);
    if (flown && ac.wow && ac.gs < 1 * KT) { if ((stopT += DT) > 2) break; } else stopT = 0;
  }
  return { log, ids, ok: !ac.crashed && ac.wow && ac.gs < 2 * KT, time: ac.time, ga, rr: A.rr || 0, rrMs: A.rrMs || 0, rrFail: A.rrFail || 0, low };
}


/** 실제 지형과 공항 (브라우저 없이): { world, rwyOf(icao, 활주로) } */
export async function koreaWorld() {
  const { PNG } = await import('pngjs');
  const { Terrain } = await import('../js/world/terrain.js');
  const { AIRPORTS } = await import('../js/geo/airports.js');
  const { toWorld } = await import('../js/geo/proj.js');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'data/terrain/meta.json')));
  const grids = meta.grids.map(g => {
    const png = PNG.sync.read(fs.readFileSync(path.join(root, 'data/terrain', g.file)));
    const data = new Float32Array(png.width * png.height);
    for (let i = 0; i < data.length; i++) data[i] = (png.data[i * 4] * 256 + png.data[i * 4 + 1]) / meta.scale - meta.offset;
    return { ...g, data };
  });
  const aps = AIRPORTS.map(a => {
    const elev = a.elevFt * FT;
    const runways = a.runways.map(r => {
      const A = toWorld(...r.a), B = toWorld(...r.b), L = Math.hypot(B.x - A.x, B.z - A.z);
      const dir = { x: (B.x - A.x) / L, z: (B.z - A.z) / L };
      return { ...r, A, B, dir, center: { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 }, hdg: (Math.atan2(dir.x, -dir.z) / DEG + 360) % 360, L: r.lenFt * FT, W: r.widFt * FT };
    });
    const terminals = a.terminals.map(t => { const r = runways.find(x => x.le === t.ref); const rt = { x: -r.dir.z, z: r.dir.x }; return { ...t, center: { x: r.center.x + r.dir.x * t.u + rt.x * t.v, z: r.center.z + r.dir.z * t.u + rt.z * t.v }, dir: r.dir, rt }; });
    return { ...a, geo: { elev, runways, terminals } };
  });
  const terrain = new Terrain({ grids }, aps);
  const world = { groundAt: (x, z) => terrain.groundAt(x, z), bounds: terrain.bounds, isWater: (x, z) => terrain.isWater(x, z) };
  const rwyOf = (icao, name) => {
    const a = aps.find(x => x.icao === icao);
    for (const r of a.geo.runways) {
      const o = makeRunway({ x: r.center.x, z: r.center.z, hdg: r.hdg, length: r.L, width: r.W, names: [r.le, r.he], elev: a.geo.elev });
      for (const e of o.ends) if (e.name === name) return { rwy: o, end: e };
    }
  };
  return { world, rwyOf };
}
