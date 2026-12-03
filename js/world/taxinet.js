// 유도로 네트워크: 공항 기하(활주로 · 평행 유도로 · 터미널)에서 지상 이동 경로 그래프를 자동 생성
// 순수 계산 모듈 (three.js 없음) — 브라우저와 Node 테스트에서 함께 사용
// 배치는 실제 공항을 단순화한 근사값입니다.

const STAND_FROM_FACE = 42;     // 터미널 벽 → 주기 위치(무게중심) 거리 m
const LANE_FROM_FACE = 95;      // 터미널 벽 → 계류장 통로 중심선 m
const SNAP = 40;

const sub = (a, b) => ({ x: a.x - b.x, z: a.z - b.z });
const dot = (a, b) => a.x * b.x + a.z * b.z;
const len = (a) => Math.hypot(a.x, a.z);
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
export const hdgOf = (d) => (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360;

/** 선분 p-q가 직사각형(중심 c, 축 u·v, 반길이 hu·hv)과 겹치는지 */
function segHitsRect(p, q, c, u, v, hu, hv) {
  const toL = (a) => { const d = sub(a, c); return { a: dot(d, u), b: dot(d, v) }; };
  const P = toL(p), Q = toL(q);
  // 슬랩(slab) 교차
  let t0 = 0, t1 = 1;
  for (const [s, e, h] of [[P.a, Q.a, hu], [P.b, Q.b, hv]]) {
    const d = e - s;
    if (Math.abs(d) < 1e-9) { if (Math.abs(s) > h) return false; continue; }
    let ta = (-h - s) / d, tb = (h - s) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

export class TaxiNet {
  /**
   * ap: { icao, geo: { elev, runways[{le,he,A,B,dir,center,L,W,twy}], terminals[{center,dir,rt,len,wid,v,apron}] } }
   */
  constructor(ap) {
    this.ap = ap;
    this.nodes = [];
    this.edges = [];
    this.adj = new Map();
    this.stands = [];
    this.holds = [];
    this.build();
  }

  addNode(x, z, kind, extra = {}) {
    const n = { id: this.nodes.length, x, z, kind, ...extra };
    this.nodes.push(n); this.adj.set(n.id, []);
    return n;
  }
  addEdge(a, b, kind, name) {
    const e = { id: this.edges.length, a: a.id, b: b.id, kind, name, len: Math.hypot(a.x - b.x, a.z - b.z) };
    this.edges.push(e);
    this.adj.get(a.id).push(e); this.adj.get(b.id).push(e);
    return e;
  }
  removeEdge(e) {
    e.dead = true;
    for (const id of [e.a, e.b]) { const l = this.adj.get(id); l.splice(l.indexOf(e), 1); }
  }
  other(e, id) { return this.nodes[e.a === id ? e.b : e.a]; }

  /** 유도로 선분 위 점을 노드로 끼워 넣기 (가까운 노드가 있으면 재사용) */
  splitAt(e, p) {
    const A = this.nodes[e.a], B = this.nodes[e.b];
    if (Math.hypot(p.x - A.x, p.z - A.z) < SNAP) return A;
    if (Math.hypot(p.x - B.x, p.z - B.z) < SNAP) return B;
    const n = this.addNode(p.x, p.z, A.kind, { rwy: A.rwy });
    this.removeEdge(e);
    this.addEdge(A, n, e.kind, e.name); this.addEdge(n, B, e.kind, e.name);
    return n;
  }

  /** 장애물(터미널 · 활주로)과 겹치는지 */
  blocked(p, q, ignoreRwys = []) {
    for (const t of this.terms) if (segHitsRect(p, q, t.center, t.dir, t.rt, t.len / 2 + 25, t.wid / 2 + 20)) return true;
    for (const r of this.ap.geo.runways) {
      if (ignoreRwys.includes(r)) continue;
      if (segHitsRect(p, q, r.center, r.dir, { x: -r.dir.z, z: r.dir.x }, r.L / 2 + 60, r.W / 2 + 25)) return true;
    }
    return false;
  }

  build() {
    const g = this.ap.geo;
    this.terms = g.terminals;
    const rws = g.runways;
    const rt = (r) => ({ x: -r.dir.z, z: r.dir.x });
    const pt = (r, u, v) => ({ x: r.A.x + r.dir.x * u + rt(r).x * v, z: r.A.z + r.dir.z * u + rt(r).z * v });
    const uOf = (r, p) => dot(sub(p, r.A), r.dir);
    const vOf = (r, p) => dot(sub(p, r.A), rt(r));

    // 1) 연결로 위치 (시단 A에서의 거리). 가까운 평행 활주로끼리는 위치를 맞춰 횡단로를 만듦
    const FR = [0.02, 0.2, 0.35, 0.5, 0.65, 0.8, 0.98];
    const us = new Map(rws.map(r => [r, r.twy ? FR.map(f => f * r.L) : []]));
    const parallel = (a, b) => {
      const d = Math.abs(((hdgOf(a.dir) - hdgOf(b.dir) + 540) % 360) - 180);
      return d < 4 && Math.abs(vOf(a, b.center)) < 700;
    };
    const pairs = [];
    for (let i = 0; i < rws.length; i++) for (let j = i + 1; j < rws.length; j++) {
      const a = rws[i], b = rws[j];
      if (!a.twy || !b.twy || !parallel(a, b)) continue;
      pairs.push([a, b]);
      const ub = us.get(b);
      const add = us.get(a).map(u => uOf(b, pt(a, u, 0))).filter(u => u > 0.015 * b.L && u < 0.985 * b.L);
      const keep = ub.filter((u, k) => k === 0 || k === ub.length - 1 || !add.some(x => Math.abs(x - u) < 150));
      us.set(b, [...keep, ...add].sort((x, y) => x - y));
    }

    // 2) 평행 유도로 · 연결로 · 활주로 노드 · 정지 위치(hold)
    this.rwyNodes = new Map();
    this.twyEdges = [];
    for (const r of rws) {
      if (!r.twy) continue;
      const s = r.twy.side, off = r.twy.off, letter = r.twy.name || 'A';
      const holdV = Math.min(off - 15, r.W / 2 + 62);
      let prevT = null;
      const list = [];
      us.get(r).forEach((u, k) => {
        const T = this.addNode(...Object.values(pt(r, u, s * off)), 'twy', { rwy: r });
        const H = this.addNode(...Object.values(pt(r, u, s * holdV)), 'hold', { rwy: r });
        const R = this.addNode(...Object.values(pt(r, u, 0)), 'rwy', { rwy: r, u });
        H.toward = R.id;
        this.holds.push(H);
        const nm = `${letter}${k + 1}`;
        this.addEdge(T, H, 'conn', nm); this.addEdge(H, R, 'conn', nm);
        if (prevT) this.twyEdges.push(this.addEdge(prevT, T, 'twy', letter));
        prevT = T;
        list.push(R);
      });
      this.rwyNodes.set(r, list);
    }
    // 3) 평행 활주로 사이 횡단로
    for (const [a, b] of pairs) {
      for (const Ra of this.rwyNodes.get(a)) {
        const Rb = this.rwyNodes.get(b).find(n => Math.hypot(n.x - Ra.x, n.z - Ra.z) < Math.abs(vOf(a, b.center)) + SNAP &&
          Math.abs(uOf(a, n) - Ra.u) < SNAP);
        if (!Rb) continue;
        const d = Math.hypot(Rb.x - Ra.x, Rb.z - Ra.z);
        const ha = Math.min(d / 2 - 5, a.W / 2 + 62) / d, hb = 1 - Math.min(d / 2 - 5, b.W / 2 + 62) / d;
        const Ha = this.addNode(...Object.values(lerp(Ra, Rb, ha)), 'hold', { rwy: a, toward: Ra.id });
        const Hb = this.addNode(...Object.values(lerp(Ra, Rb, hb)), 'hold', { rwy: b, toward: Rb.id });
        this.holds.push(Ha, Hb);
        const nm = this.adj.get(Ra.id)[0]?.name || 'X';
        this.addEdge(Ra, Ha, 'cross', nm); this.addEdge(Ha, Hb, 'cross', nm); this.addEdge(Hb, Rb, 'cross', nm);
      }
    }

    // 4) 터미널: 주기장(stand) · 계류장 통로 · 유도로 연결
    let pn = 1;
    const laneEnds = [];
    g.terminals.forEach((t, ti) => {
      const side = Math.sign(t.v) || 1;
      const out = { x: -t.rt.x * side, z: -t.rt.z * side };     // 터미널 → 활주로 쪽
      const face = { x: t.center.x + out.x * t.wid / 2, z: t.center.z + out.z * t.wid / 2 };
      const at = (u, d) => ({ x: face.x + t.dir.x * u + out.x * d, z: face.z + t.dir.z * u + out.z * d });
      const n = 7, gap = t.len / 8;
      const lane = [];
      const eL = this.addNode(...Object.values(at(-(t.len / 2 + 60), LANE_FROM_FACE)), 'apron');
      lane.push(eL);
      for (let k = 0; k < n; k++) {
        const u = (k - 3) * gap;
        const S = this.addNode(...Object.values(at(u, STAND_FROM_FACE)), 'stand', {
          name: g.terminals.length > 1 ? `${ti + 1}${k + 1}` : `${k + 1}`, hdg: hdgOf({ x: -out.x, z: -out.z }), term: ti,
        });
        const P = this.addNode(...Object.values(at(u, LANE_FROM_FACE)), 'apron');
        S.lane = P.id;
        this.addEdge(P, S, 'stand', 'stand ' + S.name);
        this.stands.push(S);
        lane.push(P);
      }
      const eR = this.addNode(...Object.values(at(t.len / 2 + 60, LANE_FROM_FACE)), 'apron');
      lane.push(eR);
      for (let k = 1; k < lane.length; k++) this.addEdge(lane[k - 1], lane[k], 'apron', 'apron');
      laneEnds.push({ t, nodes: [eL, eR], lane, out });
      // 계류장 → 유도로 연결 (양 끝 · 가운데). 각 유도로선에 수직으로
      for (const L of [eL, lane[4], eR]) {
        for (const r of rws) {
          if (!r.twy) continue;
          // 현재 남아 있는 해당 활주로 평행 유도로 선분 중 수선의 발이 놓이는 것
          const e = this.edges.find(e => !e.dead && e.kind === 'twy' && this.nodes[e.a].rwy === r && (() => {
            const A = this.nodes[e.a], B = this.nodes[e.b];
            const ab = sub(B, A), t0 = dot(sub(L, A), ab) / dot(ab, ab);
            return t0 >= 0 && t0 <= 1;
          })());
          if (!e) continue;
          const A = this.nodes[e.a], B = this.nodes[e.b], ab = sub(B, A);
          const foot = lerp(A, B, dot(sub(L, A), ab) / dot(ab, ab));
          const dist = Math.hypot(foot.x - L.x, foot.z - L.z);
          if (dist > 1300 || dist < 30) continue;
          if (this.blocked(L, foot)) continue;
          const F = this.splitAt(e, foot);
          this.addEdge(L, F, 'link', `P${pn++}`);
        }
      }
    });
    // 같은 줄에 놓인 계류장 통로 끝끼리 연결
    for (let i = 0; i < laneEnds.length; i++) for (let j = i + 1; j < laneEnds.length; j++) {
      let best = null;
      for (const a of laneEnds[i].nodes) for (const b of laneEnds[j].nodes) {
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        if (!best || d < best.d) best = { a, b, d };
      }
      if (best && best.d < 1600 && !this.blocked(best.a, best.b)) this.addEdge(best.a, best.b, 'apron', 'apron');
    }
  }

  nodeById(id) { return this.nodes[id]; }

  /** Dijkstra (이진 힙). toId가 있으면 도착 시 중단. 주기장은 목적지일 때만 들어감(통과 금지), 활주로 횡단은 벌점 */
  tree(fromId, toId = null, opts = {}) {
    const dist = new Map([[fromId, 0]]), prev = new Map(), done = new Set();
    const h = [[0, fromId]];
    const push = (it) => { h.push(it); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
    const pop = () => {
      const top = h[0], last = h.pop();
      if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
      return top;
    };
    while (h.length) {
      const [d, id] = pop();
      if (done.has(id)) continue;
      done.add(id);
      if (id === toId) break;
      const nodeHere = this.nodes[id];
      if (nodeHere.kind === 'stand' && id !== fromId) continue;            // 주기장은 끝점
      for (const e of this.adj.get(id)) {
        const nb = e.a === id ? e.b : e.a;
        const node = this.nodes[nb];
        if (node.kind === 'stand' && toId !== null && nb !== toId) continue;
        if (node.kind === 'rwy' && nb !== toId && opts.noRwy?.(node)) continue;
        let w = e.len;
        if (e.kind === 'cross') w += 300;
        if (node.kind === 'rwy' && nb !== toId) w += 400;               // 활주로 횡단 벌점
        const nd = d + w;
        if (nd < (dist.get(nb) ?? Infinity)) { dist.set(nb, nd); prev.set(nb, { id, e }); push([nd, nb]); }
      }
    }
    return { fromId, dist, prev };
  }
  /** tree()의 결과에서 toId까지 경로 */
  extract(t, toId) {
    if (!t.dist.has(toId)) return null;
    const ids = [toId], edges = [];
    let cur = toId;
    while (cur !== t.fromId) { const p = t.prev.get(cur); edges.unshift(p.e); ids.unshift(p.id); cur = p.id; }
    return { ids, edges, nodes: ids.map(i => this.nodes[i]), dist: t.dist.get(toId) };
  }
  path(fromId, toId, opts = {}) { return this.extract(this.tree(fromId, toId, opts), toId); }

  /** 출발 활주로 끝(이륙 방향 시단 쪽) 활주로 노드 */
  lineupNode(r, endIsA) {
    const list = this.rwyNodes.get(r);
    if (!list) return null;
    const n = endIsA ? list[0] : list[list.length - 1];
    // 활주로 끝에서 450m 넘게 들어간 진입점뿐이면 (이륙 거리 부족) 게이트 출발 불가
    if (n.u !== undefined && (endIsA ? n.u : r.L - n.u) > 450) return null;
    return n;
  }

  /** 착륙 후 빠져나갈 활주로 노드: 진행 방향 앞쪽, 감속 가능한 첫 연결로 */
  exitNode(r, pos, dirSign, minAhead) {
    const list = this.rwyNodes.get(r);
    if (!list) return null;
    const u0 = dot(sub(pos, r.A), r.dir);
    const cand = list.filter(n => (n.u - u0) * dirSign >= minAhead);
    if (!cand.length) return dirSign > 0 ? list[list.length - 1] : list[0];
    cand.sort((a, b) => (a.u - b.u) * dirSign);
    return cand[0];
  }

  /** 경로의 유도로 이름 나열 (중복 제거) → "B, B7" */
  describe(edges) {
    const out = [];
    for (const e of edges) {
      if (['stand', 'apron'].includes(e.kind) || !e.name) continue;
      if (out[out.length - 1] !== e.name) out.push(e.name);
    }
    return out;
  }
}

/** 푸시백 경로: 주기장 S(터미널을 바라봄)에서 뒤로 밀어 통로 위 E에 진행방향 h1으로 정렬 */
export function pushbackCurve(S, P, alongDir) {
  const a = Math.hypot(P.x - S.x, P.z - S.z);
  const E = { x: P.x - alongDir.x * a * 0.8, z: P.z - alongDir.z * a * 0.8 };
  // 2차 베지어 S → P(제어점) → E
  const at = (t) => {
    const m = 1 - t;
    const x = m * m * S.x + 2 * m * t * P.x + t * t * E.x, z = m * m * S.z + 2 * m * t * P.z + t * t * E.z;
    // 진행(뒤로) 방향 = 접선, 기수 방향 = 반대
    const dx = 2 * m * (P.x - S.x) + 2 * t * (E.x - P.x), dz = 2 * m * (P.z - S.z) + 2 * t * (E.z - P.z);
    return { x, z, hdg: hdgOf({ x: -dx, z: -dz }) };
  };
  const length = a * 1.7;
  return { E, at, length };
}

/** 지형 평탄화용 띠(pad): 유도로 · 연결로가 지나는 곳 */
export function taxiPads(net) {
  const pads = [];
  for (const e of net.edges) {
    if (e.dead || e.kind === 'stand') continue;
    const A = net.nodes[e.a], B = net.nodes[e.b];
    const L = Math.max(1, e.len);
    pads.push({ cx: (A.x + B.x) / 2, cz: (A.z + B.z) / 2, dx: (B.x - A.x) / L, dz: (B.z - A.z) / L, hl: L / 2 + 50, hw: 70, blend: 500 });
  }
  return pads;
}
