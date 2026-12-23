// 초보자 안내 검증:  node tools/coachtest.js [-v]
// 안내 문구에 나온 키만 누르는 가상의 초보자(반응 시간 포함)가 이륙 · 비행 · 착륙을 끝낼 수 있는지 확인
import { Vector3 } from '../vendor/three.module.min.js';
import { Aircraft } from '../js/sim/aircraft.js';
import { AC } from '../js/sim/a320.js';
import { Autopilot } from '../js/sim/autopilot.js';
import { FlightPlan } from '../js/nav/fms.js';
import { SCENARIOS } from '../js/scenarios.js';
import { KT, FT, NM, DEG } from '../js/sim/atmo.js';
import { makeRunway, fly } from './testlib.js';

const DT = 1 / 120, V = process.argv.includes('-v');
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail !== undefined ? ' — ' + detail : ''}`); if (!ok) failures++; };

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
  if (!o.route && [...res.ids].some(k => k.startsWith('route_'))) check(name + ': 새 경로를 잘못 권함', false, [...res.ids].filter(k => k.startsWith('route_')).join());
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
  // 215초면 3,000 ft로 활주로를 지나친 뒤이므로 새 경로를 권하는 것이 맞음
  const past = idle === 215, nm = `${idle}초 동안 아무것도 안 함 (${how === 'keys' ? '키' : '버튼'})`;
  report(nm, ac, res, { route: past });
  if (past) check(nm + ': 지나친 뒤 새 경로 권유', [...res.ids].includes('route_past'));
}

console.log(failures ? `\n❌ 실패 ${failures}건` : '\n✅ 초보자 안내 검증 통과');
process.exit(failures ? 1 : 0);
