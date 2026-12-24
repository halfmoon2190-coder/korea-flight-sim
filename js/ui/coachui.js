// 초보자 안내 화면: 할 일 창 · 가운데 큰 신호 · 조종 방향 · 계기 강조 테두리 · 계기 설명 풍선
import { clamp } from '../sim/atmo.js';
import { explain, explainFcu, hitRegion, regionOf } from './explain.js';

const HEAD = { do: '지금 할 일', wait: '잠시 기다리세요', now: '바로 지금!', warn: '주의', good: '좋습니다' };
const STICK = { pull: '스틱 당기기', push: '스틱 밀기', left: '스틱 왼쪽', right: '스틱 오른쪽' };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

export class CoachUI {
  /** api: { inst, dom, input, ctx(), active(), actions, onSkip(), beep(kind) } */
  constructor(api) {
    this.api = api; this.level = 'full'; this.step = null; this.sig = ''; this.mouse = null; this.hlEl = null; this.t = 0;
    const box = this.box = el('div'); box.id = 'coach'; box.hidden = true;
    this.head = el('div', 'co-head'); this.title = el('div', 'co-title'); this.text = el('div', 'co-text'); this.keys = el('div', 'co-keys');
    this.bar = el('div', 'co-bar'); this.fill = el('i'); this.barT = el('span'); this.bar.append(this.fill, this.barT); this.btns = el('div', 'co-btns');
    box.append(this.head, this.title, this.text, this.keys, this.bar, this.btns);
    const cue = this.cue = el('div'); cue.id = 'coachCue'; cue.hidden = true;
    const fly = this.fly = el('div'); fly.id = 'coachFly'; fly.hidden = true;
    const hl = this.hl = el('div'); hl.id = 'coachHl'; hl.hidden = true;
    const tip = this.tip = el('div', 'tip'); tip.id = 'exTip'; tip.hidden = true;
    document.body.append(box, fly, hl, tip); document.getElementById('toast').before(cue);
    window.addEventListener('pointermove', (e) => { this.mouse = { x: e.clientX, y: e.clientY, target: e.target, down: e.buttons > 0 }; this.hover(); });
    window.addEventListener('pointerdown', () => { this.tip.hidden = true; });
    document.addEventListener('pointerleave', () => { this.mouse = null; this.tip.hidden = true; });
  }
  setLevel(l) {
    this.level = l; this.sig = '';
    // 설명 풍선과 브라우저 기본 풍선이 겹치지 않게
    document.querySelectorAll('#fcu [title], #fcu [data-title]').forEach(b => {
      if (l !== 'off' && b.title) { b.dataset.title = b.title; b.removeAttribute('title'); } else if (l === 'off' && b.dataset.title) { b.title = b.dataset.title; delete b.dataset.title; }
    });
    if (l !== 'full') this.hide(); if (l === 'off') this.tip.hidden = true;
  }
  hide() { this.box.hidden = this.cue.hidden = this.fly.hidden = this.hl.hidden = true; this.step = null; this.sig = ''; this.mark(null); }

  /* ───────── 단계 안내 ───────── */
  keyCaps(keys, big) {
    const pad = this.api.input.padState.connected, map = this.api.input.settings.buttons;
    return keys.map(([k, a]) => {
      const w = el('span', 'co-key'); w.append(el('kbd', big ? 'big' : '', k));
      if (pad && a) { const b = Object.keys(map).find(i => map[i] === a), t = STICK[a] || (b !== undefined ? `버튼 ${b}` : ''); if (t) w.append(el('small', '', t)); }
      return w;
    });
  }
  show({ step, fly }) {
    if (this.level !== 'full' || !step) return this.hide();
    const sig = [step.id, step.title, step.text, step.keys?.map(k => k[0]).join(), step.times, !!step.run, step.runLabel, step.alt?.label, this.api.input.padState.connected].join('|');
    if (sig !== this.sig) {
      if (step.id !== this.step?.id && step.tone !== 'wait' && step.tone !== 'good') this.api.beep(step.tone);
      const urgent = step.tone === 'now' || step.tone === 'warn', fresh = step.id !== this.step?.id;
      this.sig = sig;
      this.box.className = step.tone; if (fresh && step.tone === 'do') { void this.box.offsetWidth; this.box.classList.add('fresh'); }
      this.head.textContent = HEAD[step.tone]; this.title.textContent = step.title; this.text.textContent = step.text || '';
      this.keys.replaceChildren(...this.keyCaps(step.keys || []));
      if (step.times > 1) this.keys.append(el('b', 'co-times', `× ${step.times}번`));
      const bs = [];
      const btn = (t, cls, f) => { const b = el('button', cls, t); b.onclick = () => { b.blur(); f(); }; bs.push(b); };
      if (step.run) btn((step.runLabel || '대신 하기') + ' ⏎', 'primary', () => this.run());
      if (step.alt) btn(step.alt.label, '', () => step.alt.run(this.api.actions));
      if (step.skip) btn('건너뛰기', 'ghost', () => this.api.onSkip());
      this.btns.replaceChildren(...bs); this.btns.hidden = !bs.length;
      this.cue.hidden = !urgent;                                             // 가운데 큰 신호는 바로 해야 할 때만 (잘하고 있다는 표시는 계기판 옆에)
      if (!this.cue.hidden) { this.cue.className = step.tone; this.cue.replaceChildren(...this.keyCaps(step.keys || [], true), el('div', 'cue-t', step.title)); }
      this.mark(step.hl);
    }
    this.step = step;
    this.bar.hidden = !step.bar;
    if (step.bar) { const { v, from, to, label } = step.bar; this.fill.style.width = clamp((v - from) / (to - from) * 100, 0, 100).toFixed(1) + '%'; this.barT.textContent = label; }
    if (step.id === 'flareHold' || step.id === 'pitchOk') fly = { id: step.id, ok: true, text: step.title, keys: [] };
    const fs = fly ? fly.id + fly.text : ''; if (fs !== this.flySig) { this.flySig = fs; if (fly) { this.fly.className = fly.ok ? 'ok' : ''; this.fly.replaceChildren(...this.keyCaps(fly.keys), el('span', '', fly.text)); } }
    this.fly.hidden = !fly || !this.cue.hidden;
    this.box.hidden = false; this.place();
  }
  /** 안내 창의 [대신 하기] (Enter) */
  run() { if (this.level === 'full' && this.step?.run && !this.box.hidden) { this.step.run(this.api.actions); return true; } return false; }

  /** 창 위치: 계기판 옆 빈 곳. 좁은 화면이면 계기판 위 왼쪽. 방향 힌트는 그 오른쪽 빈 곳 (바깥 시야를 가리지 않게) */
  place() {
    const L = this.api.inst.panelRect, W = window.innerWidth, H = window.innerHeight, b = this.box.style;
    let x = 10, w = 340, bottom = 10;
    if (L) {
      const left = L.x - 20, right = W - L.x - L.w - 20;
      if (left >= 250) w = Math.min(340, left); else if (right >= 250) { x = L.x + L.w + 10; w = Math.min(340, right); } else bottom = H - L.y + 26;
    }
    const s = `${x}|${w}|${bottom}`; if (s !== this.pos) { this.pos = s; b.left = x + 'px'; b.width = w + 'px'; b.bottom = bottom + 'px'; }
    if (!this.fly.hidden) {
      const used = Math.max(L ? L.x + L.w : 0, bottom > 10 ? 0 : x + w) + 10, room = L ? W - used - 10 : 0, f = this.fly.style;
      // 오른쪽에 자리가 없거나 3D 조종석(그 자리가 계기)이면 안내 창 바로 위
      const q = room >= 190 ? [Math.min(300, room), used, 10] : [w, x, bottom + this.box.offsetHeight + 8], fp = q.join('|');
      if (fp !== this.flyPos) { this.flyPos = fp; f.width = q[0] + 'px'; f.left = q[1] + 'px'; f.bottom = q[2] + 'px'; }
    }
    // 계기 강조 테두리
    const R = this.hlKey && !this.hlKey.startsWith('#') ? this.rect(regionOf(this.hlKey)) : null;
    this.hl.hidden = !R || this.step?.tone === 'wait';
    if (R) { const h = this.hl.style; h.left = R.x - 3 + 'px'; h.top = R.y - 3 + 'px'; h.width = R.w + 6 + 'px'; h.height = R.h + 6 + 'px'; }
  }
  mark(k) {
    this.hlEl?.classList.remove('coach-hl'); this.hlEl = null; this.hlKey = k || null;
    if (k?.startsWith('#')) { this.hlEl = document.querySelector(k); this.hlEl?.classList.add('coach-hl'); }
  }
  rect(r) {
    const L = this.api.inst.lay; if (!r || !L || !L[r[0]]) return null;
    const [px, py] = L[r[0]], S = L.S; return { x: px + r[1] * S, y: py + r[2] * S, w: r[3] * S, h: r[4] * S };
  }

  /* ───────── 계기 설명 풍선 ───────── */
  hover() {
    const m = this.mouse, tip = this.tip;
    if (!m || m.down || this.level === 'off' || !this.api.active()) { tip.hidden = true; return; }
    let d = null, onPanel = false;
    const f = m.target.closest?.('#fcu [data-f], #fcu .fcu-sec');
    if (f) d = explainFcu(f.dataset.f || f.dataset.k, this.api.ctx());
    else if (m.target === this.api.dom) {
      const L = this.api.inst.lay;
      if (L) for (const p of ['pfd', 'nd', 'sys']) {
        if (!L[p]) continue; const r = hitRegion(p, (m.x - L[p][0]) / L.S, (m.y - L[p][1]) / L.S);
        if (r) { d = explain(r[0], this.api.ctx()); onPanel = true; break; }
      }
    }
    if (!d) { tip.hidden = true; return; }
    const s = d.join('|'); if (s !== this.tipSig) { this.tipSig = s; tip.replaceChildren(...[['b', d[0]], ['span', d[1]], ['small', d[2]]].filter(q => q[1]).map(([t, x]) => el(t, '', x))); }
    tip.hidden = false;
    const W = window.innerWidth, H = window.innerHeight, w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = clamp(m.x + 16, 6, W - w - 6) + 'px'; tip.style.top = (onPanel ? Math.max(6, this.api.inst.panelRect.y - h - 8) : m.y + 22 + h > H - 6 ? Math.max(6, m.y - h - 14) : m.y + 22) + 'px';
  }
  tick(dt) { if ((this.t += dt) > 0.25) { this.t = 0; if (!this.tip.hidden) this.hover(); } }
}
