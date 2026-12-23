// 목적지 변경 창: 공항 카드(활주로 · 거리 · 시간 · 남는 연료)
import { planTo, pickRunway, estimate } from '../nav/divert.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const ro = (w) => { const k = (w.charCodeAt(w.length - 1) - 0xac00) % 28; return k && k !== 8 ? '으로' : '로'; };
const windText = (o) => Math.abs(o.head) < 1 && Math.abs(o.cross) < 1 ? '' : ` · ${o.head >= 0 ? '맞바람' : '뒷바람'} ${Math.round(Math.abs(o.head))}kt`;

/**
 * x: { world, state, ground, mass, fuel, extra, now: { icao, rwy }, airports: [{ icao, short, options }], onPick(icao, rwy) }
 */
export function renderDest(box, x) {
  box.replaceChildren();
  const cards = x.airports.map(a => ({ a, pick: pickRunway(x.world, x.state, a.options, a.icao, x.ground), cur: a.icao === x.now.icao }));
  const near = cards.filter(c => c.pick).sort((p, q) => p.pick.plan.totalToRwy - q.pick.plan.totalToRwy)[0];
  for (const c of cards.sort((p, q) => q.cur - p.cur || (p.pick?.plan.totalToRwy ?? 9e9) - (q.pick?.plan.totalToRwy ?? 9e9))) {
    const { a, pick, cur } = c, card = el('div', 'dest-card' + (cur ? ' cur' : '')), head = el('div', 'dest-head');
    head.append(el('b', '', `${a.short} ${a.icao}`)); if (cur) head.append(el('span', 'badge', '지금 목적지')); if (c === near) head.append(el('span', 'badge near', '가장 가까움'));
    const sel = el('select'); sel.title = '착륙할 활주로';
    for (const o of a.options) {
      const op = new Option(`활주로 ${o.name}${o === pick?.opt ? ' (추천)' : ''}${o.blocked ? ' — 앞산 때문에 불가' : o.short ? ' — 짧음' : ''}${windText(o)}`, o.name); op.disabled = o.blocked; sel.add(op);
    }
    const info = el('div', 'dest-info'), btn = el('button', 'primary');
    const upd = () => {
      const opt = a.options.find(o => o.name === sel.value), plan = opt && (opt === pick?.opt ? pick.plan : planTo(x.world, x.state, opt, a.icao, x.ground)), same = cur && opt?.name === x.now.rwy;
      if (!plan) { info.textContent = '여기서는 갈 수 있는 경로를 찾지 못했습니다. 조금 더 올라간 뒤 다시 열어 주세요.'; info.className = 'dest-info no'; btn.disabled = true; btn.textContent = '갈 수 없음'; return; }
      const e = estimate(plan, x.mass, x.fuel, x.extra), fuel = { ok: `남는 연료 약 ${e.fuelLeft.toLocaleString()} kg (충분)`, low: `남는 연료 약 ${Math.max(0, e.fuelLeft).toLocaleString()} kg (빠듯함 — 바로 착륙해야 합니다)`, no: '연료가 모자랄 수 있습니다' }[e.level];
      info.textContent = `경로 ${Math.round(e.nm)} NM · 약 ${e.min}분 · ${fuel}`; info.className = 'dest-info ' + e.level;
      btn.disabled = same || !cur && e.level === 'no'; btn.textContent = same ? '이대로 가는 중' : cur ? `활주로 ${opt.name}로 변경` : `${a.short}${ro(a.short)} 변경`;
      btn.classList.toggle('primary', !btn.disabled);
    };
    sel.value = cur ? x.now.rwy : pick?.opt.name ?? a.options.find(o => !o.blocked).name;
    sel.onchange = upd; upd();
    btn.onclick = () => x.onPick(a.icao, sel.value);
    const row = el('div', 'dest-row'); row.append(sel, btn);
    card.append(head, info, row); box.append(card);
  }
}
