// 초보자 안내 검증:  node tools/coachtest.js [-v]
// 안내 문구에 나온 키만 누르는 가상의 초보자(반응 시간 포함)가 이륙 · 비행 · 착륙을 끝낼 수 있는지 확인
import fs from 'fs';
import path from 'path';
import { Vector3 } from '../vendor/three.module.min.js';
import { Aircraft } from '../js/sim/aircraft.js';
import { AC } from '../js/sim/a320.js';
import { Autopilot } from '../js/sim/autopilot.js';
import { FlightPlan } from '../js/nav/fms.js';
import { Coach } from '../js/ops/coach.js';
import { SCENARIOS } from '../js/scenarios.js';
import { KT, FT, NM, DEG } from '../js/sim/atmo.js';

const DT = 1 / 120, V = process.argv.includes('-v');
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail !== undefined ? ' — ' + detail : ''}`); if (!ok) failures++; };

function makeRunway({ x, z, hdg, length, width, names, elev = 0 }) {
  const h = hdg * DEG, dir = new Vector3(Math.sin(h), 0, -Math.cos(h)), c = new Vector3(x, elev, z);
  const thrA = c.clone().addScaledVector(dir, -length / 2), thrB = c.clone().addScaledVector(dir, length / 2);
  return { L: length, W: width, center: c, dir,
    ends: [{ name: names[0], thr: thrA, dir: dir.clone(), hdg }, { name: names[1], thr: thrB, dir: dir.clone().negate(), hdg: (hdg + 180) % 360 }],
    local(end, pos) { const d = new Vector3().subVectors(pos, end.thr); return { u: d.x * end.dir.x + d.z * end.dir.z, v: -d.x * end.dir.z + d.z * end.dir.x }; } };
}

/** 화면의 버튼 · 키와 같은 동작 (main.js handleAction / fcuAction 축약) */
function api(ac, ap) {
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
      else if (a !== 'timeUp') throw new Error('알 수 없는 동작 ' + a);
    },
    fcu(a) { ({ ap: () => ap.toggleAP(), athr: () => ap.toggleATHR(), appr: () => ap.armAppr(), fd: () => { ap.fd = !ap.fd; }, hdgPush: () => ap.pushHdg(), altPush: () => ap.pushAlt() })[a](); },
  };
  return A;
}
const KEY = { G: 'gear', K: 'autobrake', T: 'reverse', N: 'parking', 1: 'thrIdle', 2: 'thrCl', 4: 'thrToga', 'Shift+/': 'spoilerArm', '/': 'spoiler' };
const FCU = { A: 'ap', 'Shift+A': 'athr', 'Shift+L': 'appr', D: 'fd', 'HDG 누름': 'hdgPush', 'ALT 누름': 'altPush' };
const ramp = (cur, t, up, rel) => t === 0 ? Math.sign(cur) * Math.max(0, Math.abs(cur) - rel * DT) : Math.max(-1, Math.min(1, cur + Math.sign(t) * (cur * t < 0 ? rel : up) * DT));

/** 가상의 초보자. how 'keys': 안내에 적힌 키를 누름, 'button': 안내 창의 [대신 하기] 버튼 */
function fly({ ac, ap, how, skip = [], alt = false, react = 0.6, wind = null, idle = 0, max = 3600, onStep }) {
  const coach = new Coach(), A = api(ac, ap), c = ac.ctl, taxi = { active: false, stage: null };
  for (const s of skip) coach.skipped.add(s);
  let sp = ac.speeds(), flown = !ac.wow, p = 0, r = 0, held = new Set(), seen = '', seenT = 0, pressAt = 0, flySeen = '', flyT = 0, flyOn = null, out = null, stopT = 0, ga = 0;
  const vapp = sp.vapp, log = [], ids = new Set();
  ap.speeds = sp;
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
      if (t < idle) { seenT = flyT = t; flyOn = null; } else if (t - seenT >= rt) {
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
    c.pitch = p; c.roll = r; c.gndSteer = r; c.rudder = 0;
    if (!c.rev) c.lever = Math.max(0, Math.min(1, c.lever + (held.has('W') ? 0.35 : held.has('S') ? -0.45 : 0) * DT));
    c.brake = held.has('B') ? Math.min(1, c.brake + 2.5 * DT) : 0;
    ap.update(DT); ac.step(DT);
    while (ap.events.length) if (ap.events.shift() === 'go_around') { ga++; ap.plan = new FlightPlan(flat, { start: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9 }, end: ap.app.end, cruiseAlt: ap.fcu.alt * FT }); }
    if (ac.crashed) break;
    if (flown && ac.wow && ac.gs < 1 * KT) { if ((stopT += DT) > 2) break; } else stopT = 0;
  }
  return { log, ids, ok: !ac.crashed && ac.wow && ac.gs < 2 * KT, time: ac.time, ga };
}

const rwy = makeRunway({ x: 0, z: 0, hdg: 330, length: 3750, width: 60, names: ['33L', '15R'] });
const flat = { groundAt: () => 0 };
function practice(id) {
  const ac = new Aircraft(flat.groundAt); ac.payload = 13400; ac.fuelInit = 8000;
  const ap = new Autopilot(ac), sp = ac.speeds(AC.oew + ac.payload + ac.fuelInit), e = rwy.ends[0];
  SCENARIOS.find(s => s.id === id).setup(ac, rwy, sp);
  ap.reset(); ap.plan = new FlightPlan(flat, { start: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9 }, depEnd: id === 'takeoff' ? e : null, end: e, destName: 'TRNG', cruiseAlt: 3000 * FT });
  ap.app = { rwy, end: e }; ap.fcu.hdg = Math.round(ac.dispHeading); ap.fcu.spd = Math.round(Math.max(ac.ias, 160)); ap.fcu.alt = Math.round((ac.wow ? ap.plan.cruiseAlt / FT : ac.altFt) / 100) * 100;
  return { ac, ap };
}
const land = (ac, end, rw) => { const td = ac.touchdown; if (!td) return null; const l = rw.local(end, td.pos); return { fpm: Math.round(Math.abs(td.fpm)), u: Math.round(l.u), v: +l.v.toFixed(1) }; };
function report(name, ac, res, o = {}) {
  const l = land(ac, o.end || rwy.ends[0], o.rwy || rwy);
  check(name, res.ok && l && l.fpm < (o.fpm || 600) && Math.abs(l.v) < (o.v || 15) && l.u > 0 && l.u < 1300 && !ac.tailStrike, ac.crashed || (l ? `접지 ${l.fpm}fpm, 시단에서 ${l.u}m, 중심선에서 ${l.v}m, ${Math.round(res.time / 60)}분${res.ga ? `, 복행 ${res.ga}회` : ''}` : '착륙하지 못함: ' + res.log.at(-1)));
  if (!res.ok && !V) console.log(res.log.slice(-8).map(s => '     ' + s).join('\n'));
}

console.log('\n=== 1. 이륙부터 착륙까지: 안내대로 (연습 공항) ===');
for (const how of ['keys', 'button']) {
  const { ac, ap } = practice('takeoff'); let rot = null;
  const res = fly({ ac, ap, how, onStep: (s, a) => { if (s.id === 'rotate' && rot === null) rot = a.ias; } });
  report(`이륙 → 자동비행 → 자동착륙 (${how === 'keys' ? '키 누르기' : '안내 창 버튼'})`, ac, res);
  const vr = ac.speeds().vr;
  if (how === 'keys') {
    check('기수 올리기 신호가 VR에서 나옴', rot !== null && Math.abs(rot - 137) < 5, `${Math.round(rot)}kt`);
    const need = ['toAb', 'unpark', 'toga', 'roll', 'ready', 'rotate', 'gearUp', 'ap', 'thrCl', 'flapUp0', 'appr', 'flapDn1', 'flapDn2', 'gearDn', 'flapDn3', 'flapDn4', 'autoland', 'rev', 'revOff', 'stopped'];
    const miss = need.filter(k => !res.ids.has(k));
    check('빠진 안내 없음 (이륙 준비 ~ 정지)', !miss.length, miss.length ? miss.join(', ') : `${need.length}단계`);
  }
}
console.log('\n=== 2. 직접 조종 착륙: 방향 안내만 보고 ===');
const wind = new Vector3(3, 0, 2);
for (const [id, react, w, hard] of [['final4', 0.4], ['final4', 0.6], ['final4', 0.9], ['final4', 0.6, wind], ['final12', 0.6], ['final12', 0.9, wind], ['final4', 0.6, null, true], ['final12', 0.6, null, true]]) {
  const { ac, ap } = practice(id);
  const res = fly({ ac, ap, how: 'keys', skip: ['appr', 'ap', 'ap2', ...(hard ? ['athrMan'] : [])], react, wind: w });
  report(`${id === 'final4' ? '4NM' : '12NM'} 접근, 반응 ${react}초${w ? ', 바람 7kt' : ''}${hard ? ', 추력도 직접' : ''}`, ac, res, { fpm: 600, v: 20 });
}
console.log('\n=== 3. [자동착륙에 맡기기] ===');
for (const id of ['final4', 'final12']) { const { ac, ap } = practice(id); report(id, ac, fly({ ac, ap, how: 'button', alt: true })); }
console.log('\n=== 4. 자유 비행 · 장주에서 안내대로 착륙 ===');
for (const id of ['free', 'circuit']) { const { ac, ap } = practice(id); report(id, ac, fly({ ac, ap, how: 'button' })); }
console.log('\n=== 5. 한참 안내를 안 따르다 활주로 가까이에서 시작 (너무 높음 → 복행) ===');
for (const [idle, how] of [[150, 'button'], [190, 'button'], [215, 'button'], [190, 'keys']]) {
  const { ac, ap } = practice('final12'), res = fly({ ac, ap, how, idle });
  report(`${idle}초 동안 아무것도 안 함 (${how === 'keys' ? '키' : '버튼'})`, ac, res);
}

console.log(failures ? `\n❌ 실패 ${failures}건` : '\n✅ 초보자 안내 검증 통과');
process.exit(failures ? 1 : 0);
