// 목적지 변경: 공항별로 알맞은 활주로 · 거리 · 시간 · 남는 연료를 계산 (그래픽 없음)
import { makeReroute, glideBlocked } from './reroute.js';
import { FlightPlan } from './fms.js';
import { tripFuel, tripTime, finalReserve } from '../sim/perf.js';
import { NM } from '../sim/atmo.js';

const MIN_LEN = 2200;                         // 이보다 짧은 활주로(제주 13/31)는 추천하지 않음

/** 활주로 끝마다 { rwy, end, name, blocked, short, head, cross }  comp(end) → { head, cross } 바람 성분(kt) */
export function runwayOptions(world, list, comp = () => ({ head: 0, cross: 0 })) {
  return list.map(({ rwy, end }) => ({ rwy, end, name: end.name, blocked: glideBlocked(world, end), short: rwy.L < MIN_LEN, ...comp(end) }));
}

/** 지금 상태(s: makeReroute와 같음, ground: { depEnd })에서 그 활주로까지의 경로. 없으면 null */
export function planTo(world, s, opt, icao, ground = null) {
  if (ground) return new FlightPlan(world, { start: { x: s.x, z: s.z, alt: s.alt }, depEnd: ground.depEnd, end: opt.end, destName: icao });
  return makeReroute(world, s, opt.end, { destName: icao });
}

/** 거리 · 시간 · 연료 예상  { nm, min, fuelLeft, level: ok | low | no } */
export function estimate(plan, mass, fuel, extra = 0) {
  // 연료표는 이륙부터의 값이므로 이미 올라와 있는 높이만큼(26,000 ft에서 약 480 kg) 뺌
  const nm = plan.totalToRwy / NM, use = Math.round(Math.max(150, tripFuel(nm, mass) - 480 * Math.min(1, plan.startAlt / 7925)) / 10) * 10 + extra, fuelLeft = Math.round((fuel - use) / 10) * 10, reserve = finalReserve(mass - use);
  return { nm, min: Math.round(plan.sec ? plan.sec / 60 : tripTime(nm)), use, fuelLeft, reserve, level: fuelLeft < 0 ? 'no' : fuelLeft < reserve ? 'low' : 'ok' };
}

/** 추천 활주로: 앞산에 막히거나 짧은 곳은 빼고, 맞바람 쪽에서 가장 가까운 경로 → { opt, plan } 또는 null */
export function pickRunway(world, s, options, icao, ground = null) {
  let c = options.filter(o => !o.blocked && !o.short); if (!c.length) c = options.filter(o => !o.blocked);
  const best = Math.max(...c.map(o => o.head)), seen = [];
  c = c.filter(o => o.head >= Math.min(best - 2, Math.max(0, best - 5)) - 1e-6 || best < 3 && o.head > -3);
  for (const opt of c) { const plan = planTo(world, s, opt, icao, ground); if (plan) seen.push({ opt, plan }); }
  return seen.sort((a, b) => a.plan.totalToRwy - b.plan.totalToRwy)[0] || null;
}
