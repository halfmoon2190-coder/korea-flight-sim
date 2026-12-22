// 지상 활주(택시): 게이트 푸시백 → 유도로 → 활주로 정지선 → 정렬 / 착륙 후 활주로 이탈 → 게이트 주기
// 경로 안내 · 정지선(활주로 진입 허가) · 자동 지상 활주 · 지상 활주 평가
import { KT, clamp } from '../sim/atmo.js';
import { tillerMax } from '../sim/aircraft.js';
import { pushbackCurve, hdgOf } from '../world/taxinet.js';

const WB = 12.6;                 // 앞바퀴-주바퀴 거리 m
const V_MAX = 18, V_TURN = 10, V_SHARP = 6, V_STAND = 4;   // kt
const DECEL = 0.35;              // 자동 활주 감속 계획 m/s²
const MAIN_AFT = 1.5;            // 무게중심 → 주바퀴 m

const fwdOf = (hdg) => ({ x: Math.sin(hdg * Math.PI / 180), z: -Math.cos(hdg * Math.PI / 180) });
const rwyName = (r) => `${r.le}/${r.he}`;

export class Taxi {
  constructor(hooks = {}) {
    this.hooks = hooks;          // { atc(kind, data) → true면 관제가 허가를 내림, info(text), event(text, delta) }
    this.reset();
  }

  reset() {
    this.active = false; this.mode = null; this.stage = null;
    this.path = []; this.cum = []; this.holds = []; this.seg = 0; this.s = 0; this.xte = 0;
    this.auto = false; this.events = [];
    this.stand = null; this.net = null; this.ap = null;
    this.push = null; this.waitT = 0; this.clearPending = null;
    this.devT = 0; this.fastT = 0; this.latT = 0; this.once = new Set(); this.standRemain = null;
    this.taxiCleared = false; this.vacated = false;
  }

  /* ───────── 경로 ───────── */
  setPath(points, holds) {
    this.path = points;
    this.cum = [0];
    for (let i = 1; i < points.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
    this.total = this.cum[this.cum.length - 1];
    this.holds = holds;           // [{ s, node, rwy, cleared, kind: 'cross'|'lineup' }]
    this.seg = 0; this.s = 0;
  }
  /** 노드 경로 → 점 목록 + 정지선 */
  buildFromNodes(nodes, prefix = [], suffix = []) {
    const pts = [...prefix, ...nodes.map(n => ({ x: n.x, z: n.z, node: n })), ...suffix];
    // 겹치는 점 제거
    const clean = [];
    for (const p of pts) { const q = clean[clean.length - 1]; if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 1) clean.push(p); }
    const holds = [];
    let acc = 0;
    for (let i = 0; i < clean.length; i++) {
      if (i > 0) acc += Math.hypot(clean[i].x - clean[i - 1].x, clean[i].z - clean[i - 1].z);
      const n = clean[i].node;
      if (n && n.kind === 'hold' && clean[i + 1]?.node?.id === n.toward) holds.push({ s: acc, node: n, rwy: n.rwy, cleared: false, kind: 'cross' });
    }
    return { pts: clean, holds };
  }
  pointAt(s) {
    s = clamp(s, 0, this.total);
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < s) i++;
    const a = this.path[i - 1], b = this.path[i], L = this.cum[i] - this.cum[i - 1] || 1, t = (s - this.cum[i - 1]) / L;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, seg: i - 1 };
  }
  /** 다음 큰 방향 전환: { dist, angle(+오른쪽) } — 꼭짓점 앞뒤 20m 방향을 비교 (곡선 유도로의 촘촘한 꼭짓점도 감지) */
  nextTurn(from = this.s) {
    const W = 20;
    const turnAt = (i) => {
      const si = this.cum[i], a = this.pointAt(si - W), b = this.path[i], c = this.pointAt(si + W);
      const h1 = hdgOf({ x: b.x - a.x, z: b.z - a.z }), h2 = hdgOf({ x: c.x - b.x, z: c.z - b.z });
      return ((h2 - h1 + 540) % 360) - 180;
    };
    for (let i = 1; i < this.path.length - 1; i++) {
      if (this.cum[i] <= from + 1) continue;
      const d = turnAt(i);
      if (Math.abs(d) <= 20) continue;
      // 곡선이면 이어지는 꼭짓점 중 가장 크게 꺾이는 값
      let best = d;
      for (let j = i + 1; j < this.path.length - 1 && this.cum[j] < this.cum[i] + 2 * W; j++) { const dj = turnAt(j); if (Math.abs(dj) > Math.abs(best)) best = dj; }
      return { dist: this.cum[i] - from, angle: best };
    }
    return null;
  }
  nextHold() { return this.holds.find(h => !h.cleared && h.s > this.s - 6) || null; }

  /* ───────── 출발: 게이트 ───────── */
  setupDeparture(ap, stand, rwyGeo, endIsA) {
    this.reset();
    this.depName = endIsA ? rwyGeo.le : rwyGeo.he;
    this.ap = ap; this.net = ap.net; this.stand = stand;
    this.depRwy = rwyGeo; this.depEndIsA = endIsA;
    const L = this.net.lineupNode(rwyGeo, endIsA);
    if (!L) return false;
    const p = this.net.path(stand.lane, L.id);
    if (!p) return false;
    this.nodePath = p;
    // 첫 진행 방향 (푸시백 후 기수 방향)
    const P = this.net.nodes[stand.lane], N1 = p.nodes[1] || L;
    const along = { x: N1.x - P.x, z: N1.z - P.z }, al = Math.hypot(along.x, along.z);
    this.push = pushbackCurve(stand, P, { x: along.x / al, z: along.z / al });
    const dir = rwyGeo.dir, sg = endIsA ? 1 : -1;
    const tail = [{ x: L.x + dir.x * sg * 70, z: L.z + dir.z * sg * 70 }, { x: L.x + dir.x * sg * 140, z: L.z + dir.z * sg * 140 }];
    const { pts, holds } = this.buildFromNodes(p.nodes, [{ x: this.push.E.x, z: this.push.E.z }], tail);
    // 마지막 정지선 = 이륙 활주로 진입
    for (const h of holds) if (h.rwy === rwyGeo && h.node.toward === L.id) h.kind = 'lineup';
    this.setPath(pts, holds);
    this.lineupS = this.cum[pts.findIndex(q => q.node && q.node.id === L.id)] || this.total - 140;
    this.active = true; this.mode = 'out'; this.stage = 'gate';
    this.routeText = this.net.describe(p.edges);
    return true;
  }

  requestPushback() {
    if (!this.active || this.stage !== 'gate') return false;
    const approved = this.hooks.atc?.('pushback', { stand: this.stand }) ?? false;
    this.stage = 'pushWait'; this.waitT = Math.max(approved ? 4 : 1, this.stand.bridge ? 7 : 0);     // 탑승교가 물러날 때까지 기다림
    return true;
  }

  /* ───────── 도착: 활주로 이탈 → 게이트 ───────── */
  setupArrival(ap, rwyGeo, pos, dirSign, gsMs, stand) {
    this.reset();
    this.ap = ap; this.net = ap.net;
    if (!this.net.rwyNodes.get(rwyGeo)) return false;
    const minAhead = gsMs * gsMs / (2 * 1.1) + 30;
    let best = null;
    // 앞쪽 연결로 후보마다 게이트까지 경로를 구해 가장 짧은 것 (단, 너무 먼 출구는 감점)
    const list = this.net.rwyNodes.get(rwyGeo);
    const u0 = (pos.x - rwyGeo.A.x) * rwyGeo.dir.x + (pos.z - rwyGeo.A.z) * rwyGeo.dir.z;
    const stands = stand ? [stand] : this.net.freeStands?.length ? this.net.freeStands : this.net.stands;      // 다른 비행기가 없는 게이트만
    for (const R of list) {
      const ahead = (R.u - u0) * dirSign;
      if (ahead < minAhead && R !== (dirSign > 0 ? list[list.length - 1] : list[0])) continue;
      if (ahead < 0) continue;
      const tr = this.net.tree(R.id);
      for (const S of stands) {
        const p = this.net.extract(tr, S.id);
        if (!p) continue;
        const cost = p.dist + ahead * 0.6;
        if (!best || cost < best.cost) best = { R, S, p, cost };
      }
    }
    if (!best) return false;
    this.stand = best.S; this.nodePath = best.p; this.exitNode = best.R; this.landRwy = rwyGeo;
    const { pts, holds } = this.buildFromNodes(best.p.nodes, [{ x: pos.x, z: pos.z }]);
    this.setPath(pts, holds);
    this.active = true; this.mode = 'in'; this.stage = 'exit';
    this.routeText = this.net.describe(best.p.edges);
    this.standS = this.total;
    return true;
  }

  /* ───────── 매 물리 스텝 ───────── */
  /** 물리 계산 전: 자동 활주 조종 입력 */
  preStep(dt, ac) {
    if (!this.active) return;
    if (this.stage === 'push') { ac.ctl.parking = false; ac.ctl.brake = 0; ac.ctl.lever = 0; return; }
    if (this.auto && ac.wow && ['taxi', 'hold', 'exit', 'parking', 'lineup'].includes(this.stage)) this.autoControl(dt, ac);
  }
  /** 물리 계산 후: 푸시백은 위치를 직접 지정 (토잉카) */
  postStep(dt, ac) {
    if (!this.active || this.stage !== 'push') return;
    const pb = this.push;
    pb.t = Math.min(1, (pb.t || 0) + dt * 1.25 / pb.length);
    const tt = pb.t < 0.5 ? 2 * pb.t * pb.t : 1 - 2 * (1 - pb.t) * (1 - pb.t);   // 부드러운 출발 · 정지
    const p = pb.at(tt);
    const gh = ac.groundAt(p.x, p.z);
    ac.pos.set(p.x, gh + 3.3 - 0.40, p.z);
    ac.setAttitude(p.hdg, 0, 0);
    ac.vel.set(0, 0, 0); ac.w.set(0, 0, 0);
    ac.updateDerived();
    if (pb.t >= 1) {
      this.stage = 'pushed'; ac.ctl.parking = true;
      this.hooks.info?.('푸시백 완료 — 주기 브레이크 설정됨. 지상 활주 허가 후 N(주기 브레이크 해제) → 추력 살짝(W). 자동 활주: J');
      this.taxiCleared = this.hooks.atc?.('taxi', { route: this.routeText, rwy: this.depRwy, endIsA: this.depEndIsA }) ?? true;
    }
  }

  autoControl(dt, ac) {
    const c = ac.ctl;
    const gsKt = ac.gs / KT;
    // 목표 속도
    let vt = V_MAX;
    const turn = this.nextTurn();
    if (turn) {
      const vTurn = Math.abs(turn.angle) > 60 ? V_SHARP : V_TURN;
      vt = Math.min(vt, Math.sqrt((vTurn * KT) ** 2 + 2 * DECEL * Math.max(0, turn.dist - 15)) / KT);
    }
    const stopAt = this.stopPoint();
    if (stopAt !== null) {
      const d = stopAt - this.s;
      vt = Math.min(vt, d < 1.5 ? 0 : Math.sqrt(2 * DECEL * 0.8 * Math.max(0, d - 1.5)) / KT + (d > 6 ? 1.5 : 0));
      if (this.stage === 'parking') vt = Math.min(vt, V_STAND);
    }
    if (this.stage === 'exit' && gsKt > 25) { vt = Math.min(vt, 25); }
    // 조향: 주바퀴 기준 순수 추종(pure pursuit)
    const f = fwdOf(ac.heading);
    const rear = { x: ac.pos.x - f.x * MAIN_AFT, z: ac.pos.z - f.z * MAIN_AFT };
    const Ld = clamp(ac.gs * 2.2, 14, 30);
    // 목표점: 경로 위에서 주바퀴로부터 Ld 이상 떨어진 첫 점 (최소 선회반경 안쪽 목표 방지)
    let st = this.s + Ld * 0.5, tgt = this.pointAt(st);
    while (st < this.total && Math.hypot(tgt.x - rear.x, tgt.z - rear.z) < Ld) { st += 2; tgt = this.pointAt(st); }
    const dx = tgt.x - rear.x, dz = tgt.z - rear.z;
    const right = { x: -f.z, z: f.x };
    const alpha = Math.atan2(dx * right.x + dz * right.z, dx * f.x + dz * f.z);
    const delta = Math.atan(2 * WB * Math.sin(alpha) / Math.max(Ld, Math.hypot(dx, dz))) * 180 / Math.PI;
    if (Math.abs(alpha) > 0.6) vt = Math.min(vt, 4);           // 크게 꺾이는 중: 천천히
    c.roll = clamp(delta / tillerMax(gsKt), -1, 1);
    c.rudder = 0;
    // 속도: 추력 · 브레이크
    const e = vt - gsKt;
    if (vt <= 0.01) { c.lever = 0; c.brake = gsKt < 0.6 ? 1 : clamp(0.25 + gsKt * 0.08, 0, 1); }
    else if (e < -0.8) { c.lever = 0; c.brake = clamp(-e * 0.1, 0, 0.8); }
    else { c.brake = 0; c.lever = clamp(0.035 + e * 0.022 + (gsKt < 2 ? 0.05 : 0), 0, 0.26); }
    c.rev = false; c.parking = false;
  }

  /** 자동 활주가 멈춰야 할 경로 위치 (없으면 null) */
  stopPoint() {
    const h = this.nextHold();
    if (h) return h.s - 8;
    if (this.mode === 'out') return this.lineupS + 45;
    if (this.mode === 'in') return this.standS;
    return null;
  }

  /** 매 프레임(시간 가속 반영 dt): 진행 · 허가 · 평가 */
  update(dt, ac) {
    if (!this.active) return null;
    if (this.stage === 'pushWait') { this.waitT -= dt; if (this.waitT <= 0) { this.stage = 'push'; this.push.t = 0; this.hooks.info?.('푸시백 시작 — 토잉카가 기체를 밉니다'); } return null; }
    if (this.stage === 'gate' || this.stage === 'push') return null;
    // 진행 위치 (경로에 투영)
    let best = null;
    for (let i = Math.max(0, this.seg - 1); i < Math.min(this.path.length - 1, this.seg + 4); i++) {
      const a = this.path[i], b = this.path[i + 1];
      const abx = b.x - a.x, abz = b.z - a.z, L2 = abx * abx + abz * abz || 1;
      const t = clamp(((ac.pos.x - a.x) * abx + (ac.pos.z - a.z) * abz) / L2, 0, 1);
      const px = a.x + abx * t, pz = a.z + abz * t, d = Math.hypot(ac.pos.x - px, ac.pos.z - pz);
      if (!best || d < best.d - 0.5) best = { i, t, d, side: Math.sign(abx * (ac.pos.z - a.z) - abz * (ac.pos.x - a.x)) };
    }
    if (best) {
      const sNew = this.cum[best.i] + best.t * (this.cum[best.i + 1] - this.cum[best.i]);
      // 뒤로는 거의 돌아가지 않음 (모서리에서 구간이 번갈아 잡히는 것 방지)
      if (sNew > this.s - 3 || best.d > 25) { this.seg = best.i; this.s = sNew; }
      this.xte = best.d * best.side;
    }
    const gsKt = ac.gs / KT;
    if (this.stage === 'pushed' && !ac.ctl.parking && gsKt > 1) this.stage = 'taxi';
    if (this.stage === 'pushed' && this.auto) this.stage = 'taxi';

    // 정지선
    const h = this.nextHold();
    if (h) {
      const d = h.s - this.s;
      if (d < 70 && d > -4 && gsKt < 2.5) {
        this.waitT += dt;
        if (!h.requested && this.waitT > 1.2) {
          h.requested = true;
          const cleared = this.hooks.atc?.(h.kind === 'lineup' ? 'takeoff' : 'cross', { rwy: h.rwy, name: rwyName(h.rwy), arr: this.mode === 'in' });
          h.clearAt = this.waitT + (cleared ? 4 : 1.5);
          if (!cleared) this.hooks.info?.(h.kind === 'lineup' ? `활주로 ${this.depName || ''} 진입 — 정렬 후 이륙하세요` : `활주로 ${rwyName(h.rwy)} 횡단 — 좌우를 확인하고 건너세요`);
        }
        if (h.requested && this.waitT >= h.clearAt) { h.cleared = true; this.waitT = 0; }
        if (this.stage === 'taxi') this.stage = 'hold';
      } else this.waitT = 0;
      if (d < -3 && !h.cleared) {
        h.cleared = true;
        this.event(`정지선 무단 통과 (활주로 ${rwyName(h.rwy)} 침범)`, -25);
      }
    }
    if (this.stage === 'hold' && (!h || h.cleared)) this.stage = 'taxi';

    // 단계 전환
    if (this.mode === 'out') {
      if (this.s > this.lineupS - 5 && this.stage !== 'lineup') { this.stage = 'lineup'; this.hooks.info?.('활주로 정렬 — 이륙 허가가 나면 추력 TOGA(4) 또는 FLEX(3)'); }
      if (this.stage === 'lineup' && this.auto && gsKt < 0.5 && this.s > this.lineupS + 30) {
        this.auto = false; ac.ctl.parking = true;
        this.hooks.info?.('활주로 정렬 완료 — 자동 활주 끝. 이륙: N(주기 브레이크 해제) → TOGA(4) 또는 FLEX(3)');
        return 'aligned';
      }
      if (this.stage === 'lineup' && gsKt > 40) { this.active = false; this.stage = 'done'; return 'departed'; }
    } else {
      if (this.stage === 'exit') {
        const r = this.landRwy;
        const v = Math.abs((ac.pos.x - r.A.x) * -r.dir.z + (ac.pos.z - r.A.z) * r.dir.x);
        if (v > r.W / 2 + 45 && !this.vacated) { this.vacated = true; this.stage = 'taxi'; this.taxiCleared = this.hooks.atc?.('taxiIn', { stand: this.stand, route: this.routeText }) ?? true; return 'vacated'; }
      }
      // (안전장치) 이탈 판정이 안 됐어도 게이트 80m 앞이면 주기 단계로
      if ((this.stage === 'taxi' || this.stage === 'exit') && this.standS - this.s < 80) this.stage = 'parking';
      if (this.stage === 'parking') {
        // 정지 위치까지 남은 거리: 마지막 구간 방향으로 잰 부호 있는 거리 (지나치면 음수 — 경로 투영은 끝에서 멈추므로 따로 계산)
        const n = this.path.length, pe = this.path[n - 1], pa = this.path[n - 2];
        const lx = pe.x - pa.x, lz = pe.z - pa.z, ll = Math.hypot(lx, lz) || 1;
        const d = Math.min(this.standS - this.s, ((pe.x - ac.pos.x) * lx + (pe.z - ac.pos.z) * lz) / ll);
        this.standRemain = d;
        if (d < -4 && !this.once.has('over')) { this.once.add('over'); this.event('주기 위치를 지나쳐 정지', -3); }
        // 정지 위치 5m 앞부터는 (지나친 경우 포함) 멈추고 주기 브레이크를 걸면 주기 완료
        if (gsKt < 0.5 && d < 5) {
          if (this.auto) ac.ctl.parking = true;
          if (ac.ctl.parking) { this.stage = 'parked'; this.active = false; this.auto = false; return 'parked'; }
        }
      }
    }

    // 평가: 속도 · 선회 · 중심선
    if (ac.wow && this.stage !== 'lineup' && this.stage !== 'exit') {
      this.fastT = gsKt > 30 ? this.fastT + dt : 0;
      if (this.fastT > 4) this.event('지상 활주 속도 초과 (30kt 이상)', -5, 'fast');
      const lat = Math.abs(ac.gs * (ac.w?.y || 0));
      this.latT = lat > 0.3 * 9.81 && gsKt > 8 ? this.latT + dt : 0;
      if (this.latT > 0.8) this.event('너무 빠른 속도로 선회 (승객 불편)', -5, 'turn');
      const off = Math.abs(this.xte);
      this.devT = off > 12 ? this.devT + dt : 0;
      if (this.devT > 3) this.event('유도로 중심선에서 크게 벗어남', -5, 'dev');
      if (off > 45) this.event('유도로 이탈 (포장면 밖)', -15, 'off');
    }
    return null;
  }

  event(text, delta, key) {
    if (key) { if (this.once.has(key)) return; this.once.add(key); }
    this.events.push({ text, delta });
  }

  /** 안내 문구 · 지도용 상태 */
  status(ac) {
    const gsKt = Math.round(ac.gs / KT);
    const lines = [];
    const st = this.stage;
    const remain = Math.max(0, (this.mode === 'out' ? this.lineupS : this.standS) - this.s);
    const km = (m) => m >= 1000 ? (m / 1000).toFixed(1) + 'km' : Math.round(m) + 'm';
    if (st === 'gate') lines.push(`<b>게이트 ${this.stand.name}</b> · 푸시백 대기`, 'E 키(또는 아래 버튼): 푸시백 요청');
    else if (st === 'pushWait') lines.push(this.stand.bridge ? '탑승교 분리 · 푸시백 준비 중…' : '푸시백 승인 대기…');
    else if (st === 'push') lines.push('<b>푸시백 중</b> — 토잉카가 기체를 밀고 있습니다');
    else if (st === 'pushed') lines.push('<b>푸시백 완료</b>', this.taxiCleared ? 'N: 주기 브레이크 해제 → W: 추력 살짝 (자동 활주: J)' : '지상 활주 허가 대기');
    else {
      const dest = this.mode === 'out' ? `RWY ${this.depName || ''}` : `게이트 ${this.stand.name}`;
      lines.push(`<b>${dest}</b> 까지 ${km(remain)} · 경로 ${this.routeText.join(' → ') || '-'}`);
      const h = this.nextHold();
      if (st === 'hold' && h) lines.push(`<span class="warnc">정지선 대기</span> — 활주로 ${rwyName(h.rwy)} ${h.requested ? '허가 대기 중' : '정지하세요'}`);
      else if (h && h.s - this.s < 400) lines.push(`정지선(활주로 ${rwyName(h.rwy)})까지 ${km(h.s - this.s)} — 앞에서 정지`);
      else if (st === 'lineup') lines.push('활주로 정렬 — 이륙 허가 후 TOGA(4)/FLEX(3)');
      else if (st === 'parking') {
        const d = this.standRemain ?? (this.standS - this.s);
        lines.push(d < -4 ? `정지 위치를 <b>${Math.round(-d)}m</b> 지나침 — 그대로 정지 후 N(주기 브레이크)` : `정지 위치까지 <b>${Math.max(0, Math.round(d))}m</b> — 정지 후 N(주기 브레이크)`);
      }
      else if (st === 'exit') lines.push('감속 후 초록 안내선을 따라 활주로를 벗어나세요');
      const t = this.nextTurn();
      if (t && t.dist < 300 && st !== 'parking') lines.push(`${Math.round(t.dist)}m 앞 ${t.angle > 0 ? '오른쪽' : '왼쪽'} ${Math.abs(t.angle) > 60 ? '회전' : '방향 전환'}`);
      lines.push(`속도 <b>${gsKt}kt</b> (직선 ≤ 25kt · 회전 ≤ 10kt)${this.auto ? ' · <span class="okc">자동 활주</span>' : ''}`);
    }
    return lines.join('<br>');
  }
}
