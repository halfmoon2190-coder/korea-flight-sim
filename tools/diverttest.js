// 목적지 변경 검증:  node tools/diverttest.js [--part i/n]
// 이륙 직후 · 순항 중 · 접근 중에 다른 공항으로 바꾸고, 추천 활주로에 착륙하는지와 연료 예상이 맞는지 확인
import { Aircraft } from '../js/sim/aircraft.js';
import { Autopilot } from '../js/sim/autopilot.js';
import { FlightPlan } from '../js/nav/fms.js';
import { applyReroute } from '../js/nav/reroute.js';
import { runwayOptions, pickRunway, estimate } from '../js/nav/divert.js';
import { AIRPORTS } from '../js/geo/airports.js';
import { FT, NM, DEG } from '../js/sim/atmo.js';
import { fly, koreaWorld } from './testlib.js';

const i0 = process.argv.indexOf('--part'), [part, parts] = (i0 < 0 ? '1/1' : process.argv[i0 + 1]).split('/').map(Number);
const { world, rwyOf } = await koreaWorld(), short = (k) => AIRPORTS.find(a => a.icao === k).short;
const ends = (icao) => AIRPORTS.find(a => a.icao === icao).runways.flatMap(r => [r.le, r.he]).map(n => rwyOf(icao, n));
let failures = 0, n = 0, ms = 0;
const check = (ok, t) => { n++; if (!ok) failures++; console.log(`${ok ? '  ✅' : '  ❌'} ${t}`); };

if (part === 1) {
  // 활주로 추천: 바람이 불면 맞바람 쪽, 김해 18 방향과 짧은 활주로는 추천하지 않음
  const s = { x: 0, z: 0, alt: 6000, track: 180, gs: 220 };
  for (const [icao, from, want] of [['RKPC', 250, '25'], ['RKPC', 70, '07'], ['RKSI', 330, '3'], ['RKSI', 150, '1'], ['RKPK', 180, '36']]) {
    const comp = (e) => ({ head: 15 * Math.cos((from - e.hdg) * DEG), cross: 0 });
    const p = pickRunway(world, s, runwayOptions(world, ends(icao), comp), icao);
    check(p && p.opt.name.startsWith(want), `${short(icao)}, 바람 ${from}° 15kt → 추천 활주로 ${p?.opt.name}`);
  }
}
const A = ['RKSI', 'RKPK', 'RKPC'], DEP = { RKSI: '33L', RKPK: '36L', RKPC: '07' }, cases = [];
for (const d of A) for (const to of A) cases.push(['이륙 직후 1,500ft', d, DEP[d], 3, 1500, to]);
for (const [d, o] of [['RKSI', 'RKPC'], ['RKPC', 'RKPK'], ['RKPK', 'RKSI']]) for (const to of A) if (to !== o) cases.push(['순항 중', d, o, null, 26000, to]);
for (const [d, to] of [['RKPC', 'RKPK'], ['RKPK', 'RKPC'], ['RKSI', 'RKPK'], ['RKPC', 'RKPC']]) cases.push(['접근 중 10NM', d, DEP[d], -10, 3000, to]);
for (let i = part - 1; i < cases.length; i += parts) {
  const [name, from, r, at, alt, to] = cases[i], ac = new Aircraft(world.groundAt); ac.isWater = world.isWater; ac.payload = 13400; ac.fuelInit = 6500;
  let x, z, hdg, home;
  if (at === null) { const a = rwyOf(from, DEP[from]).end.thr, b = rwyOf(r, DEP[r]).end.thr; x = (a.x + b.x) / 2; z = (a.z + b.z) / 2; hdg = (Math.atan2(b.x - a.x, a.z - b.z) / DEG + 360) % 360; home = rwyOf(r, DEP[r]); }
  else { home = rwyOf(from, r); const e = home.end, d = at * NM + (at > 0 ? home.rwy.L : 0); x = e.thr.x + e.dir.x * d; z = e.thr.z + e.dir.z * d; hdg = e.hdg; }
  ac.placeInAir(x, Math.max(alt * FT, world.groundAt(x, z) + 1200 * FT), z, hdg, alt > 10000 ? 280 : alt > 2000 ? 210 : 200, 0, 0, false); ac.ctl.lever = i % 2 ? 0.5 : 0.75;            // 레버를 CL보다 높게 둔 경우도 안내만으로 해결되는지
 
  const ap = new Autopilot(ac); ap.reset();
  ap.plan = new FlightPlan(world, { start: { x, z, alt: ac.pos.y }, end: home.end, destName: from }); ap.app = home; ap.fcu.hdg = Math.round(ac.dispHeading); ap.fcu.alt = Math.round(ac.altFt / 100) * 100;
  const t0 = performance.now(), p = pickRunway(world, { x, z, alt: ac.pos.y - 2.9, track: ac.track, gs: ac.gs }, runwayOptions(world, ends(to)), to); ms = Math.max(ms, performance.now() - t0);
  const pl = p && applyReroute(world, ac, ap, { rwy: p.opt.rwy, end: p.opt.end, icao: to });
  const tag = `${name} (${short(from)}${at === null ? '→' + short(r) : ''}) → ${short(to)}`;
  if (!pl) { check(false, `${tag}: 경로를 만들지 못함`); continue; }
  const est = estimate(pl, ac.mass, ac.fuel), f0 = ac.fuel; ap.toggleAP(); if (!ap.athr) ap.toggleATHR();
  ap.setLat('NAV'); ap.setVert(ap.fcu.alt > ac.altFt + 250 ? 'CLB' : 'ALT*');
  const res = fly({ ac, ap, how: 'button', world, max: 7200 });
  const td = ac.touchdown, l = td && p.opt.rwy.local(ap.app.end, td.pos), used = f0 - ac.fuel, dt = used - est.use;
  const ok = res.ok && l && Math.abs(l.v) < 15 && l.u > 0 && l.u < 1300 && ap.plan.destName === to && (est.nm < 100 || pl.cruiseAlt > 14000 * FT) && res.low > 700 && dt < 0.15 * est.use + 150 && Math.abs(res.time / 60 - est.min) < 6;
  check(ok, `${tag} ${ap.app.end.name}: ${ac.crashed || (l ? `${Math.round(res.time / 60)}분(예상 ${est.min}), ${Math.round(est.nm)}NM, 순항 ${Math.round(pl.cruiseAlt / FT)}ft, 연료 ${Math.round(used)}kg(예상 ${est.use})` : '착륙 못함')}, 땅과 최소 ${Math.round(res.low)}ft${res.ga ? `, 복행 ${res.ga}` : ''}`);
  if (!ok) console.log(res.log.slice(-8).join('\n'));
}
console.log(`활주로 추천 계산 최대 ${ms.toFixed(0)}ms`);
console.log(failures ? `❌ 실패 ${failures}/${n}건` : `✅ 목적지 변경 검증 통과 (${n}건)`);
process.exit(failures ? 1 : 0);
