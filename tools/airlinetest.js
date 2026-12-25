// 항공사 임무 · 손익 검증:  node tools/airlinetest.js
import { offers, budget, settle, result, breakEven, commit, newState, loadState, ratesOf, defaultRates, summarize, plRows, routeNm, segMin, rankOf, RANKS, ACCOUNTS, STARTS, CAPITAL, goalText } from '../js/ops/airline.js';
import { computeBrief, defaultBrief } from '../js/ui/ops.js';
import { FlightPlan } from '../js/nav/fms.js';
import { AIRPORTS } from '../js/geo/airports.js';
import { WX_PRESETS } from '../js/sim/weather.js';
import { FAILURES } from '../js/ops/failures.js';
import { Aircraft } from '../js/sim/aircraft.js';
import { NM, FT } from '../js/sim/atmo.js';
import { koreaWorld } from './testlib.js';

let bad = 0, n = 0;
const check = (t, ok, d = '') => { n++; if (!ok) bad++; console.log(`${ok ? '  ✅' : '  ❌'} ${t}${d ? ' — ' + d : ''}`); };
const R = defaultRates(), man = (v) => Math.round(v / 1e4).toLocaleString('ko-KR') + '만원';

console.log('=== 임무 목록 ===');
const all = [], seen = new Set(); let wrong = [];
for (const xp of RANKS.map(r => r[0])) for (const at of AIRPORTS.map(a => a.icao)) for (const rep of [0, 60, 100]) for (let seq = 1; seq <= 60; seq++) {
  const st = { ...newState(), xp, at, rep, seq }, L = offers(st), rk = rankOf(xp).i;
  if (JSON.stringify(L) !== JSON.stringify(offers(st))) wrong.push('목록이 매번 달라짐');
  if (L.filter(m => !m.locked).length !== 3 || !L.some(m => m.lv === 0)) wrong.push('개수');
  if (new Set(L.map(m => m.tpl)).size !== L.length) wrong.push('중복');
  for (const m of L) {
    all.push(m); seen.add(m.tpl);
    const rw = (i, k) => AIRPORTS.find(a => a.icao === i).runways.some(r => r.le === k || r.he === k);
    if (m.dep !== at || m.dest === at || !rw(m.dep, m.depRwy) || !rw(m.dest, m.destRwy) || !WX_PRESETS[m.wx] || !FAILURES[m.fail] || !goalText(m.goal)) wrong.push('항목 ' + JSON.stringify(m));
    if (m.pax < 0 || m.pax > 180 || m.cargo < 0 || m.cargo > 6000 || m.pax * 84 + m.cargo > 19000 || m.lv > rk && !m.locked) wrong.push('탑재 ' + JSON.stringify(m));
  }
}
check('어느 상태에서든 올바른 임무 3개 (기초 1개 이상), 다시 열어도 같은 목록', !wrong.length, wrong[0] || `${all.length.toLocaleString()}개 확인`);
check('모든 임무 종류가 나옴', seen.size === 15, `${seen.size}종`);

console.log('=== 손익 구조 ===');
const B = all.map(m => ({ m, b: budget(m, R) })), arith = B.every(({ b }) => { const s = Object.entries(ACCOUNTS).reduce((a, [k, q]) => a + (q[1] === 'rev' ? 1 : -1) * b.lines[k], 0); return s === b.profit && b.contrib === b.rev - b.varc - b.ext && Object.values(b.lines).every(v => Number.isInteger(v) && v % 1000 === 0 && v >= 0); });
check('계정 합계 = 영업이익, 천원 단위', arith);
const by = {}; for (const { m, b } of B) (by[m.tpl] ||= []).push(b.margin);
const avg = Object.fromEntries(Object.entries(by).map(([k, a]) => [k, a.reduce((x, y) => x + y, 0) / a.length]));
check('계획대로 운항하면 임무 종류별 평균 이익률이 -5 ~ 30%', Object.values(avg).every(v => v > -0.05 && v < 0.3), Object.entries(avg).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(' · '));
const lossy = B.filter(q => q.b.profit < 0).length / B.length; check('손해 볼 수 있는 임무도 섞여 있음 (3 ~ 35%)', lossy > .03 && lossy < .35, Math.round(lossy * 100) + '%');
const be = B.filter(q => !q.m.charter && !q.m.locked).slice(0, 400).every(({ m, b }) => { const k = breakEven(m, R, b); if (k > 400) return false; const f = (p) => budget({ ...m, pax: p }, R, { nm: b.nm, trip: b.fuelKg - 320, taxi: 200 }).profit; return f(k) >= -4000 && f(k - 1) < 4000; });
check('손익분기 승객 수에서 이익이 0', be);

console.log('=== 비행 결과 → 정산 ===');
const m0 = { ...all.find(m => m.tpl === 'regular' && m.dep === 'RKSI' && m.dest === 'RKPC') }, b0 = budget(m0, R), seg = segMin('gate', b0.T);
const rep = (o = {}) => ({ events: [], overall: 90, crashed: null, landing: { fpm: 200 }, fuelUsed: b0.fuelKg, ...o });
const go = (o = {}, r = {}, m = m0) => result(m, R, { start: 'gate', geo: null, planFuel: b0.fuelKg, rep: rep(r), usedMin: seg, landedAt: m.dest, ...o });
const ok = go();
check('계획대로면 실적 = 계획 + 보너스', ok.status === 'ok' && ok.profit === b0.profit + m0.goal.won && ok.goalOk, `${man(b0.profit)} → ${man(ok.profit)}`);
const hard = go({}, { landing: { fpm: 650 } }); check('거친 착륙(650fpm)은 점검비 500만원', hard.lines.inspect === R.inspect && hard.sat < ok.sat, `만족도 ${ok.sat} → ${hard.sat}`);
const late = go({ usedMin: seg + 40 }); check('40분 지연: 지연 비용 25분치, 인건비 · 리스료 증가, 보너스 없음', late.lines.delay === 25 * R.delayMin && late.fix > ok.fix && !late.goalOk, man(late.profit - ok.profit));
const vlate = go({ usedMin: seg + 130 }); check('130분 지연: 운임 20% 보상 추가', Math.abs(vlate.lines.delay - 115 * R.delayMin - vlate.lines.pax * .2) < 1001, man(vlate.lines.delay));
const div = go({ landedAt: 'RKPK' }); check('회항: 운임 절반, 지원비 발생', div.status === 'divert' && Math.abs(div.lines.pax * 2 - ok.lines.pax) <= 1000 && div.lines.divert > 0, man(div.profit));
const cr = go({ landedAt: null }, { crashed: '충돌', landing: null, overall: 0 }); check('사고: 매출 없음, 자기부담금, 경력 점수 없음', cr.rev === 0 && cr.lines.accident === R.accident && cr.xp === 0 && cr.sat === 0, man(cr.profit));
check('공중에서 끝내면 정산하지 않음', go({}, { landing: null }).status === 'abort');
const half = go({ start: 'app12', planFuel: 200, usedMin: segMin('app12', b0.T) }, { fuelUsed: 200 }); check('접근부터 시작해도 전체 구간 비용이 잡힘 (경력 점수는 40%)', Math.abs(half.profit - ok.profit) <= 3000 && half.xp === Math.round(ok.xp * .4), `경력 ${ok.xp} / ${half.xp}`);
const eco = { ...m0, goal: { k: 'fuel', v: 1.05, won: 8e5 } }; check('연료 목표: 많이 쓰면 실패, 접근부터 시작하면 대상 아님', go({}, {}, eco).goalOk && !go({}, { fuelUsed: b0.fuelKg * 1.1 }, eco).goalOk && !go({ start: 'app12' }, {}, eco).goalOk);

console.log('=== 회사 상태 ===');
const st = newState(); let up = 0; for (let i = 0; i < 230; i++) { const m = offers(st)[i % 3], r = result(m, R, { start: 'gate', geo: null, planFuel: 2000, rep: rep({ fuelUsed: 2000, landing: { fpm: 150 + i % 7 * 80 } }), usedMin: segMin('gate', budget(m, R).T) + i % 20, landedAt: m.dest }); if (commit(st, m, r, { at: m.dest, date: '2026-12-25T00:00:00Z', start: 'gate', score: 90 }).promoted) up++; }
check('현금 = 자본금 + 누적 영업이익', st.cash === CAPITAL + summarize(st.tot.lines).profit, man(st.cash));
check('기록은 200건까지, 누적은 모두 유지, 승급 3번', st.log.length === 200 && st.tot.n === 230 && up === 3);
const rows = plRows(st), H = rows[0]; check('엑셀 표: 열 수가 같고 매출 − 비용 = 영업이익', rows.every(r => r.length === H.length) && rows.slice(1).every(r => r[H.indexOf('매출 합계')] - r[H.indexOf('비용 합계')] === r[H.indexOf('영업이익')]));
check('저장 → 불러오기', JSON.stringify(loadState(JSON.parse(JSON.stringify(st)))) === JSON.stringify(st) && loadState(null).cash === CAPITAL && loadState({ cash: 'x', at: '??', log: 3 }).at === 'RKSI');
check('단가를 바꾸면 반영, 잘못된 값은 기본값', ratesOf({ rates: { fuelKg: 2000, crewHr: 'a', leaseHr: -1 } }).fuelKg === 2000 && ratesOf({ rates: { crewHr: 'a', leaseHr: -1 } }).leaseHr === R.leaseHr);

console.log('=== 실제 경로 · 중량 ===');
const { world, rwyOf } = await koreaWorld(), ac = new Aircraft(() => 0), done = new Set(), cache = {};
for (const m of all) {
  const key = `${m.dep}${m.depRwy}${m.dest}${m.destRwy}`; if (done.has(key)) continue; done.add(key);
  const d = rwyOf(m.dep, m.depRwy), t = rwyOf(m.dest, m.destRwy), plan = new FlightPlan(world, { start: { x: d.end.thr.x, z: d.end.thr.z, alt: d.end.thr.y }, depEnd: d.end, end: t.end }), nm = plan.totalToRwy / NM;
  const heavy = all.filter(q => q.dep === m.dep && q.dest === m.dest).reduce((a, q) => q.pax * 84 + q.cargo > a.pax * 84 + a.cargo ? q : a);
  const r = computeBrief({ ...defaultBrief(), pax: heavy.pax, cargo: heavy.cargo }, m, { planDistNm: nm, planCruiseFt: Math.round(plan.cruiseAlt / FT), depRwyLen: d.rwy.L, destRwyLen: t.rwy.L, depElevFt: 20, speedsFor: (q) => ac.speeds(q) }, cache);
  const over = r.checks.filter(c => c.v > c.lim).map(c => c.name), err = Math.abs(routeNm(m.dep, m.dest) / nm - 1);
  check(`${m.dep} ${m.depRwy} → ${m.dest} ${m.destRwy}: 가장 무거운 임무도 한계 안, 거리 예상 오차 15% 안`, !over.length && r.to.required <= d.rwy.L && r.ld.required <= t.rwy.L && err < .15, `${Math.round(nm)}NM(예상 ${Math.round(routeNm(m.dep, m.dest))}) · 이륙 ${(r.tow / 1000).toFixed(1)}t · ${over.join()}`);
}
console.log(bad ? `❌ 실패 ${bad}/${n}건` : `✅ 임무 · 손익 검증 통과 (${n}건)`); process.exit(bad ? 1 : 0);
