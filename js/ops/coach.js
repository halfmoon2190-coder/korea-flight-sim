// 초보자 안내: 지금 상태를 보고 "다음에 할 일 하나"와 조종 방향을 쉬운 말로 정한다.
// 그래픽 · DOM을 쓰지 않으므로 tools/coachtest.js에서 안내만 보고 비행하는 시험을 할 수 있다.
import { routeStatus } from '../nav/reroute.js';
import { AC, leverToN1 } from '../sim/a320.js';
import { KT, FT, NM, DEG, clamp, wrap180, wrap360 } from '../sim/atmo.js';

const APP_V = ['G/S', 'G/S*', 'LAND', 'FLARE', 'ROLL OUT'];
const CLIMB_V = ['SRS', 'CLB', 'OP CLB'];
const FLAP = ['0', '1', '2', '3', 'FULL'];
// 접근 중 플랩을 내리는 거리(NM)
const FLAP_AT = [18, 13, 8, 6.5];
const GEAR_AT = 10;
/** 화면에 표시할 키: [키 이름, 조이스틱 배정을 찾을 동작 이름] */
const K = {
  up: ['↑', 'push'], down: ['↓', 'pull'], left: ['←', 'left'], right: ['→', 'right'],
  gear: ['G', 'gear'], flapD: ['F', 'flapDown'], flapU: ['R', 'flapUp'], ap: ['A', 'ap'], athr: ['Shift+A', 'athr'], appr: ['Shift+L', 'appr'],
  push: ['E', 'pushback'], taxi: ['J', 'autoTaxi'], park: ['N', 'parking'], brake: ['B', 'brake'], thrU: ['W', 'thrUp'], thrD: ['S', 'thrDown'],
  idle: ['1'], cl: ['2'], toga: ['4'], ab: ['K', 'autobrake'], rev: ['T', 'reverse'], arm: ['Shift+/'], sb: ['/', 'spoiler'], fd: ['D'], ff: ['='], route: ['Y', 'reroute'],
};

/** 접근 중 알맞은 속도(kt): 자동비행의 관리 속도와 같은 기준 */
export function approachSpeed(sp, lever) {
  return Math.round(lever >= 4 ? sp.vapp : lever === 3 ? sp.vls(3, false) + 8 : lever === 2 ? sp.vls(2, false) + 15 : lever === 1 ? Math.max(sp.vls(1, false) + 20, sp.greenDot - 25) : sp.greenDot);
}

export class Coach {
  constructor() { this.reset(); }
  reset() { this.skipped = new Set(); this.roll = null; this.step = null; this.fly = null; this.flyT = 0; this.flyNext = null; this.gd = 0; this.lastG = null; this.gaAdvice = this.high = false; this.offT = 0; }
  skip() { if (this.step) this.skipped.add(this.step.id); }

  /**
   * x: { ac, ap, sp, taxi, flown(이미 이륙했는지), warnings, atcWait, ff:{scale, auto, allowed}, lead(초) }
   * 결과: { step: {id, tone, title, text, keys, bar, hl, run, runLabel, alt}, fly: {text, keys, ok} | null }
   *  tone: do 할 일 · wait 기다림 · now 바로 지금 · warn 위험 · good 잘됨
   */
  update(dt, x) {
    this.dt = dt;
    const out = x.ac.wow ? (x.flown ? this.landed(x) : this.departure(x)) : this.airborne(x);
    this.step = this.warning(x) || out;
    // 비행경로각이 변하는 빠르기 (놓아야 할 때를 미리 알려 주기 위해)
    if (this.lastG !== null && dt > 0) this.gd += ((x.ac.fpa - this.lastG) / dt - this.gd) * Math.min(1, dt * 5);
    this.lastG = x.ac.fpa;
    // 조종 방향 안내는 깜빡이지 않도록 0.35초 이상 이어질 때만 바꿈 ('놓으세요'는 바로)
    const f = this.steer(x), key = f ? f.id : '';
    if (key === (this.fly?.id || '') || !f || f.ok) { this.fly = f; this.flyT = 0; }
    else if (key !== this.flyNext) { this.flyNext = key; this.flyT = 0; }
    else if ((this.flyT += dt) >= 0.35) { this.fly = f; this.flyT = 0; }
    return { step: this.step, fly: this.fly };
  }
  /** 건너뛰지 않은 할 일만 */
  todo(cond, id, title, text, o = {}) { return cond && !this.skipped.has(id) ? { id, tone: 'do', title, text, skip: true, ...o } : null; }

  /* ───────── 위험 경고 풀이 ───────── */
  warning(x) {
    const has = (id) => x.warnings.some(w => w.id === id), c = x.ac.ctl;
    const w = (id, title, text, keys) => ({ id: 'w' + id, tone: 'warn', title, text, keys });
    const slow = x.ac.ias < approachSpeed(x.sp, c.flapLever) - 5;
    if (has('STALL')) return w('STALL', '실속! 기수를 내리고 추력을 최대로', '속도가 너무 느려 날개가 비행기를 떠받치지 못합니다. ↑ 키로 기수를 내리고 4 키로 추력을 최대로 올리세요.', [K.up, K.toga]);
    if (has('TERRAIN')) return w('TERRAIN', '지형 접근! 바로 상승하세요', '이대로 가면 땅이나 산에 부딪힙니다. ↓ 키를 눌러 기수를 들고 4 키로 추력을 최대로 올리세요.', [K.down, K.toga]);
    if (has('OVERSPEED')) return w('OVER', '너무 빠릅니다', c.flapLever > 0 ? '지금 플랩 각도에서 낼 수 있는 최고 속도를 넘었습니다. S 키로 추력을 줄이거나 R 키로 플랩을 한 단 올리세요.' : 'S 키로 추력을 줄이고, / 키로 스피드브레이크를 펴세요.', c.flapLever > 0 ? [K.thrD, K.flapU] : [K.thrD, K.sb]);
    if (has('GEAR')) return { ...w('GEAR', '바퀴를 내리세요', '땅이 가까운데 바퀴(랜딩기어)가 내려오지 않았습니다.', [K.gear]), run: (A) => { if (!c.gearDown) A.act('gear'); } };
    if (has('SINK') && !x.ap.ap) return w('SINK', '너무 빨리 내려갑니다', '↓ 키를 톡톡 짧게 눌러 기수를 드세요.' + (slow ? ' 속도도 느리니 W 키로 추력을 올리세요.' : ''), slow ? [K.down, K.thrU] : [K.down]);
    return null;
  }

  /* ───────── 출발: 게이트 → 활주로 → 이륙 활주 ───────── */
  departure(x) {
    const { ac, ap, sp, taxi } = x, c = ac.ctl, st = taxi.active ? taxi.stage : null, kt = ac.gs / KT;
    const want = ac.toFlap === 2 ? 2 : 1;
    const ff = x.ff.allowed && x.ff.scale === 1 ? { keys: [K.ff], run: (A) => A.act('timeUp'), runLabel: '빨리 감기' } : {};
    // 이륙 활주
    if (c.lever >= AC.detents.MCT - 0.01 && !c.parking || kt > 45) {
      if (!this.roll && kt < 60) this.roll = { x: ac.pos.x, z: ac.pos.z, hdg: ac.heading };
      if (c.lever < 0.05 && kt > 30) return { id: 'rto', tone: 'warn', title: '이륙 중단: 브레이크를 누르세요', text: '추력을 줄였으므로 이륙을 멈춥니다. 완전히 설 때까지 B 키를 누르고 계세요.', keys: [K.brake] };
      const bar = { v: ac.ias, from: 0, to: sp.vr, label: `${Math.round(ac.ias)} / ${sp.vr} kt` };
      if (ac.ias >= sp.vr - 1) return this.rotate(x);
      if (ac.ias > sp.vr - 20) return { id: 'ready', tone: 'do', title: '곧 기수를 올립니다. 준비하세요', text: `속도가 ${sp.vr} kt가 되면 신호가 나옵니다. 그때 ↓ 키(스틱은 몸 쪽으로 당기기)를 누르세요.`, keys: [], bar, hl: 'pfd.spd' };
      return { id: 'roll', tone: 'wait', title: '이륙 활주 중', text: `활주로 가운데를 유지하세요. 속도계가 ${sp.vr} kt(파란 글자 R)가 되면 기수를 올립니다.`, keys: [], bar, hl: 'pfd.spd' };
    }
    this.roll = null;
    // 게이트 · 푸시백
    if (st === 'gate') return { id: 'push', tone: 'do', title: '푸시백을 요청하세요', text: '비행기는 스스로 후진하지 못합니다. 토잉카(견인차)가 뒤로 밀어 줍니다.', keys: [K.push], run: (A) => A.act('pushback'), hl: '#tpPush' };
    if (st === 'pushWait' || st === 'push') return { id: 'pushing', tone: 'wait', title: st === 'push' ? '토잉카가 밀고 있습니다' : '탑승교가 물러나는 중입니다', text: '조작하지 않아도 됩니다. 끝나면 다음 안내가 나옵니다.', keys: [], ...ff };
    const taxiing = st && ['pushed', 'taxi', 'hold'].includes(st);
    if (taxiing && !taxi.auto && kt < 0.5) {
      const t = this.todo(true, 'autoTaxi', '활주로까지 이동합니다', 'J 키를 누르면 초록 안내선을 따라 자동으로 갑니다. 직접 몰고 싶으면 N(주기 브레이크 해제) → W로 살짝 출발 → ← → 로 방향을 바꾸세요.', { keys: [K.taxi], run: (A) => A.act('autoTaxi'), runLabel: '자동 이동', hl: '#tpAuto' });
      if (t) return t;
    }
    // 이륙 준비 (이동 중에도 미리)
    const n = Math.abs(want - c.flapLever), dn = c.flapLever < want;
    const prep = this.todo(!ap.fd, 'fd', '비행 지시기(FD)를 켜세요', '이륙한 뒤 어느 쪽으로 조종할지 자세계에 초록 막대로 보여 줍니다.', { keys: [K.fd], run: (A) => A.fcu('fd'), hl: '#bFd' })
      || this.todo(n > 0, 'toFlap', `플랩을 ${want}단으로 맞추세요`, '플랩은 날개 뒤쪽 판입니다. 내리면 낮은 속도에서도 뜰 수 있습니다.', { keys: [dn ? K.flapD : K.flapU], times: n, run: (A) => A.setFlap(want), hl: 'sys.flap' })
      || this.todo(!c.sbArmed, 'toArm', '스포일러를 자동(ARM)으로 두세요', '이륙을 중단하거나 착륙했을 때 날개 위 판이 저절로 서서 멈추는 것을 돕습니다.', { keys: [K.arm], run: (A) => { if (!c.sbArmed) A.act('spoilerArm'); }, hl: 'sys.status' })
      || this.todo(c.autobrake !== 3, 'toAb', '오토브레이크를 MAX로 맞추세요', '이륙을 중단할 때 자동으로 가장 세게 멈추게 합니다.', { keys: [K.ab], times: 3 - c.autobrake, run: (A) => { while (c.autobrake !== 3) A.act('autobrake'); }, hl: 'sys.status' });
    if (prep) return prep;
    if (taxiing) {
      if (st === 'hold') return { id: 'hold', tone: 'wait', title: '활주로 앞에서 허가를 기다립니다', text: '정지선에서 잠시 기다리세요. 허가가 나면 다음으로 넘어갑니다.', keys: kt > 0.5 && !taxi.auto ? [K.brake] : [] };
      if (taxi.auto) return { id: 'taxiAuto', tone: 'wait', title: '활주로로 이동 중입니다', text: '이륙 준비는 끝났습니다. 활주로에 설 때까지 자동으로 갑니다.', keys: [], hl: null, ...ff };
      return { id: 'taxiMan', tone: 'wait', title: '초록 안내선을 따라가세요', text: '직선은 25 kt, 회전은 10 kt 이하가 좋습니다. 빨라지면 S로 추력을 줄이고 B로 멈춥니다.', keys: [K.left, K.right] };
    }
    if (st === 'lineup' && taxi.auto) return { id: 'lineup', tone: 'wait', title: '활주로에 정렬 중입니다', text: '비행기가 활주로 방향으로 서면 이륙합니다.', keys: [] };
    // 활주로에서
    if (x.atcWait) return { id: 'atc', tone: 'wait', title: '관제탑의 이륙 허가를 기다립니다', text: '무전에서 이륙 허가가 나오면 다음 안내로 넘어갑니다.', keys: [] };
    if (c.parking) return { id: 'unpark', tone: 'do', title: '주기 브레이크를 푸세요', text: '자동차의 주차 브레이크와 같습니다. 풀어야 달릴 수 있습니다.', keys: [K.park], run: (A) => { if (c.parking) A.act('parking'); }, hl: 'sys.status' };
    return { id: 'toga', tone: 'do', title: '추력을 최대로 올리세요', text: '활주로를 달리기 시작합니다. 달리는 동안 ← → 키로 활주로 가운데를 유지하세요.', keys: [K.toga], run: (A) => A.act('thrToga'), runLabel: '출발', hl: 'sys.lever' };
  }

  /** 기수 올리기: 땅에서부터 뜰 때까지 */
  rotate(x) {
    const p = x.ac.pitch, bar = { v: p, from: 0, to: 15, label: `기수 ${Math.max(0, p).toFixed(0)}° / 15°` };
    if (p < 9) return { id: 'rotate', tone: 'now', title: '지금! 기수를 올리세요', text: '↓ 키를 누르고 있다가 기수가 10°쯤 되면 떼세요. 놓으면 그 자세가 유지됩니다.', keys: [K.down], bar, hl: 'pfd.att' };
    if (p > 18) return { id: 'pitchHi', tone: 'now', title: '기수가 높습니다. 살짝 내리세요', text: '15° 근처가 알맞습니다.', keys: [K.up], bar, hl: 'pfd.att' };
    return { id: 'pitchOk', tone: 'good', title: '좋습니다. 키를 놓고 그대로 두세요', text: '기수 10~15°를 유지하면 비행기가 떠오릅니다.', keys: [], bar, hl: 'pfd.att' };
  }

  /* ───────── 비행 중 ───────── */
  airborne(x) {
    const { ac, ap, sp } = x, c = ac.ctl, g = ap.lastGuide, d = g ? g.toRwy / NM : 99, vsf = ac.vs / FT * 60;
    const inApp = APP_V.includes(ap.vert) || ap.armed.gs, climbing = CLIMB_V.includes(ap.vert) || ap.ga;
    const loc = ap.loc, final = loc && loc.u < (ac.raFt < 150 ? 2800 : 900) && loc.hdgDiff < 40 && -loc.u < 12 * NM && Math.abs(loc.locDev) < 5;
    if (ap.ga) { this.gaAdvice = this.high = false; for (const k of ['ap', 'ap2', 'nav', 'appr']) this.skipped.delete(k); }     // 복행 뒤에는 자동비행을 다시 권함
    // 뜬 직후
    if (this.roll || ap.ga || climbing && ac.raFt < 3000) {
      if (ac.raFt < 40 && !ap.ga && this.roll) return this.rotate(x);
      if (ap.ga && ac.raFt < 1500 && !ap.ap && ac.pitch < 8) return { id: 'gaPitch', tone: 'now', title: '다시 올라갑니다. 기수를 올리세요', text: '↓ 키로 기수를 12~15°까지 올리세요.', keys: [K.down], bar: { v: ac.pitch, from: 0, to: 15, label: `기수 ${ac.pitch.toFixed(0)}° / 15°` }, hl: 'pfd.att' };
      if (ap.ga && c.flapLever === 4) return { id: 'gaFlap', tone: 'do', title: '플랩을 한 단 올리세요', text: '공기 저항을 줄여 더 잘 올라가게 합니다.', keys: [K.flapU], run: (A) => A.setFlap(3), hl: 'sys.flap' };
      if (c.gearDown && vsf > 200) return { id: 'gearUp', tone: 'do', title: '올라가고 있습니다. 바퀴를 올리세요', text: '바퀴(랜딩기어)는 공기 저항이 커서 뜨자마자 접습니다.', keys: [K.gear], run: (A) => { if (c.gearDown) A.act('gear'); }, hl: 'sys.gear' };
      const s = this.todo(!ap.ap && !ap.failed && ac.raFt > 120, 'ap', '오토파일럿을 켜세요', '계획한 경로와 고도를 비행기가 스스로 따라갑니다. 직접 조종하고 싶으면 건너뛰세요.', { keys: [K.ap], run: (A) => { if (!ap.ap) A.fcu('ap'); }, hl: '#bAp' });
      if (s) return s;
    }
    const upAlt = ap.fcu.alt - ac.altFt;
    const powered = c.lever > AC.detents.CL + 0.01 && (this.roll || ap.ga || climbing);
    if (!powered && ac.raFt > 1500) this.roll = null;
    if (powered && ac.raFt > 1500) return { id: 'thrCl', tone: 'do', title: '추력 레버를 CL로 내리세요', text: '이륙용 최대 추력을 상승용으로 줄입니다. 이때부터 추력은 자동으로 조절됩니다.', keys: [K.cl], run: (A) => A.act('thrCl'), hl: 'sys.lever' };
    if (powered) return { id: 'initClimb', tone: 'wait', title: '상승 중입니다', text: '1,500 ft가 되면 추력을 줄입니다.', keys: [], bar: { v: ac.raFt, from: 0, to: 1500, label: `${Math.round(ac.raFt)} / 1,500 ft` }, hl: 'pfd.alt' };

    // 경로에서 벗어남 · 지나침 · 너무 높음
    const lost = this.lost(x); if (lost) return lost;
    if (ac.ctl.gearDown && !final && !inApp && d > 20 && ac.raFt > 2500) return { id: 'gearUp', tone: 'do', title: '바퀴를 올리세요', text: '착륙까지 아직 멉니다. 바퀴를 내린 채로는 느리고 연료도 많이 씁니다.', keys: [K.gear], run: (A) => { if (c.gearDown) A.act('gear'); }, hl: 'sys.gear' };

    // 레버가 CL보다 높으면 자동 추력이 멈춰 속도가 계속 올라가고, 강하도 제대로 되지 않음
    if ((ap.ap || ap.athr) && c.lever > AC.detents.CL + 0.01 && ac.raFt > 1500) return { id: 'thrClHi', tone: 'do', title: '추력 레버를 CL로 내리세요', text: '레버가 CL보다 높으면 자동 추력이 작동하지 않아 속도가 계속 올라갑니다.', keys: [K.cl], run: (A) => A.act('thrCl'), hl: 'sys.lever' };

    // 오토파일럿은 켰는데 추력이 최소: 그대로 두면 느려지다 가라앉음
    if (ap.ap && ac.raFt > 200 && c.lever < 0.05 && ap.vert !== 'FLARE') return { id: 'thrUp', tone: ac.ias < sp.vls(c.flapLever, ac.is1F) ? 'warn' : 'do', title: '추력 레버를 CL로 올리세요', text: '추력이 최소라 속도가 점점 줄어듭니다. 레버를 CL에 두면 자동 추력(A/THR)이 속도를 맞춥니다.', keys: [K.cl], run: (A) => A.act('thrCl'), hl: 'sys.lever' };
    if (ap.ap && inApp && ac.raFt > 200) {
      const s = this.todo(!ap.athr, 'athr', '자동 추력(A/THR)을 켜세요', '속도에 맞춰 추력을 자동으로 조절합니다.', { keys: [K.athr], run: (A) => { if (!ap.athr) A.fcu('athr'); }, hl: '#bAthr' });
      if (s) return s;
    }
    // 자동비행이 경로를 따라가고 있는지
    if (ap.ap && !inApp) {
      const s = this.todo(!ap.athr, 'athr', '자동 추력(A/THR)을 켜세요', '속도에 맞춰 추력을 자동으로 조절합니다.', { keys: [K.athr], run: (A) => { if (!ap.athr) A.fcu('athr'); }, hl: '#bAthr' })
        || this.todo(ap.plan && ['HDG', 'RWY TRK', 'GA TRK'].includes(ap.lat) && !ap.armed.loc, 'nav', '경로를 따라가게 하세요', '지금은 한 방향으로만 갑니다. 위쪽 HDG 칸의 [누름] 버튼을 클릭하면 계획한 경로를 따라갑니다.', { keys: [['HDG 누름']], run: (A) => A.fcu('hdgPush'), hl: '#fcu [data-f="hdgPush"]' });
      if (s) return s;
    }
    // 이륙 뒤 플랩 올리기
    if (c.flapLever > 0 && d > 18 && !inApp && ac.raFt > 1500 && (climbing || vsf > 300 || ac.altFt > (ap.plan?.iafAlt || 0) / FT + 500)) {
      const to = c.flapLever - 1, vMin = sp.vls(to, false) + 2;
      if (ac.ias >= vMin) return { id: 'flapUp' + to, tone: 'do', title: `플랩을 ${to ? to + '단으로' : '모두'} 올리세요`, text: '속도가 충분히 붙었습니다. 플랩을 접으면 저항이 줄어 더 빨라집니다.', keys: [K.flapU], run: (A) => A.setFlap(to), hl: 'sys.flap' };
      return { id: 'accel', tone: 'wait', title: '속도를 올리는 중입니다', text: `${Math.round(vMin)} kt가 되면 플랩을 올립니다.`, keys: [], bar: { v: ac.ias, from: vMin - 40, to: vMin, label: `${Math.round(ac.ias)} / ${Math.round(vMin)} kt` }, hl: 'pfd.spd' };
    }
    const tod = ap.plan && g ? ap.plan.todDistance(g.s) : null, iafFt = ap.plan ? Math.round(ap.plan.iafAlt / FT / 100) * 100 : 3000;
    // 강하 시작
    if (tod !== null && !final && tod < 1 * NM && ap.fcu.alt > iafFt + 100 && ac.altFt > iafFt + 200) {
      const s = this.todo(true, 'descend', '강하를 시작하세요', `위쪽 ALT 칸을 ${iafFt.toLocaleString()}으로 맞추고(마우스 휠, Shift를 누르면 1,000씩) [누름]을 클릭하세요. 아래 버튼을 누르면 한 번에 됩니다.`,
        { keys: [[`ALT ${iafFt}`], ['누름']], run: (A) => { ap.fcu.alt = iafFt; A.fcu('altPush'); }, runLabel: '강하 시작', hl: '#fAlt' });
      if (s) return s;
    }
    if ((d < 25 || final) && !climbing) { const s = this.approach(x, d, inApp, final); if (s) return s; }
    const ffx = x.ff.allowed && x.ff.scale === 1 ? { keys: [K.ff], run: (A) => A.act('timeUp'), runLabel: '빨리 감기' } : { keys: [] };
    if (!ap.ap) {
      const s = this.todo(!ap.failed && ac.raFt > 300 && !final, 'ap2', '오토파일럿을 켜면 쉽습니다', '한 번에 자동비행 · 자동 추력 · 경로 따라가기를 켭니다. 직접 조종하려면 건너뛰세요.',
        { keys: [K.ap], run: (A) => autoOn(A, x), runLabel: '자동비행 켜기', hl: '#bAp' });
      return s || { id: 'manual', tone: 'wait', title: '직접 조종 중입니다', text: ap.fd && ap.cmd.active ? '자세계의 초록 십자 막대에 노란 기호를 맞추면 경로를 따라갑니다.' : '키를 놓으면 지금 자세가 유지됩니다. ND(지도)의 초록 선이 계획 경로입니다. Y 키를 누르면 지금 위치에서 새 경로를 만듭니다.', keys: [], hl: 'pfd.att' };
    }
    if (Math.abs(upAlt) > 300 && (ap.vert === 'ALT' || ap.vert === 'V/S' && ap.fcu.vs * upAlt <= 0)) {
      const s = this.todo(true, 'altPush', upAlt > 0 ? '상승을 시작하세요' : '강하를 시작하세요', `목표 고도는 ${ap.fcu.alt.toLocaleString()} ft입니다. ALT 칸의 [누름]을 클릭하면 그 고도로 갑니다.`, { keys: [['ALT 누름']], run: (A) => A.fcu('altPush'), hl: '#fcu [data-f="altPush"]' });
      if (s) return s;
    }
    const ffText = x.ff.scale > 1 ? ` 지금 ${x.ff.scale}배 빨리 감는 중입니다.` : x.ff.allowed ? ' 지루하면 빨리 감기를 쓰세요.' : '';
    if (vsf > 400 || upAlt > 300 && ['CLB', 'OP CLB', 'SRS'].includes(ap.vert)) return { id: 'climb', tone: 'wait', title: '자동으로 상승 중입니다', text: `목표 고도 ${ap.fcu.alt.toLocaleString()} ft까지 올라갑니다.` + ffText, bar: { v: ac.altFt, from: 0, to: ap.fcu.alt, label: `${(Math.round(ac.altFt / 10) * 10).toLocaleString()} / ${ap.fcu.alt.toLocaleString()} ft` }, hl: 'pfd.alt', ...ffx };
    if (tod !== null && tod > 0) {
      const min = tod / Math.max(ac.gs, 60) / 60;
      return { id: 'cruise', tone: 'wait', title: '순항 중입니다', text: `강하 시작까지 약 ${min < 1.5 ? '1' : Math.round(min)}분 남았습니다.` + ffText + (x.ff.scale > 1 ? ' 강하 전에 정상 속도로 돌아옵니다.' : ''), hl: null, ...ffx };
    }
    return { id: 'descent', tone: 'wait', title: vsf < -400 ? '자동으로 강하 중입니다' : '도착 공항으로 가는 중입니다', text: `활주로까지 ${Math.round(d)} NM 남았습니다. 25 NM 안에 들어오면 착륙 준비를 시작합니다.` + ffText, hl: 'nd.map', ...ffx };
  }

  /** 경로 이탈: 원하면 지금 위치에서 새 경로를 만듦 (건너뛰면 다시 경로에 돌아올 때까지 묻지 않음) */
  lost(x) {
    const { ac, ap } = x, dt = this.dt || 0;
    const s = this.roll ? null : routeStatus(ac, ap);
    if (!s) { this.offT = 0; for (const w of ['off', 'high', 'past']) this.skipped.delete('route_' + w); return null; }
    if ((this.offT += dt) < (s.why === 'off' ? 15 : 5)) return null;
    const T = {
      off: [`경로에서 ${Math.round(s.nm)} NM 벗어났습니다`, '자유롭게 날아도 괜찮습니다. 목적지로 가고 싶으면 지금 위치에서 새 경로를 만드세요.'],
      high: ['이대로 내려가기에는 너무 높습니다', '활주로까지 남은 거리가 짧습니다. 돌아서 천천히 내려오는 새 경로를 만드세요.'],
      blocked: [`${ap.app.end.name} 활주로 앞에 산이 있습니다`, '이 방향으로는 자동착륙을 할 수 없습니다. 활주로 반대쪽에서 내리는 새 경로를 만드세요.'],
      past: ['목적지 활주로를 지나쳤습니다', '다시 돌아와 착륙할 수 있는 새 경로를 만드세요.'],
    }[s.why];
    return this.todo(true, 'route_' + s.why, T[0], T[1] + ' 아래 버튼을 누르면 자동비행까지 켭니다.', { keys: [K.route], run: (A) => { autoOn(A, x); A.act('reroute'); }, runLabel: '새 경로로 가기', hl: 'nd.map', alt: x.canDivert && s.why !== 'blocked' ? { label: '다른 공항으로', run: (A) => A.act('destMenu') } : undefined });
  }

  /* ───────── 접근 · 착륙 ───────── */
  approach(x, d, inApp, final) {
    const { ac, ap, sp } = x, c = ac.ctl, ra = ac.raFt, lv = c.flapLever, dPlan = d;          // dPlan: 계획 경로로 남은 거리 (복행하면 다시 길어짐)
    if (final) d = Math.max(0, Math.min(d, -ap.loc.u / NM));
    const alt = !ap.ap && !ap.failed && final && ra > 500 ? { label: '자동착륙에 맡기기', run: (A) => autoOn(A, x, true) } : null;
    // 접지 직전
    if (ra < 100 && final) {
      if (ap.ap && APP_V.includes(ap.vert)) return { id: 'autoland', tone: 'wait', title: '자동으로 착륙합니다. 손을 떼고 계세요', text: '바퀴가 닿으면 역추력 안내가 나옵니다.', keys: [], hl: 'pfd.ra' };
      if (ra > 50) return { id: 'flareSoon', tone: 'do', title: '활주로 끝 쪽 먼 곳을 보세요', text: '곧 기수를 살짝 들라는 신호가 나옵니다. 그때까지 지금 자세를 유지하세요.', keys: [], hl: 'pfd.ra' };
      if (ap.loc.u > 700 && ra > 40) return this.goAround('활주로를 너무 많이 지나쳐 멈출 거리가 부족합니다.');
      if (ra < 20 && c.lever > 0.02) return { id: 'retard', tone: 'now', title: '추력을 최소로!', text: '1 키를 누르고, 기수는 살짝 든 채로 유지하세요.', keys: [K.idle], hl: 'sys.lever' };
      // 높이에 맞는 내려가는 속도(m/s)보다 빠르면 당기고, 충분하면 그대로
      const want = -(0.55 + Math.max(0, ra) * FT * 0.13), eff = ac.vs + this.gd * DEG * ac.gs * 0.35;
      if (ac.pitch > 9.5 || eff > want + 1) return { id: 'flareHold', tone: 'good', title: '좋습니다. 그만 당기고 기다리세요', text: '이대로 바퀴가 닿을 때까지 자세를 유지하세요. 더 당기면 다시 떠오릅니다.', keys: [], hl: 'pfd.ra' };
      return { id: 'flare', tone: 'now', title: '기수를 살짝 드세요', text: '↓ 키를 살짝 당겨 내려가는 속도를 줄입니다. "좋습니다"가 나오면 놓으세요.', keys: [K.down], hl: 'pfd.ra' };
    }
    // 복행 권고: 낮은 고도에서 착륙 준비가 안 됨
    if (ra > 450 || ap.ap) this.gaAdvice = false;
    if (final && !ap.ap && ra < 400 && (this.gaAdvice || ac.vs < 0 && (ac.gearPos < 0.9 || lv < 3 || Math.abs(ap.loc.v) > 90 || ap.loc.u < 0 && Math.abs(ap.loc.gsDev) > 1.6 || ap.loc.u > 100))) {
      this.gaAdvice = true;
      return this.goAround('활주로와 맞지 않거나 바퀴 · 플랩이 준비되지 않았습니다.');
    }
    // 활공경로를 놓침: 너무 높은 채 활주로에 다가감 (자동비행도 위에서는 경로를 잡지 못함)
    const far = -ap.loc.u / NM;
    if (this.high && far > 2 && ap.loc.gsDev < 1 || dPlan > 9 || ['G/S*', 'G/S', 'LAND'].includes(ap.vert)) this.high = false;
    else if (final && ra > 400 && ra < 4500 && (inApp || !ap.ap) && (far < 0.5 || far < 5 && ap.loc.gsDev > (ap.ap ? 1.5 : 3))) this.high = true;
    if (this.high) return this.goAround('활주로가 가까운데 너무 높습니다. 한 바퀴 돌아 다시 접근합니다.', ap.ap);
    // 바퀴 · 플랩: 가까워지는 순서대로
    if (!c.gearDown && (d < GEAR_AT && lv >= 2 || d < 6) && ac.ias < AC.vle) return { id: 'gearDn', tone: 'do', title: '바퀴를 내리세요', text: '착륙할 준비를 합니다. 공기 저항이 커져 속도도 줄어듭니다.', keys: [K.gear], run: (A) => { if (!c.gearDown) A.act('gear'); }, hl: 'sys.gear', alt };
    if (lv < 4 && d < FLAP_AT[lv] && ra > 200) {
      const vmax = AC.configs[lv + 1].vfe - 4;
      if (ac.ias < vmax) return { id: 'flapDn' + (lv + 1), tone: 'do', title: `플랩을 ${FLAP[lv + 1]}${lv < 3 ? '단' : ''}으로 내리세요`, text: lv < 3 ? '천천히 날아도 떨어지지 않게 날개를 넓힙니다. 활주로에 가까워질수록 한 단씩 내립니다.' : '착륙용 최대 각도입니다. 이제 착륙 형태가 끝났습니다.', keys: [K.flapD], run: (A) => A.setFlap(lv + 1), hl: 'sys.flap', alt };
      const auto = ap.athr && ac.athrN1 !== null;
      return { id: 'slow', tone: auto && d > FLAP_AT[lv] - 2 ? 'wait' : 'do', title: '속도를 줄이는 중입니다', text: `${vmax} kt 아래에서 플랩을 내릴 수 있습니다. ` + (auto ? '잘 줄지 않으면 / 키로 스피드브레이크를 펴세요.' : 'S 키로 추력을 줄이세요.'), keys: auto ? [K.sb] : [K.thrD], bar: { v: vmax + 60 - ac.ias, from: 0, to: 60, label: `${Math.round(ac.ias)} → ${vmax} kt` }, hl: 'pfd.spd', alt };
    }
    if ((c.sbLever || 0) > 0 && (lv >= 3 || ra < 1500)) return { id: 'sbIn', tone: 'do', title: '스피드브레이크를 접으세요', text: '계속 펴 두면 속도가 너무 줄어듭니다.', keys: [K.sb], run: () => { c.sbLever = 0; }, hl: 'sys.status' };
    const s = this.todo(ap.ap && !inApp && !['HDG', 'GA TRK'].includes(ap.lat), 'appr', '자동 접근(APPR)을 켜세요', '활주로에서 나오는 전파(ILS)를 잡아 방향과 내려가는 각도를 자동으로 맞춥니다.', { keys: [K.appr], run: (A) => { if (!ap.armed.gs) A.fcu('appr'); }, hl: '#bAppr' })
      || this.todo(!ap.ap && final && !ap.athr && !ap.failed && c.lever <= AC.detents.CL + 0.01, 'athrMan', '자동 추력(A/THR)을 켜세요', '속도는 비행기가 알아서 맞춥니다. 키는 방향과 기수에만 신경 쓰면 됩니다.', { keys: [K.athr], run: (A) => { if (c.lever < 0.05) A.act('thrCl'); if (!ap.athr) A.fcu('athr'); }, hl: '#bAthr', alt })
      || this.todo(![1, 2].includes(c.autobrake), 'ldAb', '오토브레이크를 LO나 MED로 맞추세요', '바퀴가 닿으면 자동으로 브레이크가 걸립니다.', { keys: [K.ab], times: (1 - c.autobrake + 4) % 4, run: (A) => { while (c.autobrake !== 2) A.act('autobrake'); }, hl: 'sys.status', alt })
      || this.todo(!c.sbArmed, 'ldArm', '스포일러를 자동(ARM)으로 두세요', '바퀴가 닿으면 날개 위 판이 저절로 서서 비행기를 활주로에 눌러 줍니다.', { keys: [K.arm], run: (A) => { if (!c.sbArmed) A.act('spoilerArm'); }, hl: 'sys.status', alt });
    if (s) return s;
    const bar = { v: 25 - d, from: 0, to: 25, label: `활주로까지 ${d.toFixed(1)} NM` };
    if (ap.ap) return inApp ? { id: 'appWait', tone: 'wait', title: lv === 4 ? '착륙 준비 끝. 자동으로 내려갑니다' : '자동으로 접근 중입니다', text: lv === 4 ? '활주로가 앞에 보이는지 확인하세요. 착륙까지 자동으로 합니다.' : '활주로에 가까워지면 플랩과 바퀴를 내리라는 안내가 나옵니다.', keys: [], bar, hl: 'pfd.fma' } : null;
    if (!final) return null;
    return { id: 'handLand', tone: 'wait', title: lv === 4 && c.gearDown ? '활주로 시작 부분을 향해 내려가세요' : '활주로에 맞춰 접근하세요', text: '자세계의 분홍 마름모 2개가 가운데 오면 바른 길입니다. 아래 조종 안내를 따라 짧게 누르고 놓으세요.', keys: [], bar, hl: 'pfd.att', alt };
  }

  goAround(why, auto = false) {
    if (auto) return { id: 'goAround', tone: 'warn', title: '너무 높습니다. 다시 올라가세요(복행)', text: why + ' 4 키로 추력을 최대로 하면 자동으로 올라갑니다.', keys: [K.toga], run: (A) => A.act('thrToga'), runLabel: '복행하기' };
    return { id: 'goAround', tone: 'warn', title: '착륙이 어렵습니다. 다시 올라가세요(복행)', text: why + ' 4 키로 추력을 최대로 하고 ↓ 키로 기수를 올리세요. 실패가 아니라 안전한 선택입니다.', keys: [K.toga, K.down] };
  }

  /* ───────── 착륙 후 ───────── */
  landed(x) {
    const { ac, taxi } = x, c = ac.ctl, kt = ac.gs / KT, st = taxi.active ? taxi.stage : null;
    this.roll = null;
    if (taxi.stage === 'parked' || taxi.stage === 'done' && taxi.mode === 'in') return { id: 'parked', tone: 'good', title: '도착했습니다. 수고하셨습니다!', text: '잠시 뒤 운항 평가서가 나옵니다.', keys: [] };
    if (!c.rev && c.lever > 0.05 && kt > 40) return { id: 'idle', tone: 'now', title: '추력을 최소로!', text: '바퀴가 닿았습니다. 1 키로 추력을 줄여야 멈출 수 있습니다.', keys: [K.idle], hl: 'sys.lever' };
    if (!c.rev && kt > 80) return { id: 'rev', tone: 'now', title: '역추력을 켜세요', text: '엔진 바람을 앞쪽으로 보내 속도를 줄입니다. 활주로 가운데는 ← → 로 유지하세요.', keys: [K.rev], hl: 'sys.lever' };
    if (c.rev && kt < 65) return { id: 'revOff', tone: 'do', title: '역추력을 끄세요', text: '충분히 느려졌습니다.', keys: [K.idle], run: (A) => A.act('thrIdle'), hl: 'sys.lever' };
    if (kt > 40) return { id: 'braking', tone: c.autobrake ? 'wait' : 'do', title: c.autobrake ? '자동으로 감속 중입니다' : '브레이크를 누르고 계세요', text: c.autobrake ? '더 빨리 줄이려면 B 키를 누르세요.' : 'B 키를 누르는 동안만 브레이크가 걸립니다.', keys: [K.brake], bar: { v: 140 - kt, from: 0, to: 110, label: `${Math.round(kt)} kt → 30 kt` }, hl: 'pfd.spd' };
    if (st) {
      if (st === 'parking' && !taxi.auto && taxi.standRemain < 5) return { id: 'park', tone: 'do', title: kt > 0.5 ? '브레이크로 멈추세요' : '주기 브레이크를 거세요', text: '게이트에 도착했습니다. 멈춘 뒤 N 키를 누르면 운항이 끝납니다.', keys: [kt > 0.5 ? K.brake : K.park], ...(kt > 0.5 ? {} : { run: (A) => { if (!c.parking) A.act('parking'); } }), hl: 'sys.status' };
      if (taxi.auto) return { id: 'taxiIn', tone: 'wait', title: '게이트로 이동 중입니다', text: `게이트 ${taxi.stand?.name || ''}까지 자동으로 가서 멈춥니다.`, ...(x.ff.allowed && x.ff.scale === 1 ? { keys: [K.ff], run: (A) => A.act('timeUp'), runLabel: '빨리 감기' } : { keys: [] }) };
      return this.todo(true, 'autoTaxiIn', '게이트까지 이동합니다', 'J 키를 누르면 초록 안내선을 따라 자동으로 갑니다. 직접 몰려면 W로 살짝 움직이고 ← → 로 방향을 바꾸세요.', { keys: [K.taxi], run: (A) => A.act('autoTaxi'), runLabel: '자동 이동', hl: '#tpAuto' })
        || { id: 'taxiInMan', tone: 'wait', title: '초록 안내선을 따라가세요', text: '직선은 25 kt, 회전은 10 kt 이하가 좋습니다.', keys: [K.left, K.right] };
    }
    if (kt > 1) return { id: 'stop', tone: 'do', title: '완전히 멈추세요', text: 'B 키를 누르고 계세요. 멈추면 착륙이 끝납니다.', keys: [K.brake] };
    return { id: 'stopped', tone: 'good', title: '착륙 완료!', text: '잠시 뒤 결과가 나옵니다.', keys: [] };
  }

  /* ───────── 조종 방향 안내 (직접 조종할 때만) ───────── */
  steer(x) {
    const { ac, ap, sp } = x, c = ac.ctl;
    const f = (id, text, ...keys) => ({ id, text, keys });
    if (ac.wow) {
      // 활주로 가운데 유지
      let v = null, drift = 0;
      if (!x.flown && this.roll && ac.gs > 15 * KT) {
        const h = this.roll.hdg * DEG; v = (ac.pos.x - this.roll.x) * Math.cos(h) + (ac.pos.z - this.roll.z) * Math.sin(h); drift = Math.sin(wrap180(ac.track - this.roll.hdg) * DEG) * ac.gs;
      } else if (x.flown && ap.loc && ac.gs > 45 * KT && !ap.ap) { v = ap.loc.v; drift = ap.vdot || 0; }
      if (v === null) return null;
      const e = v + drift * 2.5;
      return e > 7 ? f('sl', '활주로 가운데로: 왼쪽으로 살짝', K.left) : e < -7 ? f('sr', '활주로 가운데로: 오른쪽으로 살짝', K.right) : null;
    }
    if (ap.ap || ac.raFt < 12 || this.step?.id === 'flareHold' || this.step?.tone === 'now' || this.step?.tone === 'warn') return null;
    const loc = ap.loc, gam = ac.fpa, final = loc && loc.u < (ac.raFt < 150 ? 2800 : 900) && loc.hdgDiff < 60 && -loc.u < 13 * NM && Math.abs(loc.locDev) < 8;
    let phi = null, g = null, why = '', spd = null;
    if (final && !CLIMB_V.includes(ap.vert)) {
      const trk = wrap360(loc.end.hdg + clamp(-loc.v * 0.05 - (ap.vdot || 0) * 0.9, -25, 25));
      const lim = ac.raFt < 200 ? 4 : 18;               // 땅 가까이에서는 날개를 수평에 가깝게
      phi = clamp(wrap180(trk - ac.track) * 2.5, -lim, lim);
      const low = ac.raFt < 150, path = Math.tan(3 * DEG) * loc.dGs, dh = path - loc.h;
      if (low) g = -3;
      else if (loc.gsDev < -0.35 && ac.raFt > 1800) { g = 0; why = '높이 유지'; }                         // 활공경로를 아래에서 기다림
      else { g = -3 + clamp(dh * 0.1, -2.2, 2.6); why = loc.gsDev > 0.25 ? '경로보다 높음' : loc.gsDev < -0.25 ? '경로보다 낮음' : ''; }
      spd = approachSpeed(sp, c.flapLever);
    } else if (ap.fd && ap.cmd.active) { phi = ap.cmd.phi; g = ap.cmd.gamma / DEG; if (!CLIMB_V.includes(ap.vert) && ap.vert !== 'OP DES') spd = ap.spdTarget; }
    if (phi === null) return null;
    const eb = phi - (ac.bank - ac.w.z / DEG * 0.6), eg = g - (gam + this.gd * 0.9), tag = why ? ` (${why})` : '';
    // 추력은 늦게 듣는다: 레버를 놓았을 때 앞으로 생길 가속까지 계산해서 '그만'을 미리 알림
    let hs = null, es = 0;
    if (spd && !(ap.athr && ac.athrN1 !== null)) {
      es = ac.ias - spd;
      const want = clamp(-es * 0.1, -1.3, 1.3), pred = (ap.accel || 0) + 0.06 * (leverToN1(c.lever, AC.n1IdleFlight) - ac.n1), e = want - pred;
      const band = this.fly && (this.fly.id === 'sd' || this.fly.id === 'su') ? 0.15 : 0.5;
      if (e < -band && c.lever > 0.01) hs = f('sd', `속도 줄이기 (${Math.round(ac.ias)} → ${Math.round(spd)} kt)`, K.thrD);
      if (e > band && c.lever < AC.detents.CL) hs = f('su', `속도 올리기 (${Math.round(ac.ias)} → ${Math.round(spd)} kt)`, K.thrU);
    }
    if (hs && (es > 14 || es < -8)) return hs;                     // 속도가 크게 벗어나면 속도부터
    if (Math.abs(eb) > (ac.raFt < 200 ? 2 : ac.raFt < 1500 ? 3.5 : 5)) return { ...(eb < 0 ? f('l', '왼쪽으로 살짝: 톡톡', K.left) : f('r', '오른쪽으로 살짝: 톡톡', K.right)), tap: true };
    if (Math.abs(eg) > (this.fly?.id[0] === 'u' || this.fly?.id[0] === 'd' ? 0.4 : 0.8)) return eg > 0 ? { ...f('u' + why, '기수 살짝 들기: 톡톡' + tag, K.down), tap: true } : { ...f('d' + why, '기수 살짝 내리기: 톡톡' + tag, K.up), tap: true };
    if (hs) return hs;
    return { id: 'ok', ok: true, text: '좋습니다. 키를 놓고 그대로 유지하세요', keys: [] };
  }
}

/** 자동비행 · 자동 추력 · 경로(또는 자동 접근)를 한 번에 켬 */
function autoOn(A, x, land = false) {
  const { ap, ac } = x, c = ac.ctl;
  if (c.lever > AC.detents.CL || c.lever < 0.05) A.act('thrCl');
  if (!ap.ap) A.fcu('ap');
  if (!ap.athr) A.fcu('athr');
  if (land) { if (!ap.armed.gs && !APP_V.includes(ap.vert)) A.fcu('appr'); }
  else if (ap.plan) A.fcu('hdgPush');
}
