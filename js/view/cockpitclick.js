// 3D 조종석 마우스 조작: 버튼 · 노브 · 레버 찾기(광선 계산), 강조 테두리, 도움말 풍선
// 실제 동작은 키보드와 같은 함수(api.act / api.fcu …)를 부른다.
import * as THREE from '../../vendor/three.module.min.js';
import { AC } from '../sim/a320.js';
import { clamp } from '../sim/atmo.js';

const PULL = '왼쪽 클릭: 누름 · 오른쪽 클릭: 당김 · 휠: 값 변경 (Shift 10배)';
const BLOCK = 0.04;      // 이만큼(m) 이상 앞에 다른 부품이 있으면 가려진 것으로 봄
const CLICK_PX = 5;      // 이보다 적게 움직이면 클릭, 더 움직이면 둘러보기

const scr = (h) => !!h && h.id.startsWith('scr:');      // 계기 화면: 누르는 곳이 아니라 설명만

export class CockpitControls {
  /** api: { ac, ap, enabled(), act(name), fcu(name, shift), setFlap(n), manual(), ndRange(), toast(text), click() } */
  constructor(cockpit, dom, api) {
    this.c = cockpit; this.dom = dom; this.api = api;
    this.mouse = null; this.hover = null; this.press = null; this.drag = null; this.acc = 0; this.confirmAt = 0; this.lookSig = ''; this.tipT = 0;
    this.ray = new THREE.Raycaster(); this.v = new THREE.Vector3(); this.m = new THREE.Matrix4();
    this.tip = document.createElement('div'); this.tip.id = 'cpTip'; this.tip.hidden = true; document.body.appendChild(this.tip);
    // capture: 시점 회전(camera.js)보다 먼저 받음. 레버 끌기 · 휠 · 더블클릭만 가로채고, 버튼 위에서 끌면 평소처럼 둘러보기
    const on = (t, f) => dom.addEventListener(t, f, { capture: true, passive: false });
    on('pointermove', (e) => this.onMove(e)); on('pointerdown', (e) => this.onDown(e)); on('pointerup', (e) => this.onUp(e));
    on('pointercancel', () => { this.press = this.drag = null; });
    on('pointerleave', () => { if (!this.drag) { this.mouse = null; this.set(null); } });
    on('wheel', (e) => this.onWheel(e));
    on('dblclick', (e) => { const h = this.live() && this.pickAt(e.clientX, e.clientY); if (h && !scr(h)) e.stopImmediatePropagation(); });
  }
  live() { return this.c.ready && this.c.root.visible && this.api.enabled(); }

  /* ── 찾기 ── */
  pickAt(x, y) {
    const cam = this.c.cam; cam.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2(x / window.innerWidth * 2 - 1, 1 - y / window.innerHeight * 2), cam);
    const { origin: o, direction: d } = this.ray.ray; let best = null, bt = Infinity;
    for (const h of this.c.hots) {
      let t; if (h.id.startsWith('scr:') && !this.api.explain) continue;
      if (h.grip) { const p = this.gripPos(h).sub(o); t = p.dot(d); if (t <= 0 || p.lengthSq() - t * t > h.r * h.r) continue; t -= h.r; }
      else {
        this.m.copy(h.m).invert(); const lo = o.clone().applyMatrix4(this.m), ld = d.clone().transformDirection(this.m);
        if (ld.z >= -1e-4) continue; t = -lo.z / ld.z;
        if (t <= 0 || Math.abs(lo.x + ld.x * t) > h.w / 2 || Math.abs(lo.y + ld.y * t) > h.h / 2) continue;
        if (scr(h)) h.uv = [(lo.x + ld.x * t) / h.w + 0.5, 0.5 - (lo.y + ld.y * t) / h.h];
      }
      if (t < bt) { bt = t; best = h; }
    }
    if (!best) return null;
    const hit = this.ray.intersectObjects(this.c.solid, false)[0];
    return hit && hit.distance < bt - BLOCK ? null : best;
  }
  gripPos(h) { return this.v.set(...h.off).applyMatrix4(h.grip.matrixWorld).clone(); }
  /** 화면 위치 (시험용) */
  screenOf(id) {
    const h = this.c.hots.find(q => q.id === id); if (!h) return null;
    const p = (h.grip ? this.gripPos(h) : new THREE.Vector3().setFromMatrixPosition(h.m)).project(this.c.cam);
    return { x: (p.x + 1) / 2 * window.innerWidth, y: (1 - p.y) / 2 * window.innerHeight, front: p.z < 1 };
  }

  /* ── 마우스 ── */
  onMove(e) {
    this.mouse = { x: e.clientX, y: e.clientY };
    if (!this.live()) return this.set(null);
    if (this.drag) { e.stopImmediatePropagation(); this.dragTo(e.clientY); return; }
    if (this.press) { if (Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > CLICK_PX) { this.press = null; this.set(null); } return; }
    if (e.buttons) return;
    this.set(this.pickAt(e.clientX, e.clientY));
  }
  onDown(e) {
    if (!this.live() || (e.button !== 0 && e.button !== 2)) return;
    this.mouse = { x: e.clientX, y: e.clientY };
    const h = this.pickAt(e.clientX, e.clientY); this.set(scr(h) ? null : h); this.press = null; if (!h || scr(h)) return;
    this.press = { h, x: e.clientX, y: e.clientY, button: e.button };
    if (e.button === 0 && DRAG[h.id]) { e.stopImmediatePropagation(); this.dom.setPointerCapture(e.pointerId); this.drag = { h, y: e.clientY, v: DRAG[h.id].get(this.api), moved: false }; }
  }
  onUp(e) {
    const p = this.press, d = this.drag; this.press = this.drag = null;
    if (d) e.stopImmediatePropagation();
    if (!p || !this.live() || (d && d.moved)) return;
    this.run(p.h.id, p.button === 2 ? 'alt' : 'click', 0, e.shiftKey);
  }
  dragTo(y) {
    const d = this.drag, dy = d.y - y; if (!d.moved && Math.abs(dy) <= CLICK_PX) return;
    d.moved = true; DRAG[d.h.id].set(this.api, d.v + dy * DRAG[d.h.id].k); this.showTip();
  }
  onWheel(e) {
    if (!this.live()) return; const h = this.pickAt(e.clientX, e.clientY); if (!h || !WHEEL.has(h.id)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const dy = (e.deltaY || e.deltaX) * (e.deltaMode ? 33 : 1); this.acc = Math.sign(dy) === Math.sign(this.acc) ? this.acc + dy : dy;     // 터치패드의 잔걸음은 모아서 한 칸
    if (Math.abs(this.acc) < 40) return; const s = this.acc < 0 ? 1 : -1; this.acc = 0; this.run(h.id, 'wheel', s, e.shiftKey);
  }

  /* ── 동작 ── */
  run(id, kind, s, shift) {
    const A = this.api, { ac } = A, c = ac.ctl, [g, k] = id.split(':');
    if (g === 'fcu') { if (kind === 'wheel') A.fcu(k + (s > 0 ? '+' : '-'), shift); else A.fcu(k + (kind === 'alt' ? 'Pull' : 'Push')); }
    else if (g === 'btn') { if (kind !== 'wheel') A.fcu(k); }
    else if (g === 'range') A.fcu(kind === 'wheel' ? (s > 0 ? 'ndUp' : 'ndDn') : kind === 'alt' ? 'ndDn' : 'ndUp');
    else if (g === 'ab') { const n = +k; c.autobrake = c.autobrake === n ? 0 : n; A.toast('오토브레이크 ' + ['끔', 'LO', 'MED', 'MAX'][c.autobrake]); }
    else if (g === 'gear') A.act('gear');
    else if (g === 'grav') {
      if (performance.now() - this.confirmAt > 3000) { this.confirmAt = performance.now(); A.toast('비상용입니다. 3초 안에 한 번 더 클릭하면 기어를 중력으로 내립니다', 3000); }
      else { this.confirmAt = 0; A.act('gravityGear'); }
    }
    else if (g === 'thr') {
      if (kind === 'wheel') THR.set(A, THR.get(A) + s * 0.03, 0.012);
      else if (k) { A.manual(); A.act(k); }
      else if (c.rev) A.act('reverse');
      else return A.toast('추력 레버: 위아래로 끌거나, 옆 글자(TO GA · CL · 0)를 클릭하세요', 2500);
    }
    else if (g === 'flap') A.setFlap(kind === 'wheel' ? c.flapLever - s : k !== undefined ? +k : c.flapLever + (kind === 'alt' ? -1 : 1));
    else if (g === 'sb') {
      if (kind === 'wheel') SPD.set(A, (c.sbLever || 0) - s * 0.5); else if (k !== undefined) SPD.set(A, +k); else A.act(kind === 'alt' ? 'spoilerArm' : 'spoiler');
    }
    else if (g === 'park') A.act('parking');
    else if (g === 'stick') { if (A.ap.ap) A.ap.disconnect('조종간 버튼 — AP 해제'); else return A.toast('AP가 이미 꺼져 있습니다. 조종은 방향키나 조이스틱으로 합니다', 2500); }
    A.click(); this.showTip();
  }

  /* ── 표시 ── */
  set(h) {
    if (h === this.hover && !scr(h)) { if (h) this.placeTip(); return; }
    this.hover = h; this.dom.style.cursor = h && !scr(h) ? (DRAG[h.id] ? 'ns-resize' : 'pointer') : '';
    if (h) this.showTip(); else this.tip.hidden = true;
  }
  showTip() {
    const h = this.hover; if (!h || !this.mouse) return; const d = scr(h) ? this.api.explain(h.id.slice(4), h.uv) : info(h.id, this.api); if (!d) { this.tip.hidden = true; return; } const [title, state, how] = d;
    this.tip.replaceChildren(...[['b', title], ['span', state], ['small', how]].filter(q => q[1]).map(([t, x]) => { const el = document.createElement(t); el.textContent = x; return el; }));
    this.tip.hidden = false; this.placeTip();
  }
  placeTip() {
    const t = this.tip, W = window.innerWidth, H = window.innerHeight, w = t.offsetWidth, h = t.offsetHeight, { x, y } = this.mouse;
    t.style.left = clamp(x + 16, 6, W - w - 6) + 'px'; t.style.top = (y + 22 + h > H - 6 ? y - h - 14 : y + 22) + 'px';
  }
  /** 매 프레임: 시선이 바뀌면 다시 찾고, 강조 테두리를 맞춤 */
  update(dt) {
    const c = this.c; if (!c.ready) return;
    if (!this.live()) { this.press = this.drag = null; this.set(null); if (c.mark) c.mark.visible = false; return; }
    const r = c.cam, sig = [r.rotation.x, r.rotation.y, r.fov].map(v => v.toFixed(3)).join();
    if (sig !== this.lookSig) { this.lookSig = sig; if (this.mouse && !this.press && !this.drag) this.set(this.pickAt(this.mouse.x, this.mouse.y)); }
    if ((this.tipT += dt) > 0.25) { this.tipT = 0; if (this.hover) this.showTip(); }
    const h = this.hover, k = c.mark; k.visible = !!h && !scr(h); if (!k.visible) return;
    if (h.grip) { k.position.copy(this.gripPos(h)); k.quaternion.copy(r.quaternion); k.scale.set(h.r * 2, h.r * 2, 1); }
    else { h.m.decompose(k.position, k.quaternion, k.scale); k.scale.set(h.w, h.h, 1); }
  }
}

/* ── 레버 ── */
const THR = {
  k: 1 / 280, get: (A) => A.ac.ctl.rev ? 0 : A.ac.ctl.lever,
  set(A, v, snap = 0.025) { const c = A.ac.ctl; A.manual(); c.rev = false; c.revAmt = 0; v = clamp(v, 0, 1); for (const d of [0, AC.detents.CL, AC.detents.MCT, 1]) if (Math.abs(v - d) < snap) v = d; c.lever = v; },
};
const FLAP = { k: 1 / -45, get: (A) => A.ac.ctl.flapLever, set: (A, v) => { const n = clamp(Math.round(v), 0, 4); if (n !== A.ac.ctl.flapLever) A.setFlap(n); } };
const SPD = { k: 1 / -160, get: (A) => A.ac.ctl.sbLever || 0, set: (A, v) => { const n = clamp(Math.round(v * 2) / 2, 0, 1); if (n !== (A.ac.ctl.sbLever || 0)) { A.ac.ctl.sbLever = n; A.toast('스피드브레이크 ' + n * 100 + '%'); } } };
const DRAG = { thr: THR, flap: FLAP, sb: SPD };
const WHEEL = new Set(['fcu:spd', 'fcu:hdg', 'fcu:alt', 'fcu:vs', 'range', 'thr', 'flap', 'sb']);

/** [이름, 지금 상태, 조작법] */
function info(id, A) {
  const { ac, ap } = A, c = ac.ctl, f = ap.fcu, on = (b) => b ? '켜짐' : '꺼짐', [g, k] = id.split(':');
  const latMan = ['NAV', 'LOC*', 'LOC', 'LAND', 'ROLL OUT'].includes(ap.lat);
  switch (id) {
    case 'fcu:spd': return ['속도 (SPD)', f.spdMan ? '자동 관리 속도' : `목표 ${f.spd} kt`, PULL + ' — 누름: 자동 관리, 당김: 직접 지정'];
    case 'fcu:hdg': return ['방위 (HDG)', latMan ? '경로를 따라가는 중' : `목표 ${String(f.hdg).padStart(3, '0')}°`, PULL + ' — 누름: 경로 따라가기, 당김: 이 방위로'];
    case 'fcu:alt': return ['고도 (ALT)', `목표 ${f.alt.toLocaleString()} ft`, PULL + ' — 누름: 경로에 맞춰, 당김: 바로 상승·강하'];
    case 'fcu:vs': return ['승강률 (V/S)', ap.vert === 'V/S' ? `${f.vs > 0 ? '+' : ''}${f.vs} ft/분` : '사용 안 함', '왼쪽 클릭: 수평 비행 · 오른쪽 클릭: 현재 승강률 유지 · 휠: 값 변경'];
    case 'btn:ap': return ['오토파일럿 (AP1)', on(ap.ap), '클릭: 켜기/끄기'];
    case 'btn:athr': return ['오토스로틀 (A/THR)', on(ap.athr), '클릭: 켜기/끄기'];
    case 'btn:loc': return ['LOC (활주로 방향 전파)', on(ap.armed.loc || (ap.lat || '').startsWith('LOC')), '클릭: 활주로 방향만 맞추기'];
    case 'btn:appr': return ['APPR (자동 접근)', on(ap.armed.gs || ['G/S', 'G/S*', 'LAND'].includes(ap.vert)), '클릭: 활주로 방향과 강하각 모두 맞추기'];
    case 'btn:fd': return ['비행 지시기 (FD)', on(ap.fd), '클릭: 켜기/끄기'];
    case 'range': return ['지도 범위 (RANGE)', `${A.ndRange()} NM`, '휠 또는 클릭: 넓게 · 오른쪽 클릭: 좁게'];
    case 'gear': return ['랜딩기어 레버', c.gearDown ? '내림' : '올림', '클릭: 올림/내림 (지상에서는 올릴 수 없음)'];
    case 'grav': return ['기어 중력 비상 내림', '', '기어가 고장 났을 때만 · 두 번 클릭'];
    case 'thr': return ['추력 레버', c.rev ? `역추력 ${Math.round(c.revAmt * 100)}%` : ({ 0: 'IDLE', [AC.detents.CL]: 'CL', [AC.detents.MCT]: 'FLX/MCT', 1: 'TOGA' }[c.lever] || `${Math.round(c.lever * 100)}%`), c.rev ? '클릭: 역추력 끄기' : '위아래로 끌기 또는 휠'];
    case 'thr:thrToga': return ['TO GA (최대 추력)', '', '클릭: 이륙 · 복행 추력'];
    case 'thr:thrMct': return ['FLX / MCT', '', '클릭: 유연 이륙 · 최대 연속 추력'];
    case 'thr:thrCl': return ['CL (상승 · 자동 추력 자리)', '', '클릭: 이륙 후 보통 여기에 둡니다'];
    case 'thr:thrIdle': return ['0 (IDLE)', '', '클릭: 추력 최소'];
    case 'thr:reverse': return ['REV (역추력)', on(c.rev), '클릭: 켜기/끄기 (착륙 후 지상에서만)'];
    case 'flap': return ['플랩 레버', '현재 ' + ac.flapLabel, '위아래로 끌기 · 휠 · 클릭: 1단 내림 · 오른쪽 클릭: 1단 올림'];
    case 'sb': return ['스피드브레이크 레버', `${Math.round((c.sbLever || 0) * 100)}%${c.sbArmed ? ' · 지상 스포일러 ARM' : ''}`, '위아래로 끌기 · 휠 · 오른쪽 클릭: 착륙용 자동 펼침(ARM)'];
    case 'park': return ['주기 브레이크', c.parking ? '걸림' : '풀림', '클릭: 걸기/풀기'];
    case 'stick': return ['사이드스틱', '', '클릭: 빨간 버튼 (AP 해제)'];
  }
  if (g === 'ab') return [`오토브레이크 ${['', 'LO', 'MED', 'MAX'][k]}`, on(c.autobrake === +k), ['', '긴 활주로 · 부드러운 감속', '보통 착륙', '이륙 포기 대비 (이륙 전)'][k] + ' · 클릭: 켜기/끄기'];
  if (g === 'flap') return [`플랩 ${['0', '1', '2', '3', 'FULL'][k]}`, '현재 ' + ac.flapLabel, '클릭: 이 위치로'];
  if (g === 'sb') return [`스피드브레이크 ${['접음', '절반', '최대'][+k * 2]}`, '', '클릭: 이 위치로'];
  return [id, '', ''];
}
