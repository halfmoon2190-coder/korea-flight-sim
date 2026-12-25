// 항공사 임무 · 손익 계산 (그래픽 없음 → tools/airlinetest.js에서 검사)
// 금액은 모두 원(KRW). 단가는 가상의 기본값이며 화면에서 바꿀 수 있음
import { AIRPORTS } from '../geo/airports.js';
import { greatCircle } from '../geo/proj.js';
import { NM } from '../sim/atmo.js';
import { AC } from '../sim/a320.js';
import { tripFuel, tripTime, PAX_KG, MAX_PAX } from '../sim/perf.js';
import { WX_PRESETS } from '../sim/weather.js';

/* ───────── 단가 ───────── */
export const RATES = {
  fareBase:  ['여객 기본 운임', 35000, '원/명', '매출'],
  fareNm:    ['여객 거리 운임', 180, '원/명·NM', '매출'],
  cargoKg:   ['화물 운임', 700, '원/kg', '매출'],
  fuelKg:    ['항공유', 1250, '원/kg', '변동비'],
  airport:   ['공항 · 항행시설 사용료', 950000, '원/회', '변동비'],
  handling:  ['지상 조업비', 1000000, '원/회', '변동비'],
  paxSvc:    ['기내 서비스 · 여객 비용', 4000, '원/명', '변동비'],
  salesPct:  ['판매 수수료', 9, '% (운임 대비)', '변동비'],
  mntHr:     ['정비비 (시간)', 900000, '원/블록시간', '변동비'],
  mntCycle:  ['정비비 (이착륙)', 700000, '원/회', '변동비'],
  inspect:   ['거친 착륙 점검비', 5000000, '원/회', '특별비용'],
  delayMin:  ['지연 비용 (15분 초과분)', 40000, '원/분', '특별비용'],
  divertPax: ['회항 승객 지원비', 30000, '원/명', '특별비용'],
  accident:  ['사고 자기부담금', 50000000, '원/회', '특별비용'],
  crewHr:    ['승무원 인건비', 1100000, '원/블록시간', '고정비'],
  leaseHr:   ['항공기 리스료', 2200000, '원/블록시간', '고정비'],
};
export const defaultRates = () => Object.fromEntries(Object.entries(RATES).map(([k, r]) => [k, r[1]]));

/* 계정: [표시 이름, 구분]  구분 rev 매출 / var 변동비 / ext 특별비용 / fix 고정비 */
export const ACCOUNTS = {
  pax: ['여객 운임', 'rev'], cargo: ['화물 운임', 'rev'], charter: ['전세 운임', 'rev'], bonus: ['임무 보너스', 'rev'],
  fuel: ['연료비', 'var'], airport: ['공항 · 항행시설 사용료', 'var'], handling: ['지상 조업비', 'var'], svc: ['기내 서비스 · 여객 비용', 'var'], sales: ['판매 수수료', 'var'], mnt: ['정비비', 'var'],
  inspect: ['추가 정비비 (손상 · 점검)', 'ext'], delay: ['지연 비용 · 보상', 'ext'], divert: ['회항 비용', 'ext'], accident: ['사고 손실', 'ext'],
  crew: ['승무원 인건비', 'fix'], lease: ['항공기 리스료', 'fix'],
};

/* ───────── 등급 ───────── */
export const RANKS = [[0, '수습 기장'], [300, '기장'], [1000, '선임 기장'], [2200, '수석 기장']];
export function rankOf(xp) { let i = 0; while (i + 1 < RANKS.length && xp >= RANKS[i + 1][0]) i++; return { i, name: RANKS[i][1], next: RANKS[i + 1] || null }; }

/* ───────── 시작 방식 ───────── */
// xp: 직접 조종한 비중 (건너뛴 구간은 계획대로 운항한 것으로 계산)
export const STARTS = { gate: ['게이트에서 (푸시백부터)', 1], takeoff: ['활주로에서 이륙', 0.9], cruise: ['순항 중 (노선 중간)', 0.6], app12: ['도착 공항 접근 12NM', 0.4] };
const OUT = 8, IN = 7;                            // 푸시백 · 출발 활주 / 도착 활주 예정 시간(분)
export const ONTIME = 15;                         // 이 안에 도착하면 정시
/** 노선 시간 T(분) → 이 시작 방식에서 실제로 비행할 예정 시간(분) */
export const segMin = (start, T) => start === 'gate' ? OUT + T + IN : start === 'takeoff' ? 1 + T + IN : start === 'cruise' ? T / 2 + IN : 6 + IN;

/* ───────── 임무 ───────── */
const SEOUL = 'RKSI', BUSAN = 'RKPK', JEJU = 'RKPC';
// lv 필요한 등급, wx · tod 날씨와 시간대, pax · cargo 범위, prem 운임 배율, charter 전세 운임, goal 보너스 목표
const TEMPLATES = [
  { id: 'regular', lv: 0, title: '정기편', text: '평소처럼 승객을 제시간에 모십니다.', wx: ['calm', 'light'], tod: ['day'], pax: [135, 175], cargo: [500, 2000], goal: ['ontime', 15, 6e5] },
  { id: 'tour', lv: 0, title: '제주 관광객 수송', text: '좌석이 거의 찼습니다. 첫인상은 부드러운 착륙입니다.', only: JEJU, wx: ['calm', 'light'], tod: ['day', 'dusk'], pax: [160, 180], cargo: [200, 800], goal: ['smooth', 300, 6e5] },
  { id: 'dawn', lv: 0, title: '아침 첫 비행', text: '출근 시간에 맞춰야 하는 이른 비행입니다.', wx: ['calm', 'light'], tod: ['dawn'], pax: [120, 165], cargo: [800, 2500], goal: ['ontime', 10, 7e5] },
  { id: 'eco', lv: 0, title: '연료 절감 시범 운항', text: '계획 연료 안에서 도착해 보세요. 플랩과 기어를 너무 일찍 내리면 연료가 더 듭니다.', wx: ['calm'], tod: ['day'], pax: [130, 170], cargo: [500, 1500], goal: ['fuel', 1.05, 8e5] },
  { id: 'freight', lv: 0, title: '화물 전세편', text: '승객 없이 특산물과 부품을 나릅니다.', wx: ['calm', 'light'], tod: ['day', 'dawn', 'dusk'], pax: [0, 0], cargo: [4500, 6000], charter: 108e5, goal: ['score', 85, 7e5] },
  { id: 'cross', lv: 1, title: '측풍 도착편', text: '도착 활주로에 옆바람이 붑니다. 접지 직전 Z/X로 기수를 맞추세요.', wx: ['cross'], tod: ['day', 'dusk'], pax: [120, 175], cargo: [500, 2000], prem: 1.08, goal: ['smooth', 360, 1e6] },
  { id: 'night', lv: 1, title: '밤 비행', text: '활주로 불빛을 보고 내려앉습니다.', wx: ['calm', 'light'], tod: ['night'], pax: [115, 165], cargo: [1500, 3500], prem: 1.08, goal: ['score', 85, 9e5] },
  { id: 'cloud', lv: 1, title: '낮은 구름', text: '800ft까지 활주로가 보이지 않습니다. 계기를 믿으세요.', wx: ['low'], tod: ['day', 'dawn'], pax: [120, 170], cargo: [500, 2500], prem: 1.1, goal: ['score', 80, 1e6] },
  { id: 'medic', lv: 1, title: '긴급 의료 수송', text: '이식용 장기와 의료진이 탔습니다. 1분이 중요합니다.', wx: ['light', 'cross'], tod: ['day', 'night'], pax: [8, 20], cargo: [200, 600], charter: 11e6, goal: ['ontime', 3, 2e6] },
  { id: 'wind', lv: 2, title: '강풍 속 운항', text: '돌풍 37kt. 다른 항공사는 결항을 고민합니다.', wx: ['windy'], tod: ['day', 'dusk'], pax: [130, 178], cargo: [500, 2000], prem: 1.18, goal: ['smooth', 420, 1.8e6] },
  { id: 'fog', lv: 2, title: '짙은 안개', text: '시정 500m. APPR 자동착륙이 필요합니다.', wx: ['fog'], tod: ['dawn', 'day'], pax: [130, 175], cargo: [500, 2000], prem: 1.18, goal: ['ontime', 15, 1.6e6] },
  { id: 'vip', lv: 2, title: 'VIP 전세기', text: '작은 흔들림도 기억하는 손님입니다. 자동착륙보다 부드러워야 합니다.', wx: ['calm', 'light'], tod: ['day', 'dusk'], pax: [20, 45], cargo: [300, 800], charter: 105e5, goal: ['smooth', 220, 3e6] },
  { id: 'mel', lv: 2, title: '정비 대기 항공기', text: '점검을 앞둔 비행기입니다. 비행 중 문제가 생길 수 있습니다.', wx: ['calm', 'light'], tod: ['day'], pax: [120, 170], cargo: [500, 1500], prem: 1.2, fail: ['gear', 'flaps', 'autoflt'], goal: ['score', 75, 2e6] },
  { id: 'storm', lv: 3, title: '야간 강풍편', text: '어두운 활주로, 돌풍, 가득 찬 좌석입니다.', wx: ['windy'], tod: ['night'], pax: [150, 180], cargo: [500, 2000], prem: 1.24, goal: ['score', 80, 2.5e6] },
  { id: 'trial', lv: 3, title: '수석 기장 시험 비행', text: '낮은 구름과 밤, 그리고 알 수 없는 고장이 하나 생깁니다.', wx: ['low'], tod: ['night'], pax: [120, 170], cargo: [500, 2000], prem: 1.35, fail: ['random'], goal: ['score', 80, 3e6] },
];
export const LV_NAME = ['기초', '중급', '상급', '최상급'];

const RWYS = { RKSI: ['33L', '15R'], RKPK: ['36L'], RKPC: ['07', '25'] };       // 김해 18 방향은 앞산 때문에 쓰지 않음
/** 날씨의 바람에 맞는 활주로 (맞바람 쪽) */
export function runwayFor(icao, wx) {
  const w = WX_PRESETS[wx], c = RWYS[icao]; if (w.rel !== undefined || !w.spd) return c[0];
  const head = (n) => Math.cos((w.dir - parseInt(n, 10) * 10) * Math.PI / 180) * w.spd;
  return c.reduce((m, n) => head(n) > head(m) + 1 ? n : m);
}
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** 노선 계획 거리(NM) 근사: 실제 경로는 비행 시작 때 다시 계산 */
export function routeNm(dep, dest) { const a = AIRPORTS.find(q => q.icao === dep), b = AIRPORTS.find(q => q.icao === dest); return greatCircle(a.lat, a.lon, b.lat, b.lon).dist / NM * 1.06 + 12; }

/** 지금 받을 수 있는 임무 3개와 다음 등급 미리보기 1개. 같은 상태(seq · 위치 · 등급)면 늘 같은 목록 */
export function offers(st) {
  const r = mulberry(st.seq * 7919 + 17), pick = (a) => a[Math.floor(r() * a.length)], rk = rankOf(st.xp).i, dests = [SEOUL, BUSAN, JEJU].filter(q => q !== st.at), out = [];
  const make = (t, dest, k) => {
    const wx = pick(t.wx), tod = pick(t.tod), rng = ([a, b], s) => Math.round((a + (b - a) * r()) / s) * s;
    const load = t.charter ? 1 : 0.88 + 0.2 * st.rep / 100;                            // 평판이 좋으면 손님이 늘어남
    const pax = Math.min(MAX_PAX, Math.round(rng(t.pax, 1) * load)), cargo = Math.min(rng(t.cargo, 100), 19000 - pax * PAX_KG);
    return { id: `${st.seq}-${k}`, tpl: t.id, lv: t.lv, title: t.title, text: t.text, no: 'KFS' + (100 + Math.floor(r() * 800)), dep: st.at, dest, depRwy: runwayFor(st.at, wx), destRwy: runwayFor(dest, wx),
      wx, tod, fail: t.fail ? pick(t.fail) : 'none', pax, cargo, prem: t.prem || 1, charter: t.charter || 0, goal: { k: t.goal[0], v: t.goal[1], won: t.goal[2] } };
  };
  const fits = (t) => !t.only || t.only === st.at || dests.includes(t.only);
  let pool = TEMPLATES.filter(t => t.lv <= rk && fits(t));
  for (let k = 0; k < 3; k++) {
    // 높은 등급 임무가 조금 더 자주 나옴. 셋 중 하나는 늘 기초 임무
    const c = k === 0 ? pool.filter(t => t.lv === 0) : pool, W = c.map(t => 1 + t.lv), tot = W.reduce((a, b) => a + b, 0); let x = r() * tot, i = 0; while ((x -= W[i]) > 0 && i < c.length - 1) i++;
    const t = c[i]; pool = pool.filter(q => q !== t);
    out.push(make(t, t.only && t.only !== st.at ? t.only : dests.find(q => k === 2 && out.every(o => o.dest !== q)) || dests[(k + st.seq) % 2], k));       // 셋이 모두 같은 곳이 되지 않게
  }
  const next = TEMPLATES.filter(t => t.lv === rk + 1 && fits(t));
  if (next.length) { const t = pick(next); out.push({ ...make(t, dests[st.seq % 2], 3), locked: true }); }
  return out;
}

export function goalText(g) {
  return { ontime: `예정보다 ${g.v}분 넘게 늦지 않기`, smooth: `${g.v}fpm 이하로 부드럽게 착륙`, fuel: g.v === 1 ? '계획 연료 안에서 도착' : `연료를 계획의 ${Math.round(g.v * 100)}% 안에서 쓰기`, score: `운항 평가 ${g.v}점 이상` }[g.k];
}
/** 이 시작 방식으로 보너스를 받을 수 있는지 (연료 목표는 이륙부터 비행해야 의미가 있음) */
export const goalOpen = (g, start) => g.k !== 'fuel' || start === 'gate' || start === 'takeoff';

/* ───────── 정산 ───────── */
const K = (v) => Math.round(v / 1000) * 1000;     // 천원 단위
/**
 * m 임무, R 단가, x { nm, blockMin, fuelKg, status: ok | divert | crash, delay(분), fpm, tail, hit, overspeed, score, goalOk }
 * → { lines: {계정: 금액(매출 +, 비용 +)}, rev, varc, ext, fix, contrib, profit, margin }
 */
export function settle(m, R, x) {
  const fare = (R.fareBase + R.fareNm * x.nm) * m.prem, hr = x.blockMin / 60, L = Object.fromEntries(Object.keys(ACCOUNTS).map(k => [k, 0]));
  const share = x.status === 'crash' ? 0 : x.status === 'divert' ? 0.5 : 1;
  const paid = m.charter ? 0 : m.pax * fare;
  L.pax = K(paid * share); L.cargo = K((m.charter ? 0 : m.cargo * R.cargoKg) * share); L.charter = K(m.charter * share);
  L.bonus = x.status === 'ok' && x.goalOk ? m.goal.won : 0;
  L.fuel = K(x.fuelKg * R.fuelKg); L.airport = K(R.airport); L.handling = K(R.handling); L.svc = K(m.pax * R.paxSvc);
  L.sales = K((L.pax + L.cargo + L.charter) * R.salesPct / 100); L.mnt = K(hr * R.mntHr + R.mntCycle);
  const f = x.fpm || 0;
  L.inspect = K(R.inspect * ((f > 600 ? 1 : f > 360 ? 0.2 : 0) + (x.tail ? 3 : 0) + (x.hit ? 2 : 0) + Math.min(5, x.overspeed || 0) * 0.1));
  const late = Math.max(0, x.delay || 0);
  if (x.status !== 'crash') L.delay = K(Math.max(0, late - ONTIME) * R.delayMin + (L.pax + L.charter) * (late >= 180 ? 0.3 : late >= 120 ? 0.2 : late >= 60 ? 0.1 : 0));
  if (x.status === 'divert') L.divert = K(m.pax * R.divertPax);
  if (x.status === 'crash') L.accident = K(R.accident);
  L.crew = K(hr * R.crewHr); L.lease = K(hr * R.leaseHr);
  return summarize(L);
}
export function summarize(L) {
  const sum = (g) => Object.entries(ACCOUNTS).reduce((s, [k, a]) => s + (a[1] === g ? L[k] || 0 : 0), 0);
  const rev = sum('rev'), varc = sum('var'), ext = sum('ext'), fix = sum('fix'), contrib = rev - varc - ext, profit = contrib - fix;
  return { lines: L, rev, varc, ext, fix, contrib, profit, margin: rev ? profit / rev : null };
}
/** 계획(예산): 문제없이 제시간에 도착했을 때. 보너스는 넣지 않음. geo: { nm, trip(kg), taxi(kg) } 없으면 근사 */
export function budget(m, R, geo = null) {
  const nm = geo?.nm ?? routeNm(m.dep, m.dest), T = tripTime(nm), taxi = geo?.taxi ?? 200;
  const trip = geo?.trip ?? tripFuel(nm, AC.oew + m.pax * PAX_KG + m.cargo + 5500), fuelKg = trip + taxi * 1.6, blockMin = OUT + T + IN;
  return { nm, T, fuelKg, blockMin, ...settle(m, R, { nm, blockMin, fuelKg, status: 'ok' }) };
}
/** 손익분기 승객 수 (전세편은 null). 승객 수와 상관없는 비용을 1명당 남는 돈으로 나눔 */
export function breakEven(m, R, b) {
  if (m.charter) return null;
  const unit = (R.fareBase + R.fareNm * b.nm) * m.prem * (1 - R.salesPct / 100) - R.paxSvc; if (unit <= 0) return Infinity;
  const rest = b.varc + b.fix - b.lines.sales - b.lines.svc - b.lines.cargo * (1 - R.salesPct / 100);
  return Math.max(0, Math.ceil(rest / unit));
}

/**
 * 비행 결과 → 정산표
 * o { start, geo, planFuel(감시 창이 본 계획 연료), rep(운항 평가서), usedMin(출발 후 걸린 시간), landedAt(공항 코드 또는 null) }
 */
export function result(m, R, o) {
  const b = budget(m, R, o.geo), { rep } = o, has = (t) => rep.events.filter(e => e.text.includes(t)).length, seg = segMin(o.start, b.T);
  if (!rep.crashed && !rep.landing) return { status: 'abort', budget: b };
  const status = rep.crashed ? 'crash' : o.landedAt === m.dest ? 'ok' : 'divert';
  const delay = Math.round(o.usedMin - seg), blockMin = Math.max(1, b.blockMin - seg + o.usedMin), fuelKg = Math.max(0, b.fuelKg - o.planFuel + rep.fuelUsed), fpm = rep.landing ? Math.round(rep.landing.fpm) : null;
  const g = m.goal, met = { ontime: delay <= g.v, smooth: fpm !== null && fpm <= g.v, fuel: rep.fuelUsed <= o.planFuel * g.v, score: rep.overall >= g.v }[g.k], goalOk = status === 'ok' && goalOpen(g, o.start) && !!met;
  const s = settle(m, R, { nm: b.nm, blockMin, fuelKg, status, delay, fpm, tail: has('꼬리 접촉'), hit: has('주기된 비행기와 접촉'), overspeed: has('과속 경고'), goalOk });
  // 승객 만족도: 지연 · 거친 착륙 · 거친 조종
  let sat = 100 - Math.min(40, Math.max(0, delay - ONTIME)) - Math.min(40, Math.max(0, (fpm || 0) - 300) / 10) - (status === 'divert' ? 40 : 0);
  for (const e of rep.events) if (e.cat === 'flight' && e.delta < 0) sat += e.delta;
  sat = status === 'crash' ? 0 : Math.round(Math.max(0, Math.min(100, sat)));
  const xp = status === 'crash' ? 0 : Math.round(rep.overall * STARTS[o.start][1] * (1 + 0.3 * m.lv) * (status === 'divert' ? 0.5 : 1));
  return { status, delay, fpm, sat, xp, goalOk, blockMin, fuelKg, budget: b, ...s };
}

/* ───────── 회사 상태 ───────── */
export const CAPITAL = 1e8;
export const newState = () => ({ v: 1, cash: CAPITAL, xp: 0, rep: 60, at: SEOUL, seq: 1, start: 'gate', rates: {}, tot: { n: 0, crash: 0, pax: 0, seats: 0, onTime: 0, lines: {} }, log: [] });
export function loadState(raw) {
  const s = newState(); if (!raw || typeof raw !== 'object') return s;
  const o = { ...s, ...raw, tot: { ...s.tot, ...(raw.tot || {}) } };
  for (const k of ['cash', 'xp', 'rep', 'seq']) if (!Number.isFinite(o[k])) o[k] = s[k];
  if (!AIRPORTS.some(a => a.icao === o.at)) o.at = s.at; if (!STARTS[o.start]) o.start = s.start; if (!Array.isArray(o.log)) o.log = []; return o;
}
export const ratesOf = (st) => { const R = defaultRates(); for (const k in R) if (Number.isFinite(st.rates?.[k]) && st.rates[k] >= 0) R[k] = st.rates[k]; return R; };
/** 정산 결과를 회사 상태에 반영. at = 비행기가 지금 있는 공항 */
export function commit(st, m, r, meta) {
  const t = st.tot, before = rankOf(st.xp).i;
  st.cash += r.profit; st.xp += r.xp; st.rep = Math.round((st.rep * 0.85 + r.sat * 0.15) * 10) / 10; st.at = meta.at || m.dep; st.seq++;
  t.n++; if (r.status === 'crash') t.crash++; t.pax += m.pax; if (!m.charter) { t.seats += MAX_PAX; t.paxSold = (t.paxSold || 0) + m.pax; } if (r.status === 'ok' && r.delay <= ONTIME) t.onTime++;
  for (const k in r.lines) t.lines[k] = (t.lines[k] || 0) + r.lines[k];
  st.log.unshift({ date: meta.date, no: m.no, title: m.title, dep: m.dep, dest: m.dest, at: st.at, start: meta.start, pax: m.pax, cargo: m.cargo, status: r.status, delay: r.delay, fpm: r.fpm, fuel: Math.round(r.fuelKg), block: Math.round(r.blockMin), score: meta.score, sat: r.sat,
    lines: Object.fromEntries(Object.entries(r.lines).filter(([, v]) => v)), profit: r.profit, plan: r.budget.profit, cash: st.cash });
  st.log.length = Math.min(st.log.length, 200);
  return { promoted: rankOf(st.xp).i > before ? rankOf(st.xp).name : null };
}

const localTime = (iso) => { const d = new Date(iso), p = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
/** 엑셀용 표: 비행 한 번이 한 줄, 계정이 열 */
export function plRows(st) {
  const acc = Object.keys(ACCOUNTS), S = { ok: '정상', divert: '회항', crash: '사고' };
  const head = ['날짜', '편명', '임무', '출발', '목적지', '도착', '시작 방식', '승객', '화물(kg)', '결과', '지연(분)', '접지(fpm)', '연료(kg)', '블록시간(분)', '운항 평가', '승객 만족도', ...acc.map(k => (ACCOUNTS[k][1] === 'rev' ? '매출:' : '비용:') + ACCOUNTS[k][0]), '매출 합계', '비용 합계', '영업이익', '계획 이익', '차이', '현금 잔액'];
  return [head, ...st.log.map(e => { const s = summarize(e.lines); return [localTime(e.date), e.no, e.title, e.dep, e.dest, e.at, STARTS[e.start]?.[0] ?? '', e.pax, e.cargo, S[e.status], e.delay, e.fpm ?? '', e.fuel, e.block, e.score, e.sat, ...acc.map(k => e.lines[k] || 0), s.rev, s.rev - s.profit, s.profit, e.plan, s.profit - e.plan, e.cash]; })];
}
