// 새 경로 만들기 검증:  node tools/reroutetest.js [-v] [--part i/n] [--n 횟수]
// 실제 지형에서 무작위 위치 · 고도 · 방향으로 자유 비행하던 초보자가 안내(새 경로로 가기)만 따라 착륙할 수 있는지 확인
import { Aircraft } from '../js/sim/aircraft.js';
import { Autopilot } from '../js/sim/autopilot.js';
import { FlightPlan } from '../js/nav/fms.js';
import { AIRPORTS } from '../js/geo/airports.js';
import { FT, NM, DEG } from '../js/sim/atmo.js';
import { glideBlocked } from '../js/nav/reroute.js';
import { fly, koreaWorld } from './testlib.js';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; };
const [part, parts] = arg('--part', '1/1').split('/').map(Number), N = +arg('--n', 24);
let failures = 0, seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const { world, rwyOf } = await koreaWorld();
const ENDS = [['RKPC', '07'], ['RKPC', '25'], ['RKPK', '36L'], ['RKPK', '18R'], ['RKSI', '33L'], ['RKSI', '15R']];
/** 고정 사례: [이름, 공항 번호, 활주로 기준 앞쪽(-)/너머(+) NM, 옆 NM, 고도, 진행 방향(활주로 기준)] */
const FIXED = [['활주로 위를 높이 지나침', 0, 3, 0, 28000, 0], ['활주로를 멀리 지나침', 0, 60, 5, 28000, 0], ['공항 바로 위 5,000ft', 2, 0, 1, 5000, 90], ['접근 지점에서 반대로', 4, -12, 0, 4000, 180],
  ['순항 고도로 20NM 앞', 0, -20, 0, 28000, 0], ['김해 북쪽 산 위', 3, -25, 8, 7000, 200], ['한라산 옆 낮은 고도', 1, -8, -9, 7500, 30], ['인천에서 95NM 옆', 5, 60, 95, 28000, 90], ['제주에서 90NM 옆', 0, -40, -90, 28000, 90]];
const cases = [...FIXED];
for (let i = 0; i < N; i++) cases.push([`무작위 ${i + 1}`, i % 6, (rnd() - 0.6) * 160, (rnd() - 0.5) * 140, 4000 + Math.floor(rnd() * 25) * 1000, Math.floor(rnd() * 360)]);
let n = 0, ms = 0;
if (part === 1) { const b = []; for (const a of AIRPORTS) for (const r of a.runways) for (const e of [r.le, r.he]) if (glideBlocked(world, rwyOf(a.icao, e).end)) b.push(a.icao + ' ' + e); const ok = b.join() === 'RKPK 18L,RKPK 18R'; if (!ok) failures++; console.log(`${ok ? '  ✅' : '  ❌'} 산에 막힌 활주로: ${b.join(', ')}`); }
for (let i = part - 1; i < cases.length; i += parts) {
  const [name, k, u, v, alt, dir] = cases[i], [icao, rn] = ENDS[k], dst = rwyOf(icao, rn), e = dst.end;
  const x = e.thr.x + e.dir.x * u * NM - e.dir.z * v * NM, z = e.thr.z + e.dir.z * u * NM + e.dir.x * v * NM, B = world.bounds;
  const tag = `${name}: ${icao} ${rn}, 앞뒤 ${u.toFixed(0)} 옆 ${v.toFixed(0)}NM, ${alt}ft, 방향 ${dir}`;
  let top = 0; for (let a = 0; a < 360; a += 30) for (const d of [0, 2, 4, 6]) top = Math.max(top, world.groundAt(x + Math.sin(a * DEG) * d * NM, z - Math.cos(a * DEG) * d * NM));
  if (x < B.x0 + 15e3 || x > B.x1 - 15e3 || z < B.z0 + 15e3 || z > B.z1 - 15e3 || top + 1200 * FT > alt * FT) { console.log(`  · 건너뜀 (지도 밖이거나 산보다 낮은 시작점) ${tag}`); continue; }
  const ac = new Aircraft(world.groundAt); ac.isWater = world.isWater; ac.payload = 13400; ac.fuelInit = 9000;
  ac.placeInAir(x, alt * FT, z, (e.hdg + dir) % 360, alt > 10000 ? 285 : 240, 0, 0, false); ac.ctl.lever = 0.5;
  const ap = new Autopilot(ac); ap.reset();
  // 원래 계획: 150NM 앞에서 오는 길 (이미 벗어난 상태)
  ap.plan = new FlightPlan(world, { start: { x: e.thr.x - e.dir.x * 150 * NM, z: e.thr.z - e.dir.z * 150 * NM, alt: 24000 * FT }, end: e, destName: icao, cruiseAlt: 24000 * FT });
  ap.app = dst; ap.fcu.hdg = Math.round(ac.dispHeading); ap.fcu.alt = Math.round(ac.altFt / 100) * 100;
  // 안내 창에 '새 경로로 가기'가 안 나오는 자리(경로 근처)에서도 Y 키로 만들 수 있으므로 먼저 누름
  const res = fly({ ac, ap, how: 'button', world, max: 6600, first: 'reroute' });
  n++; ms = Math.max(ms, res.rrMs);
  const td = ac.touchdown, l = td && dst.rwy.local(ap.app.end, td.pos), ok = res.ok && l && Math.abs(l.v) < 15 && l.u > 0 && l.u < 1300 && Math.abs(td.fpm) < 600 && !res.rrFail && res.low > 500;
  console.log(`${ok ? '  ✅' : '  ❌'} ${tag} → ${ac.crashed || (l ? `${Math.round(res.time / 60)}분, 접지 ${Math.round(Math.abs(td.fpm))}fpm 옆 ${l.v.toFixed(0)}m` : '착륙 못함')}, ${ap.app.end.name === rn ? '' : `활주로 ${ap.app.end.name}로 변경, `}새 경로 ${res.rr}회${res.rrFail ? ` (실패 ${res.rrFail})` : ''}, 땅과 최소 ${Math.round(res.low)}ft${res.ga ? `, 복행 ${res.ga}` : ''}`);
  if (!ok) { failures++; console.log(res.log.slice(-10).map(s => '     ' + s).join('\n')); }
}
// 안내가 스스로 권하는지 / 정상 비행에서는 권하지 않는지
const FLIGHTS = [['인천 → 제주 정상 비행', 'RKSI', '33L', 'RKPC', '07', 0], ['제주 → 김해 정상 비행', 'RKPC', '25', 'RKPK', '36L', 0], ['김해 → 인천 정상 비행', 'RKPK', '36L', 'RKSI', '15R', 0],
  ['제주 → 김해 18R (앞에 산)', 'RKPC', '07', 'RKPK', '18R', 0], ['인천 → 제주, 순항 중 14분 동안 옆으로 자유 비행', 'RKSI', '33L', 'RKPC', '07', 14, 80], ['인천 → 제주, 순항 고도로 목적지를 지나침', 'RKSI', '33L', 'RKPC', '07', 22, 0]];
for (let i = part - 1; i < FLIGHTS.length; i += parts) {
  const [name, d, dr, a, ar, free, turn] = FLIGHTS[i], dep = rwyOf(d, dr), dst = rwyOf(a, ar), e = dst.end, ac = new Aircraft(world.groundAt); ac.isWater = world.isWater; ac.payload = 13400; ac.fuelInit = 9000;
  const ap = new Autopilot(ac); ap.reset(); e.blocked = glideBlocked(world, e);
  const p = dep.end.thr.clone().addScaledVector(dep.end.dir, 70); ac.placeOnGround(p.x, p.z, dep.end.hdg);
  ap.plan = new FlightPlan(world, { start: { x: p.x, z: p.z, alt: p.y }, depEnd: dep.end, end: e, destName: a }); ap.app = dst; ap.fcu.alt = Math.round(ap.plan.cruiseAlt / FT / 100) * 100;
  const steps = [];
  let freeT = null;
  const res = fly({ ac, ap, how: 'button', world, max: 9000, onStep: (s) => steps.push(s.id), hold: (t) => {
    if (!free || ac.wow || ac.altFt < 20000 && freeT === null) return false;
    if (freeT === null) { freeT = t; ap.disconnect(); ap.athr = true; }
    if (t - freeT > free * 60) return false;
    const want = ap.plan.wps[1].crs + turn, err = ((want - ac.track + 540) % 360) - 180;        // 방향을 정해 두고 자유 비행 (사용자 조종)
    return { roll: Math.max(-0.5, Math.min(0.5, ((Math.max(-20, Math.min(20, err * 1.5))) - ac.bank) * 0.05)) };
  } });
  n++;
  const offers = steps.filter(q => q.startsWith('route_')), want = free ? offers.length > 0 : e.blocked ? offers.join() === 'route_blocked' : offers.length === 0;
  const td = ac.touchdown, l = td && dst.rwy.local(ap.app.end, td.pos), ok = res.ok && want && l && Math.abs(l.v) < 15 && l.u > 0 && l.u < 1300;
  if (!ok) { failures++; console.log(res.log.slice(-12).join('\n')); }
  console.log(`${ok ? '  ✅' : '  ❌'} ${name} → ${ac.crashed || (l ? `${ap.app.end.name} 착륙, ${Math.round(res.time / 60)}분` : '착륙 못함')}, 새 경로 권유: ${offers.join(', ') || '없음'}`);
}
console.log(`경로 계산 최대 ${ms.toFixed(0)}ms`);
console.log(failures ? `❌ 실패 ${failures}/${n}건` : `✅ 새 경로 검증 통과 (${n}건)`);
process.exit(failures ? 1 : 0);
