// 항공사 화면: 임무 게시판 · 비행 뒤 손익계산서 · 경영 실적 · 단가 설정
// 임무를 시작하면 노선 · 탑재 · 날씨를 임무에 맞추고(stash에 원래 설정 보관), 끝나면 되돌림
import { AIRPORTS } from '../geo/airports.js';
import { WX_PRESETS } from '../sim/weather.js';
import { FAILURES } from '../ops/failures.js';
import { offers, budget, breakEven, result, commit, newState, loadState, ratesOf, defaultRates, summarize, plRows, rankOf, segMin, goalText, goalOpen, RATES, ACCOUNTS, STARTS, LV_NAME, ONTIME, CAPITAL } from '../ops/airline.js';

const $ = (id) => document.getElementById(id);
const short = (icao) => AIRPORTS.find(a => a.icao === icao)?.short || icao;
const TOD = { day: '낮', dawn: '새벽', dusk: '석양', night: '밤' };
const wxName = (k) => WX_PRESETS[k].label.split(' (')[0].replace('측풍 연습', '옆바람');
/** 만원 단위 (제목 · 카드용) */
export const man = (v) => (v < 0 ? '−' : '') + Math.abs(Math.round(v / 1e4)).toLocaleString('ko-KR') + '만원';
/** 천원 단위, 음수는 괄호 (표용) */
const th = (v) => { const n = Math.round(v / 1000); return n < 0 ? `(${(-n).toLocaleString('ko-KR')})` : n.toLocaleString('ko-KR'); };
const pct = (v) => v === null || !Number.isFinite(v) ? '-' : (v * 100).toFixed(1) + '%';
const cls = (v) => v > 0 ? 'ok-t' : v < 0 ? 'bad-t' : '';

/** 손익계산서 줄: cols = summarize() 결과 배열, cell(값, i, 비용인지) → html. 모두 0인 계정은 뺌 */
function statement(cols, row) {
  const acc = (g) => Object.entries(ACCOUNTS).filter(([k, a]) => a[1] === g && cols.some(c => c.lines[k])).map(([k, a]) => row(a[0], cols.map(c => c.lines[k] || 0), g !== 'rev')).join('');
  const sub = (name, f, cost = false, c = 'sub') => row(name, cols.map(f), cost, c);
  return acc('rev') + sub('매출', c => c.rev) + acc('var') + (cols.some(c => c.ext) ? acc('ext') : '') + sub('공헌이익', c => c.contrib) + acc('fix') + sub('영업이익', c => c.profit, false, 'sum');
}

export class AirlineDesk {
  /** x { store, route, brief, env, toast, running(): 비행 중인지, refresh(): 메뉴 다시 그리기 } */
  constructor(x) {
    this.x = x; this.st = loadState(x.store.get('airline', null)); this.active = null; this.stash = null; this.sel = null; this.run = null;
    $('airPanel').addEventListener('click', (e) => this.click(e));
    $('bizRates').addEventListener('change', (e) => { const k = e.target.dataset.rate, v = +e.target.value; if (!k) return; if (e.target.value === '' || !(v >= 0)) delete this.st.rates[k]; else this.st.rates[k] = v; this.save(); this.showBiz(); });
    $('bizReset').onclick = () => { if (confirm('회사를 처음부터 다시 시작할까요?\n현금 · 등급 · 임무 기록이 모두 지워집니다. 단가 설정은 남습니다.')) { const { rates } = this.st; this.st = { ...newState(), rates }; this.active = null; this.sel = null; this.save(); this.showBiz(); } };
    $('bizRateReset').onclick = () => { this.st.rates = {}; this.save(); this.showBiz(); };
    $('bizCsv').onclick = () => this.exportCsv();
  }
  save() { this.x.store.set('airline', this.st); }
  get rates() { return ratesOf(this.st); }
  list() { return offers(this.st); }
  get selected() { const L = this.list().filter(m => !m.locked); return L.find(m => m.id === this.sel) || L[0]; }

  /* ── 메뉴의 임무 게시판 ── */
  render() {
    const st = this.st, R = this.rates, rk = rankOf(st.xp), t = summarize(st.tot.lines), S = this.selected;
    const stat = [`등급 <b>${rk.name}</b>${rk.next ? ` <small>다음 등급까지 ${rk.next[0] - st.xp}점</small>` : ''}`, `비행기 위치 <b>${short(st.at)}</b>`, `현금 <b class="${st.cash < 0 ? 'bad-t' : ''}">${man(st.cash)}</b>`,
      `누적 영업이익 <b class="${cls(t.profit)}">${man(t.profit)}</b>`, `평판 <b>${Math.round(st.rep)}점</b>`, `운항 <b>${st.tot.n}회</b>`];
    const card = (m) => {
      const b = budget(m, R), be = breakEven(m, R, b), on = this.active?.id === m.id, note = [wxName(m.wx), TOD[m.tod]];
      if (m.fail !== 'none') note.push('고장 가능성');
      return `<div class="scen air-card${m.locked ? ' locked' : m === S || m.id === S?.id ? ' sel' : ''}" ${m.locked ? '' : `data-m="${m.id}" tabindex="0" role="button"`}><b>${m.title}</b><span class="badge lv${m.lv}">${LV_NAME[m.lv]}</span>${on ? '<span class="badge now">진행 중</span>' : ''}
        <div class="air-rt">${short(m.dep)} → ${short(m.dest)} <small>${m.no} · 활주로 ${m.destRwy} 도착</small></div>
        <p>${m.text}</p>
        ${m.locked ? `<p class="air-lock">🔒 다음 등급(${rk.next[1]})이 되면 받을 수 있습니다</p>` : `<dl><dt>날씨</dt><dd>${note.join(' · ')}</dd><dt>탑재</dt><dd>${m.pax ? `승객 ${m.pax}명` : '승객 없음'} · 화물 ${(m.cargo / 1000).toFixed(1)}t</dd>
        <dt>예상 이익</dt><dd><b class="${cls(b.profit)}">${man(b.profit)}</b>${be === null ? ' <small>전세 운임</small>' : ` <small>손익분기 ${Number.isFinite(be) ? be + '명' : '없음'}</small>`}</dd>
        <dt>보너스</dt><dd>${goalText(m.goal)} <b class="ok-t">+${man(m.goal.won)}</b>${goalOpen(m.goal, st.start) ? '' : ' <small class="warn-t">이륙부터 시작해야 받을 수 있음</small>'}</dd></dl>`}</div>`;
    };
    $('airPanel').innerHTML = `<p class="muted small">임무를 골라 비행하면 운임과 비용을 계산해 손익이 쌓입니다. 도착한 공항에서 다음 임무가 이어집니다. 회사와 금액은 모두 가상입니다.</p>
      <div class="stats air-stats">${stat.map(s => `<span>${s}</span>`).join('')}</div>
      <div class="scen-list">${this.list().map(card).join('')}</div>
      <div class="row opt-row"><label title="건너뛴 구간은 계획대로 운항한 것으로 계산합니다. 직접 조종한 구간이 길수록 경력 점수가 많습니다">시작 방식
        <select id="airStart">${Object.entries(STARTS).map(([k, [n, x]]) => `<option value="${k}"${k === st.start ? ' selected' : ''}>${n} · 경력 점수 ${Math.round(x * 100)}%</option>`).join('')}</select></label>
        <button type="button" class="primary" data-air="go">✈ 임무 시작</button><button type="button" data-air="brief"${this.x.running() ? ' disabled title="비행을 끝낸 뒤에 열 수 있습니다"' : ''}>📝 운항 준비</button><button type="button" data-air="more">🔄 다른 임무 보기</button><button type="button" data-air="biz">📊 경영 실적 · 단가</button></div>`;
    $('airStart').onchange = (e) => { st.start = e.target.value; this.save(); this.render(); };
  }
  click(e) {
    const c = e.target.closest('[data-m]'), b = e.target.closest('[data-air]')?.dataset.air;
    if (c) { this.sel = c.dataset.m; this.render(); return; }
    if (b === 'go') this.x.launch();
    if (b === 'more') { this.st.seq++; this.sel = null; this.active = null; this.save(); this.render(); }
    if (b === 'biz') this.showBiz();
    if (b === 'brief') this.x.openBrief();
  }

  /* ── 임무 적용 · 되돌리기 ── */
  /** 노선 · 탑재 · 날씨를 고른 임무로 바꿈. 운항 준비에서 고친 값(고도 · 추가 연료 등)은 같은 임무면 유지 */
  prepare() {
    const m = this.selected, { route, brief, env } = this.x;
    this.stash ??= { route: { ...route }, brief: { ...brief }, env: { ...env } };
    if (this.applied !== m.id) { Object.assign(brief, this.stash.brief, { pax: m.pax, cargo: m.cargo, altn: null, fl: 'auto' }); this.applied = m.id; this.x.dirty(); }
    Object.assign(route, { dep: m.dep, depRwy: m.depRwy, dest: m.dest, destRwy: m.destRwy, start: this.st.start });
    Object.assign(env, { wx: m.wx, tod: m.tod, fail: m.fail, cs: m.no });
    return m;
  }
  begin() { this.active = this.prepare(); }
  /** 임무 없이 비행을 시작할 때 */
  drop() {
    this.active = null; this.run = null;
    // 비행 중 메뉴에서 일반 비행으로 바꾼 경우: 노선 · 날씨는 화면에 보이는 값을 쓰고 탑재만 원래대로
    if (this.stash) { Object.assign(this.x.brief, this.stash.brief); this.stash = null; this.applied = null; this.x.dirty(); }
  }
  /** 비행 중이 아닐 때 메뉴를 열면: 끝나지 않은 임무는 내려놓고(목록에는 남음), 다른 갈래에서는 원래 설정으로 */
  idle(airTab) { this.active = null; if (!airTab) this.restore(); }
  restore() {
    if (!this.stash || this.active) return; const s = this.stash; this.stash = null; this.applied = null;
    Object.assign(this.x.route, s.route); Object.assign(this.x.brief, s.brief); Object.assign(this.x.env, s.env); this.x.dirty();
  }
  /** 비행이 실제로 시작된 뒤: 계획값 보관 */
  started(geo, planFuel) { const m = this.active; this.run = m ? { m, geo, planFuel, start: this.x.route.start, T: budget(m, this.rates, geo).T } : null; }
  /** 정시 도착까지 남은 시간(분) */
  left(usedMin) { return this.run ? segMin(this.run.start, this.run.T) + ONTIME - usedMin : null; }

  /** 비행이 끝남: 정산하고 평가서에 넣을 내용을 만듦. o { usedMin, landedAt } → { html, profit, title } 또는 null */
  finish(rep, o) {
    const u = this.run; if (!u) return null; const { m } = u, r = result(m, this.rates, { ...u, rep, ...o });
    if (r.status === 'abort') return { html: `<div class="pl-box"><h3>🏢 임무: ${m.title}</h3><p>착륙하기 전에 끝내서 <b>손익에 반영하지 않았습니다.</b> '같은 비행 다시'를 누르면 이 임무를 처음부터 다시 할 수 있습니다.</p></div>`, profit: null, title: m.title };
    const { promoted } = commit(this.st, m, r, { at: o.landedAt, date: rep.date, start: u.start, score: rep.overall }); this.save();
    this.active = null; this.run = null; this.sel = null;
    return { html: this.plHtml(m, r, promoted, u.start), profit: r.profit, title: m.title };
  }
  plHtml(m, r, promoted, start) {
    const b = r.budget, d = r.profit - b.profit, S = { ok: '임무 완료', divert: '회항 — 다른 공항에 착륙', crash: '사고 — 임무 실패' }[r.status];
    // 차이 설명: 계획보다 나빠진 항목 중 큰 것 둘, 좋아진 항목 중 큰 것 하나
    const v = Object.entries(ACCOUNTS).map(([k, a]) => [a[0], (a[1] === 'rev' ? 1 : -1) * (r.lines[k] - b.lines[k])]).sort((x, y) => x[1] - y[1]), why = [...v.slice(0, 2).filter(q => q[1] <= -5e4), ...v.slice(-1).filter(q => q[1] >= 5e4)].map(([n, q]) => `${n} ${q > 0 ? '+' : '−'}${man(Math.abs(q))}`);
    const row = (n, c, cost, k = '') => { const x = c[1] - c[0], good = cost ? -x : x; return `<tr class="${k}"><td>${n}</td><td>${th(c[0])}</td><td>${th(c[1])}</td><td class="${cls(good)}">${x ? (x > 0 ? '+' : '−') + Math.abs(Math.round(x / 1000)).toLocaleString('ko-KR') : '-'}</td></tr>`; };
    const late = r.delay <= 0 ? '예정보다 빠르거나 정각' : `예정보다 ${r.delay}분 늦음${r.delay <= ONTIME ? ' (정시로 인정)' : ''}`;
    return `<div class="pl-box"><div class="pl-head"><h3>🏢 ${m.title} · ${S}</h3><div class="pl-sum"><span>영업이익 <b class="${cls(r.profit)}">${man(r.profit)}</b></span><span>계획 대비 <b class="${cls(d)}">${d > 0 ? '+' : ''}${man(d)}</b></span><span>이익률 <b>${pct(r.margin)}</b></span></div></div>
      ${promoted ? `<p class="pl-up">🎖 <b>${promoted}</b>(으)로 승급했습니다. 새 임무가 열렸습니다.</p>` : ''}
      <div class="stats"><span>보너스 <b class="${r.goalOk ? 'ok-t' : 'warn-t'}">${r.goalOk ? '달성' : goalOpen(m.goal, start) ? '미달성' : '대상 아님'}</b> (${goalText(m.goal)})</span>${r.status === 'crash' ? '' : `<span>도착 <b>${late}</b></span>`}<span>승객 만족도 <b>${m.pax ? r.sat + '점' : '-'}</b></span><span>경력 점수 <b>+${r.xp}</b></span><span>현금 잔액 <b class="${this.st.cash < 0 ? 'bad-t' : ''}">${man(this.st.cash)}</b></span></div>
      ${why.length ? `<p class="small">계획과 달라진 주된 이유: ${why.join(' · ')}</p>` : ''}
      <table class="pl"><tr><th>계정 <small>(천원)</small></th><th>계획</th><th>실적</th><th>차이</th></tr>${statement([b, r], row)}</table>
      ${start === 'gate' ? '' : '<p class="muted small">직접 비행하지 않은 구간은 계획대로 운항한 것으로 계산했습니다.</p>'}</div>`;
  }

  /* ── 경영 실적 ── */
  showBiz() {
    const st = this.st, t = st.tot, s = summarize(t.lines), R = this.rates, D = defaultRates();
    $('bizSum').innerHTML = [`현금 <b class="${st.cash < 0 ? 'bad-t' : ''}">${man(st.cash)}</b> <small>자본금 ${man(CAPITAL)}</small>`, `누적 영업이익 <b class="${cls(s.profit)}">${man(s.profit)}</b>`, `영업이익률 <b>${pct(s.margin)}</b>`,
      `탑승률 <b>${t.seats ? pct((t.paxSold || 0) / t.seats) : '-'}</b>`, `정시 도착률 <b>${t.n ? pct(t.onTime / t.n) : '-'}</b>`, `사고 <b>${t.crash}회</b>`].map(q => `<span>${q}</span>`).join('');
    $('bizPl').innerHTML = `<tr><th>계정 <small>(천원)</small></th><th>누적</th><th>매출 대비</th><th>1회 평균</th></tr>` + (t.n ? statement([s], (n, [v], cost, k = '') => `<tr class="${k}"><td>${n}</td><td>${th(v)}</td><td>${s.rev ? pct(v / s.rev) : '-'}</td><td>${th(v / t.n)}</td></tr>`) : '<tr><td colspan="4" class="muted">아직 마친 임무가 없습니다.</td></tr>');
    const F = { ok: '정상', divert: '회항', crash: '사고' };
    $('bizLog').innerHTML = '<tr>' + ['날짜', '임무', '노선', '승객', '결과', '지연(분)', '접지(fpm)', '평가', '매출', '비용', '영업이익', '계획 대비'].map(h => `<th>${h}</th>`).join('') + '</tr>' + (st.log.length ? st.log.map(e => { const q = summarize(e.lines), d = e.profit - e.plan;
      return `<tr><td>${new Date(e.date).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}</td><td>${e.title}</td><td>${short(e.dep)}→${short(e.dest)}</td><td>${e.pax}</td><td class="${e.status === 'ok' ? '' : 'bad-t'}">${F[e.status]}</td><td>${e.status === 'crash' ? '-' : Math.max(0, e.delay)}</td><td>${e.fpm ?? '-'}</td><td>${e.score}</td><td>${th(q.rev)}</td><td>${th(q.rev - q.profit)}</td><td class="${cls(e.profit)}">${th(e.profit)}</td><td class="${cls(d)}">${th(d)}</td></tr>`; }).join('') : '<tr><td colspan="12" class="muted">아직 기록이 없습니다.</td></tr>');
    let g = ''; $('bizRates').innerHTML = Object.entries(RATES).map(([k, [n, , u, grp]]) => (grp !== g ? `<h4>${g = grp}</h4>` : '') + `<label class="fld${R[k] !== D[k] ? ' changed' : ''}"><span>${n}</span><input type="number" min="0" step="any" data-rate="${k}" value="${R[k]}"><small class="muted">${u}</small></label>`).join('');
    this.x.openBiz();
  }
  exportCsv() {
    const csv = '\ufeff' + plRows(this.st).map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n'), a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `airline-pl-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
  }
}
