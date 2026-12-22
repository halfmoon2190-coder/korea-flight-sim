// 3D 조종석 패널 그림 (캔버스 1장에 모두 그림 + 밤에 빛나는 글자 1장). 단위: mm
// 배치는 일반적인 측면 조종간 여객기를 참고해 단순화한 독자 디자인 (상표 · 로고 없음)
import * as THREE from '../../vendor/three.module.min.js';

export const ATLAS = 2048;
/** 영역: 왼쪽 위 px, 크기 mm, px/mm */
export const REG = {
  main: { x: 0, y: 0, w: 2300, h: 600, k: 0.89 },
  glare: { x: 0, y: 540, w: 2300, h: 100, k: 0.89 },
  over: { x: 0, y: 640, w: 720, h: 900, k: 1.1 },
  ped: { x: 800, y: 640, w: 460, h: 1060, k: 1.1 },
  side: { x: 1315, y: 640, w: 300, h: 1050, k: 0.7 },
  rear: { x: 1535, y: 640, w: 2300, h: 1900, k: 0.22 },
};
const PANEL = '#5b6976', EDGE = '#3f4a55', DARK = '#1d2126', LABEL = '#e8ecee';

class Pan {
  constructor(d, e, r) {
    this.d = d; this.e = e; this.r = r;
    for (const [c, s] of [[d, 1], [e, 0.5]]) { c.save(); c.setTransform(r.k * s, 0, 0, r.k * s, r.x * s, r.y * s); c.beginPath(); c.rect(0, 0, r.w, r.h); c.clip(); c.textBaseline = 'middle'; }
  }
  end() { this.d.restore(); this.e.restore(); }
  rect(x, y, w, h, col, r = 0) { const d = this.d; d.fillStyle = col; d.beginPath(); if (r) d.roundRect(x, y, w, h, r); else d.rect(x, y, w, h); d.fill(); return this; }
  line(x, y, w, h, col = EDGE, lw = 1.6, r = 3) { const d = this.d; d.strokeStyle = col; d.lineWidth = lw; d.beginPath(); d.roundRect(x, y, w, h, r); d.stroke(); return this; }
  text(t, x, y, s = 8, col = LABEL, align = 'center', glow = 'rgba(255,214,150,0.95)') {
    for (const [c, f] of [[this.d, col], [this.e, glow]]) { if (!f) continue; c.fillStyle = f; c.textAlign = align; c.font = `bold ${s}px Arial, sans-serif`; c.fillText(t, x, y); }
    return this;
  }
  lit(x, y, w, h, col) { this.rect(x, y, w, h, col); this.e.fillStyle = col; this.e.fillRect(x, y, w, h); return this; }
  screw(x, y, r = 3) { const d = this.d; d.fillStyle = '#8d979f'; d.beginPath(); d.arc(x, y, r, 0, 7); d.fill(); d.strokeStyle = '#3a434b'; d.lineWidth = 1; d.beginPath(); d.moveTo(x - r * 0.7, y - r * 0.5); d.lineTo(x + r * 0.7, y + r * 0.5); d.stroke(); return this; }
  /** 나사로 고정된 판 하나 */
  plate(x, y, w, h, col = PANEL, title = '') {
    this.rect(x, y, w, h, col, 4); const d = this.d, g = d.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, 'rgba(255,255,255,0.10)'); g.addColorStop(1, 'rgba(0,0,0,0.14)'); d.fillStyle = g; d.beginPath(); d.roundRect(x, y, w, h, 4); d.fill();
    this.line(x + 0.8, y + 0.8, w - 1.6, h - 1.6);
    if (w > 30 && h > 30) for (const [a, b] of [[7, 7], [w - 7, 7], [7, h - 7], [w - 7, h - 7]]) this.screw(x + a, y + b, 2.6);
    if (title) this.text(title, x + w / 2, y + 9, 8.5);
    return this;
  }
  /** 사각 버튼: 위쪽 표시 on = 색, 아래 글자 */
  btn(x, y, t, on = null, s = 20) {
    this.rect(x - s / 2 - 1.5, y - s / 2 - 1.5, s + 3, s + 3, '#0d0f11', 2).rect(x - s / 2, y - s / 2, s, s, '#23282d', 2);
    this.d.fillStyle = 'rgba(255,255,255,0.09)'; this.d.fillRect(x - s / 2, y - s / 2, s, s * 0.45);
    if (on) this.lit(x - s * 0.34, y + s * 0.14, s * 0.68, s * 0.16, on);
    if (t) this.text(t, x, y - s / 2 - 6, 6.2);
    return this;
  }
  guard(x, y, t) { this.rect(x - 14, y - 12, 28, 24, '#7a1512', 3).rect(x - 11, y - 9, 22, 18, '#c42a22', 2); this.d.fillStyle = 'rgba(255,255,255,0.18)'; this.d.fillRect(x - 11, y - 9, 22, 6); return this.text(t, x, y - 18, 6.4); }
  knob(x, y, r, t, a = -0.7) {
    const d = this.d; d.fillStyle = 'rgba(0,0,0,0.35)'; d.beginPath(); d.arc(x + 1.5, y + 2.5, r + 1.5, 0, 7); d.fill();
    const g = d.createRadialGradient(x - r * 0.3, y - r * 0.4, 1, x, y, r); g.addColorStop(0, '#5a6269'); g.addColorStop(1, '#1b1f23'); d.fillStyle = g; d.beginPath(); d.arc(x, y, r, 0, 7); d.fill();
    d.strokeStyle = '#eef'; d.lineWidth = 1.8; d.beginPath(); d.moveTo(x + Math.sin(a) * r * 0.35, y - Math.cos(a) * r * 0.35); d.lineTo(x + Math.sin(a) * r * 0.92, y - Math.cos(a) * r * 0.92); d.stroke();
    if (t) this.text(t, x, y - r - 6, 6.2); return this;
  }
  toggle(x, y, t, up = true) { const d = this.d; d.fillStyle = '#14171a'; d.beginPath(); d.arc(x, y, 6, 0, 7); d.fill(); d.fillStyle = '#c9d0d5'; d.beginPath(); d.roundRect(x - 2.6, up ? y - 13 : y - 1, 5.2, 14, 2.6); d.fill(); if (t) this.text(t, x, y - 20, 6.2); return this; }
  /** 자동 배치: items = 'b이름|g..|k..|t..' 배열을 격자로 */
  sect(title, x, y, w, h, items, cols = items.length, lights = {}) {
    this.plate(x, y, w, h, PANEL, title);
    const rows = Math.ceil(items.length / cols);
    items.forEach((it, i) => {
      const cx = x + w * ((i % cols) + 0.5) / cols, cy = y + 24 + (h - 26) * (Math.floor(i / cols) + 0.56) / rows, t = it.slice(1);
      if (it[0] === 'b') this.btn(cx, cy, t, lights[t]); else if (it[0] === 'g') this.guard(cx, cy, t); else if (it[0] === 'k') this.knob(cx, cy, 10, t, (i * 1.3) % 3 - 1.4); else if (it[0] === 't') this.toggle(cx, cy, t, i % 3 !== 1);
    });
    return this;
  }
}

function drawMain(p) {
  p.rect(0, 0, 2300, 600, PANEL);
  const X = (m) => (m + 1.15) * 1000;
  // 판 나눔: 바깥 · 화면 2개 · 가운데
  for (const s of [-1, 1]) {
    p.plate(X(s * 0.58) - 325, 2, 650, 596);
    const ox = s < 0 ? 40 : 2300 - 200;
    p.plate(ox, 2, 160, 596);
    p.knob(X(s * 0.95), 90, 13, 'PFD', -0.5).knob(X(s * 0.95), 150, 13, 'ND', 0.4).knob(X(s * 0.95), 212, 11, 'LOUD SPKR', 0.9);
    // 스피커 구멍
    for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) { p.d.fillStyle = '#2b333a'; p.d.beginPath(); p.d.arc(X(s * 0.95) - 40 + i * 10, 270 + j * 10, 2.6, 0, 7); p.d.fill(); }
    // 접이식 테이블 자리
    p.rect(X(s * 0.58) - 250, 345, 500, 200, '#525f6b', 10).line(X(s * 0.58) - 250, 345, 500, 200, '#3a444e', 3, 10).rect(X(s * 0.58) - 60, 520, 120, 14, '#2c343b', 5);
    p.text('PULL', X(s * 0.58), 505, 9);
  }
  p.plate(X(-0.25), 2, 500, 596);
  // 왼쪽: 보조 자세계 아래 시계 · 안내 표지 / 오른쪽: 기어 레버 · 오토브레이크
  p.rect(X(-0.215) - 50, 255, 100, 100, '#15181b', 50); p.d.strokeStyle = '#cfd6da'; p.d.lineWidth = 2;
  for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; p.d.beginPath(); p.d.moveTo(X(-0.215) + Math.sin(a) * 36, 305 - Math.cos(a) * 36); p.d.lineTo(X(-0.215) + Math.sin(a) * 43, 305 - Math.cos(a) * 43); p.d.stroke(); }
  p.text('CHR', X(-0.215), 283, 8).rect(X(-0.215) - 24, 295, 48, 20, '#050708').text('UTC', X(-0.215), 305, 11, '#3ce36b', 'center', '#3ce36b');
  p.btn(X(-0.215) - 30, 420, 'TERR ON ND').btn(X(-0.215) + 30, 420, 'DU SEL');
  p.text('BRK FAN', X(0.215) - 35, 34, 7).btn(X(0.215) - 35, 54, '').text('A/SKID', X(0.215) + 35, 34, 7).toggle(X(0.215) + 35, 58, '');
  p.text('AUTO BRK', X(0.215), 84, 8.5);
  p.btn(X(0.215) - 36, 108, 'LO').btn(X(0.215), 108, 'MED').btn(X(0.215) + 36, 108, 'MAX');
  p.rect(X(0.215) - 52, 150, 104, 190, '#2a3138', 6).text('LDG GEAR', X(0.215), 162, 8.5).text('UP', X(0.215) + 36, 206, 10).text('DOWN', X(0.215) + 34, 318, 10).rect(X(0.215) - 7, 200, 14, 124, '#0c0e10', 6);
  p.text('GRVTY GEAR EXTN', X(0.215), 372, 6.5).knob(X(0.215), 400, 15, '');
}
function drawGlare(p) {
  p.rect(0, 0, 2300, 100, '#2b3138');
  const X = (m) => (m + 1.15) * 1000;
  for (const s of [-1, 1]) {
    p.plate(X(s * 0.77) - 42, 2, 84, 92, '#39434c').text('MASTER WARN', X(s * 0.77), 16, 6.5).text('MASTER CAUT', X(s * 0.77), 54, 6.5);
    const c = X(s * 0.53);
    p.plate(c - 160, 4, 320, 92, '#4d5964');
    for (const [i, t] of ['CSTR', 'WPT', 'VORD', 'NDB', 'ARPT'].entries()) p.btn(c - 125 + i * 34, 26, '', i === 4 ? '#3ce36b' : null, 17).text(t, c - 125 + i * 34, 43, 6);
    p.knob(c - 100, 70, 14, '', -0.6).knob(c - 30, 70, 14, '', 0.5).text('ROSE', c - 128, 60, 5.5).text('NAV', c - 72, 60, 5.5).text('RANGE', c - 62, 88, 5.5);
    p.rect(c + 60, 14, 84, 26, '#050607', 3).text('1013', c + 102, 27, 17, '#ffb000', 'center', '#ffb000').text('QNH', c + 60, 48, 6).knob(c + 102, 70, 15, '', 0);
    p.btn(c + 60, 74, 'FD', '#3ce36b', 17).btn(c + 142, 74, 'LS', null, 17);
  }
}
function drawOver(p) {
  p.rect(0, 0, 720, 900, '#465159');
  const G = '#3fa7ff', W = '#e8ecee', A = '#ffb000';
  // 아래(앞유리 쪽, y=900)부터 위로
  p.sect('ADIRS', 6, 6, 200, 120, ['kIR1', 'kIR3', 'kIR2', 'bADR 1', 'bADR 3', 'bADR 2'], 3);
  p.sect('FLT CTL', 6, 132, 200, 70, ['bELAC 1', 'bSEC 1', 'bFAC 1'], 3);
  p.sect('EVAC', 6, 208, 200, 70, ['gCOMMAND', 'bHORN OFF', 'tCAPT'], 3);
  p.sect('EMER ELEC PWR', 6, 284, 200, 70, ['gMAN ON', 'bGEN 1 LINE', 'bRAT'], 3);
  p.sect('GPWS', 6, 360, 200, 70, ['bTERR', 'bSYS', 'bG/S MODE', 'bFLAP'], 4);
  p.sect('RCDR', 6, 436, 98, 70, ['bGND CTL', 'bTEST'], 2).sect('OXYGEN', 108, 436, 98, 70, ['gMASK', 'bCREW'], 2);
  p.sect('CALLS', 6, 512, 200, 70, ['bMECH', 'bFWD', 'bAFT', 'gEMER'], 4);
  p.sect('WIPER', 6, 588, 200, 80, ['kCAPT', 'bRAIN RPLNT'], 2);
  p.sect('INT LT', 6, 674, 200, 110, ['kOVHD', 'kSTBY', 'tDOME', 'tANN LT'], 2);
  p.plate(6, 790, 200, 104, PANEL);
  p.plate(212, 6, 296, 96, '#5b6976', 'FIRE');
  for (const [i, t] of ['ENG 1', 'APU', 'ENG 2'].entries()) { p.rect(232 + i * 92, 34, 72, 40, '#8f1712', 4).rect(238 + i * 92, 39, 60, 30, '#d23026', 3).text(t, 268 + i * 92, 54, 11, '#fff').btn(238 + i * 92, 88, '', null, 11).btn(298 + i * 92, 88, '', null, 11); }
  p.sect('HYD', 212, 108, 296, 78, ['bENG 1 PUMP', 'bRAT MAN', 'bBLUE ELEC', 'bPTU', 'bENG 2 PUMP'], 5);
  p.sect('FUEL', 212, 192, 296, 78, ['bL TK 1', 'bL TK 2', 'bX FEED', 'bR TK 1', 'bR TK 2'], 5);
  p.sect('ELEC', 212, 276, 296, 128, ['bBAT 1', 'bBAT 2', 'bAC ESS', 'bBUS TIE', 'bGALY', 'bGEN 1', 'bAPU GEN', 'bEXT PWR', 'bGEN 2', 'gIDG'], 5, { 'EXT PWR': G });
  p.sect('AIR COND', 212, 410, 296, 128, ['kCOCKPIT', 'kFWD CAB', 'kAFT CAB', 'bHOT AIR', 'bPACK 1', 'bAPU BLEED', 'kX BLEED', 'bPACK 2'], 4);
  p.sect('ANTI ICE', 212, 544, 170, 78, ['bWING', 'bENG 1', 'bENG 2'], 3).sect('CABIN PRESS', 386, 544, 122, 78, ['kLDG ELEV', 'gDITCH'], 2);
  p.sect('EXT LT', 212, 628, 296, 150, ['tSTROBE', 'tBEACON', 'tWING', 'tNAV', 'tRWY TURN', 'tLAND L', 'tLAND R', 'tNOSE'], 4);
  p.sect('APU', 212, 784, 96, 110, ['bMASTER', 'bSTART'], 1, { MASTER: G }).sect('SIGNS', 314, 784, 194, 110, ['tSEAT BELTS', 'tNO SMOKING', 'tEMER EXIT'], 3);
  p.sect('FLT CTL', 514, 6, 200, 120, ['bELAC 2', 'bSEC 2', 'bSEC 3', 'bFAC 2'], 2);
  p.sect('CARGO HEAT', 514, 132, 200, 100, ['kAFT TEMP', 'bHOT AIR', 'bISOL'], 3).sect('CARGO SMOKE', 514, 238, 200, 92, ['gFWD', 'bTEST', 'gAFT'], 3);
  p.sect('VENTILATION', 514, 336, 200, 92, ['bBLOWER', 'bEXTRACT', 'bCAB FANS'], 3).sect('ENG', 514, 434, 200, 92, ['bMAN 1', 'bN1 MODE', 'bMAN 2'], 3);
  p.plate(514, 532, 200, 110, PANEL, 'AUDIO');
  for (let i = 0; i < 10; i++) p.knob(536 + (i % 5) * 39, 570 + Math.floor(i / 5) * 40, 8, '', i);
  p.plate(514, 648, 200, 110, PANEL, 'RADIO').rect(530, 672, 74, 24, '#050607', 3).text('121.500', 567, 684, 14, A, 'center', A).rect(624, 672, 74, 24, '#050607', 3).text('118.800', 661, 684, 14, A, 'center', A);
  for (let i = 0; i < 5; i++) p.btn(540 + i * 36, 728, ['VHF1', 'VHF2', 'VHF3', 'HF1', 'HF2'][i], i ? null : '#3ce36b', 16);
  p.sect('WIPER', 514, 764, 200, 130, ['kF/O', 'bRAIN RPLNT', 'tDOME', W && 'kREAD LT'], 2);
}
function drawPed(p) {
  p.rect(0, 0, 460, 1060, '#46525c');
  // MCDU 2대 (y 10~310): 화면 자리는 비우고 자판만
  for (const x of [8, 236]) {
    p.plate(x, 8, 216, 306, '#4d5964').rect(x + 22, 22, 172, 118, '#050607', 6);
    for (let i = 0; i < 6; i++) p.rect(x + 7, 38 + i * 16, 11, 8, '#c9d0d5', 1).rect(x + 198, 38 + i * 16, 11, 8, '#c9d0d5', 1);
    for (const [i, t] of ['DIR', 'PROG', 'PERF', 'INIT', 'DATA', 'F-PLN', 'RAD', 'FUEL', 'SEC', 'MENU'].entries()) { const X = x + 34 + (i % 5) * 36, Y = 156 + Math.floor(i / 5) * 19; p.rect(X - 15, Y - 7, 30, 14, '#1b1f23', 2).text(t, X, Y, 7.5); }
    for (let i = 0; i < 28; i++) { const X = x + 86 + (i % 6) * 20, Y = 203 + Math.floor(i / 6) * 20; p.rect(X - 8, Y - 8, 16, 16, '#1b1f23', 2).text(i < 26 ? String.fromCharCode(65 + i) : '/+'[i - 26], X, Y, 10); }
    for (let i = 0; i < 12; i++) { const X = x + 24 + (i % 3) * 19, Y = 222 + Math.floor(i / 3) * 19, d = p.d; d.fillStyle = '#1b1f23'; d.beginPath(); d.arc(X, Y, 8, 0, 7); d.fill(); p.text('123456789.0±'[i], X, Y, 10); }
  }
  // 추력 레버 자리 (y 330~640)
  p.plate(110, 326, 240, 318, '#39434c'); p.rect(150, 345, 62, 280, '#0e1113', 6).rect(248, 345, 62, 280, '#0e1113', 6);
  for (const [t, y, c] of [['TO GA', 372, LABEL], ['FLX MCT', 421, LABEL], ['CL', 482, LABEL], ['0', 574, LABEL], ['REV', 612, '#ff6a50']]) { p.text(t, 230, y, 9, c, 'center'); p.rect(214, y + 7, 32, 1.5, '#c9d0d5'); }
  p.text('A/THR', 230, 520, 8);
  // 엔진 마스터 · 점화 선택
  p.plate(110, 650, 240, 124, '#46525c', 'ENG').knob(230, 716, 20, '', 0.1).text('CRANK', 188, 696, 7).text('NORM', 230, 686, 7).text('IGN START', 280, 696, 7).toggle(146, 726, 'MASTER 1').toggle(314, 726, 'MASTER 2');
  // 양옆: 무전 · 음성 · 외부 조명
  for (const x of [6, 356]) {
    p.plate(x, 326, 98, 118, '#4d5964', 'RADIO').rect(x + 8, 346, 82, 20, '#050607', 3).text(x < 100 ? '118.200' : '121.900', x + 49, 356, 13, '#ffb000', 'center', '#ffb000').btn(x + 22, 392, '', '#3ce36b', 16).btn(x + 49, 392, '', null, 16).btn(x + 76, 392, '', null, 16).knob(x + 66, 424, 11, '');
    p.plate(x, 450, 98, 140, '#4d5964', 'AUDIO'); for (let i = 0; i < 9; i++) p.knob(x + 20 + (i % 3) * 29, 482 + Math.floor(i / 3) * 38, 8, '', i * 0.8);
    p.plate(x, 596, 98, 178, '#4d5964', x < 100 ? 'SPEED BRAKE' : 'FLAPS');
  }
  for (const [i, t] of ['RET', '1/2', 'FULL'].entries()) p.text(t, 26, 630 + i * 55, 8).rect(40, 630 + i * 55, 14, 1.5, '#c9d0d5');
  for (const [i, t] of ['0', '1', '2', '3', 'FULL'].entries()) p.text(t, 434, 622 + i * 32, 8.5).rect(412, 622 + i * 32, 12, 1.5, '#c9d0d5');
  p.rect(58, 620, 16, 140, '#0c0e10', 6).rect(388, 612, 16, 150, '#0c0e10', 6);
  p.plate(6, 782, 220, 120, '#4d5964', 'ECAM'); for (let i = 0; i < 14; i++) p.btn(30 + (i % 7) * 28.5, 822 + Math.floor(i / 7) * 46, ['ENG', 'BLEED', 'PRESS', 'ELEC', 'HYD', 'FUEL', 'APU', 'COND', 'DOOR', 'WHEEL', 'F/CTL', 'ALL', 'CLR', 'RCL'][i], i === 9 ? '#3ce36b' : null, 17);
  p.plate(234, 782, 220, 120, '#4d5964', 'WEATHER RADAR').knob(276, 846, 15, 'GAIN').knob(344, 846, 15, 'MODE', 0.4).knob(412, 846, 15, 'TILT', 0.1);
  p.plate(130, 910, 200, 142, '#4d5964', 'PARKING BRK').text('OFF', 176, 1000, 10).text('ON', 230, 950, 10);
  p.plate(6, 910, 118, 142, '#4d5964', 'ATC · TCAS').rect(24, 934, 82, 22, '#050607', 3).text('2000', 65, 946, 15, '#3ce36b', 'center', '#3ce36b'); for (let i = 0; i < 8; i++) p.rect(26 + (i % 4) * 21, 968 + Math.floor(i / 4) * 22, 16, 16, '#1b1f23', 2).text(String(i), 34 + (i % 4) * 21, 976 + Math.floor(i / 4) * 22, 9);
  p.plate(336, 910, 118, 142, '#4d5964', 'RUD TRIM').rect(354, 934, 82, 22, '#050607', 3).text('L 0.0', 395, 946, 15, '#3ce36b', 'center', '#3ce36b').knob(395, 1000, 20, '', 0).text('NOSE L', 362, 1036, 7).text('NOSE R', 428, 1036, 7);
}
function drawSide(p) {
  p.rect(0, 0, 300, 1050, '#4b5762').plate(10, 10, 280, 330, '#55626e').plate(10, 700, 280, 340, '#55626e');
  p.rect(60, 40, 180, 90, '#39434c', 14).text('OXYGEN MASK', 150, 85, 14).knob(80, 220, 18, 'READ LT').knob(150, 220, 18, 'CONSOLE').btn(222, 220, 'MASK TEST', null, 26);
  p.rect(40, 740, 220, 260, '#2c343c', 18).line(40, 740, 220, 260, '#20262c', 5, 18).text('MANUALS', 150, 770, 14);
}
function drawRear(p) {
  p.rect(0, 0, 2300, 1900, '#8f979c').rect(790, 150, 720, 1750, '#9aa2a6', 20).line(790, 150, 720, 1750, '#5f676c', 14, 20).rect(860, 260, 580, 520, '#a4abb0', 20).rect(1400, 950, 60, 120, '#3b4247', 12).rect(1120, 420, 60, 60, '#20262b', 30);
  for (const x of [60, 1620]) { p.rect(x, 200, 620, 900, '#39434c', 16); for (let i = 0; i < 12; i++) for (let j = 0; j < 14; j++) { p.d.fillStyle = (i * 7 + j * 3) % 11 ? '#14171a' : '#b98a2c'; p.d.beginPath(); p.d.arc(x + 45 + i * 48, 250 + j * 60, 14, 0, 7); p.d.fill(); } }
}

/** → { map, glow } 텍스처 */
export function cockpitAtlas() {
  const d = document.createElement('canvas'), e = document.createElement('canvas'); d.width = d.height = ATLAS; e.width = e.height = ATLAS / 2;
  const dx = d.getContext('2d'), ex = e.getContext('2d'); dx.fillStyle = '#444'; dx.fillRect(0, 0, ATLAS, ATLAS); ex.fillStyle = '#000'; ex.fillRect(0, 0, ATLAS, ATLAS);
  for (const [k, f] of Object.entries({ main: drawMain, glare: drawGlare, over: drawOver, ped: drawPed, side: drawSide, rear: drawRear })) { const p = new Pan(dx, ex, REG[k]); f(p); p.end(); }
  // 사용감: 아주 옅은 얼룩
  let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 900; i++) { const px = r() * ATLAS, py = r() * ATLAS, pr = 4 + r() * 26; if (px + pr > REG.rear.x && py + pr > REG.rear.y) continue; dx.fillStyle = r() < 0.5 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.035)'; dx.beginPath(); dx.arc(px, py, pr, 0, 7); dx.fill(); }
  const T = (c) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  return { map: T(d), glow: T(e) };
}
/** 영역 안 mm 좌표 → UV */
export const uvOf = (r, x, y) => [(r.x + x * r.k) / ATLAS, 1 - (r.y + y * r.k) / ATLAS];
export { DARK };
