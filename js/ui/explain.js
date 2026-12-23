// 계기 한글 설명: 마우스를 올린 곳이 무엇이고, 지금 값이 무슨 뜻인지 쉬운 말로
// 구역은 계기 한 변을 1로 본 비율 [x, y, 폭, 높이] (instruments.js · nd.js 배치와 맞춤). 앞에 있는 것이 우선.
import { AC } from '../sim/a320.js';
import { KT, FT, DEG } from '../sim/atmo.js';

export const REGIONS = {
  pfd: [
    ['fmaThr', 0, 0, 0.22, 0.1], ['fmaVert', 0.22, 0, 0.22, 0.1], ['fmaLat', 0.44, 0, 0.2, 0.1], ['fmaApp', 0.64, 0, 0.14, 0.1], ['fmaAp', 0.78, 0, 0.22, 0.1],
    ['spd', 0, 0.1, 0.19, 0.9], ['alt', 0.77, 0.1, 0.15, 0.9], ['vs', 0.92, 0.1, 0.08, 0.9], ['hdg', 0.19, 0.9, 0.58, 0.1],
    ['ra', 0.4, 0.785, 0.16, 0.065], ['loc', 0.19, 0.85, 0.52, 0.05], ['gs', 0.71, 0.25, 0.06, 0.5], ['bank', 0.3, 0.1, 0.36, 0.09],
    ['att', 0.19, 0.1, 0.58, 0.8],
  ],
  nd: [['ndSpd', 0, 0, 0.42, 0.09], ['ndWind', 0, 0.09, 0.26, 0.2], ['ndTo', 0.6, 0, 0.4, 0.17], ['ndRange', 0.8, 0.9, 0.2, 0.1], ['ndMe', 0.42, 0.76, 0.16, 0.15], ['ndMap', 0, 0, 1, 1]],
  sys: [['n1', 0, 0, 0.72, 0.42], ['ff', 0, 0.42, 0.72, 0.12], ['lever', 0.72, 0, 0.28, 0.55], ['flap', 0, 0.55, 0.53, 0.18], ['gear', 0.53, 0.55, 0.47, 0.18],
    ['status', 0, 0.73, 1, 0.18], ['gw', 0, 0.91, 0.31, 0.09], ['fob', 0.31, 0.91, 0.36, 0.09], ['ths', 0.67, 0.91, 0.33, 0.09]],
  sd: [['sd', 0, 0, 1, 1]],
};
// 단계 안내가 가리키는 이름 → 구역
const HL = { 'pfd.fma': ['pfd', 0, 0, 1, 0.1], 'nd.map': ['nd', 0, 0, 1, 1] };
export function regionOf(key) {
  if (HL[key]) return HL[key];
  const [p, id] = key.split('.'), r = REGIONS[p]?.find(q => q[0] === id);
  return r ? [p, ...r.slice(1)] : null;
}
export function hitRegion(panel, u, v) { return REGIONS[panel]?.find(([, x, y, w, h]) => u >= x && u < x + w && v >= y && v < y + h) || null; }

/* ── 자동비행 표시(FMA) 약어 풀이 ── */
const VERT = {
  SRS: '이륙 · 복행 상승: 알맞은 속도로 기수를 맞춥니다', CLB: '경로에 맞춰 상승 중', 'OP CLB': '목표 고도까지 바로 상승 중', 'ALT*': '목표 고도에 거의 도착해 부드럽게 맞추는 중', ALT: '고도 유지 중',
  DES: '경로에 맞춰 강하 중', 'OP DES': '목표 고도까지 바로 강하 중', 'G/S*': '활공경로(내려가는 길)에 들어서는 중', 'G/S': '활공경로를 따라 내려가는 중', LAND: '자동착륙 중', FLARE: '바퀴가 닿기 직전, 기수를 드는 중', 'ROLL OUT': '착륙 후 활주로 가운데를 달리는 중',
};
const LAT = { RWY: '활주로 방향 유지', 'RWY TRK': '이륙한 방향으로 직진', NAV: '계획한 경로를 따라가는 중', HDG: 'HDG 칸에 정한 방위로 가는 중', 'LOC*': '활주로 중심선에 들어서는 중', LOC: '활주로 중심선을 따라가는 중', 'GA TRK': '복행 후 직진' };
const THR = { SPEED: '목표 속도에 맞춰 추력을 자동 조절 중', MACH: '목표 속도(마하)에 맞춰 추력을 자동 조절 중', 'THR CLB': '상승 추력(자동)', 'THR IDLE': '추력 최소(자동)', RETARD: '착륙 직전, 추력 레버를 최소로 내리세요', IDLE: '추력 최소', 'MAN TOGA': '최대 추력(이륙 · 복행)', 'MAN MCT': '최대 연속 추력', 'MAN THR': '레버로 직접 조절 중', REV: '역추력', 'A.FLOOR': '너무 느려져 자동으로 최대 추력', 'THR LVR': '레버가 낮아 자동 추력이 제한됨' };
const n = (v) => Math.round(v).toLocaleString();

/** [이름, 지금 상태, 설명]  x: { ac, ap, sp, ndRange, guide } */
export function explain(id, x) {
  const { ac, ap, sp } = x, c = ac.ctl, f = ap.fma();
  switch (id) {
    case 'spd': {
      const vmax = Math.min(AC.vmo, ac.vfe, ac.gearPos > 0.02 ? AC.vle : 999), vls = sp.vls(c.flapLever, ac.is1F);
      const st = ac.wow ? (ac.gs > 20 * KT ? `이륙 때 ${sp.vr} kt에서 기수를 올립니다` : '지상') : ac.ias > vmax ? '너무 빠름' : ac.ias < vls - 3 ? '너무 느림' : '정상 범위';
      return ['속도계', `${n(ac.ias)} kt (시속 약 ${n(ac.ias * 1.852)} km) · ${st}${ac.wow ? ` · 땅 위 속도 GS ${n(ac.gs / KT)} kt` : ''}`, (ac.wow ? '노란 상자는 공기에 대한 속도, 아래 GS는 땅 위를 실제로 굴러가는 속도입니다. 지상 활주 때는 GS를 보고 직선 25 kt, 회전 10 kt 이하로 갑니다. ' : '') + `공기에 대한 속도입니다. 1 kt(노트)는 시속 1.85 km. 위쪽 빨강 · 검정 줄무늬(${n(vmax)} kt)보다 빠르거나 아래쪽 주황 · 빨강 띠(${n(vls)} kt)보다 느리면 위험합니다. 옆 삼각형은 목표 속도, 노란 화살표는 10초 뒤 예상 속도입니다.`];
    }
    case 'alt': return ['고도계', `${n(Math.round(ac.altFt / 10) * 10)} ft (약 ${n(ac.altFt * FT)} m)`, '바다 높이를 기준으로 한 높이입니다. 1 ft(피트)는 약 30 cm. 파란 숫자는 자동비행의 목표 고도, 아래 빨간 부분은 땅입니다.'];
    case 'vs': { const v = ac.vs / FT * 60; return ['승강계', `${Math.abs(v) < 100 ? '거의 수평' : `1분에 ${n(Math.round(Math.abs(v) / 100) * 100)} ft씩 ${v > 0 ? '올라가는' : '내려가는'} 중`}`, '초록 바늘이 위면 상승, 아래면 하강입니다. 숫자는 100 ft/분 단위입니다. 착륙할 때는 1분에 700 ft 정도가 알맞습니다.']; }
    case 'hdg': return ['방위계', `${String(n(ac.dispHeading) % 360).padStart(3, '0')}° (${['북', '북동', '동', '남동', '남', '남서', '서', '북서'][Math.round(ac.dispHeading / 45) % 8]}쪽)`, '기수가 향한 방향입니다. 북 0 · 동 90 · 남 180 · 서 270이고, 눈금은 10으로 나눈 숫자입니다(33 = 330°). 초록 마름모는 바람까지 계산한 실제 이동 방향입니다.'];
    case 'att': return ['자세계', `기수 ${Math.abs(ac.pitch).toFixed(0)}° ${ac.pitch >= 0 ? '위' : '아래'} · ${Math.abs(ac.bank) < 2 ? '수평' : `${ac.bank < 0 ? '왼쪽' : '오른쪽'}으로 ${Math.abs(ac.bank).toFixed(0)}° 기울어짐`}`, '파랑은 하늘, 갈색은 땅입니다. 가운데 노란 표시가 내 비행기입니다. 초록 막대(FD)는 가야 할 방향이라 노란 표시를 그쪽으로 맞추면 됩니다. 작은 초록 동그라미는 실제로 날아가는 방향입니다.'];
    case 'bank': return ['기울기 눈금', `${Math.abs(ac.bank).toFixed(0)}° ${Math.abs(ac.bank) < 2 ? '(수평)' : ac.bank < 0 ? '왼쪽' : '오른쪽'}`, '날개가 얼마나 기울었는지 보여 줍니다. 보통 25° 이하로 돕니다.'];
    case 'ra': return ac.raFt < 2500 ? ['전파고도계', `땅에서 ${n(Math.max(0, ac.raFt))} ft (약 ${n(Math.max(0, ac.raFt) * FT)} m)`, '바로 아래 땅까지의 실제 높이입니다. 2,500 ft 아래에서만 나옵니다. 착륙할 때 50 ft 부근에서 기수를 살짝 듭니다.'] : explain('att', x);
    case 'loc': { const g = x.guide; return ['활주로 좌우 표시 (LOC)', g ? (Math.abs(g.locDev) < 0.2 ? '활주로 중심선 위에 있음' : `활주로가 ${g.locDev > 0 ? '오른쪽' : '왼쪽'}에 있음`) : '활주로가 앞에 없음', '분홍 마름모가 활주로 방향입니다. 오른쪽에 있으면 오른쪽으로 가야 합니다. 가운데에 오게 맞추세요.']; }
    case 'gs': { const g = x.guide; return ['활공경로 표시 (G/S)', g?.gsValid ? (Math.abs(g.gsDev) < 0.15 ? '알맞은 높이' : g.gsDev > 0 ? '바른 길보다 높음' : '바른 길보다 낮음') : '접근 중에만 나옴', '활주로까지 3° 각도로 내려가는 길입니다. 분홍 마름모가 위에 있으면 내가 낮은 것이고, 아래에 있으면 내가 높은 것입니다.']; }
    case 'fmaThr': return ['추력 상태', THR[f.thr] || (f.thr.startsWith('MAN FLX') ? '이륙 추력(엔진을 아끼는 약한 이륙)' : f.thr) , (f.lvrClb ? 'LVR CLB가 깜빡이면 추력 레버를 CL(2 키)로 내리라는 뜻입니다. ' : '') + `화면 글자: ${f.thr}. 초록은 자동 조절, 흰색은 직접 조절입니다.`];
    case 'fmaVert': return ['위아래 자동비행 상태', VERT[ap.vert] || (ap.vert === 'V/S' ? `1분에 ${n(Math.abs(ap.fcu.vs))} ft씩 ${ap.fcu.vs < 0 ? '하강' : '상승'}` : '꺼짐'), `${f.vert ? `화면 글자: ${f.vert}. ` : ''}초록은 지금 하는 일, 아래 파란 글자는 다음에 할 일입니다.`];
    case 'fmaLat': return ['좌우 자동비행 상태', LAT[ap.lat] || (ap.lat ? VERT[ap.lat] || ap.lat : '꺼짐'), `${f.lat ? `화면 글자: ${f.lat}. ` : ''}초록은 지금 하는 일, 아래 파란 글자는 다음에 할 일입니다.`];
    case 'fmaApp': return ['자동착륙 등급', ap.armed.gs || ['G/S', 'LAND'].includes(ap.vert) ? '자동착륙 가능 (CAT 3)' : '접근 전', '자동 접근(APPR)을 켜면 CAT 3이 나옵니다. 활주로가 잘 안 보여도 자동으로 착륙할 수 있다는 뜻입니다.'];
    case 'fmaAp': return ['자동장치 켜짐 표시', `오토파일럿 ${ap.ap ? '켜짐' : '꺼짐'} · 자동 추력 ${ap.athr ? '켜짐' : ap.athrArmed ? '대기' : '꺼짐'}`, 'AP1 = 오토파일럿(자동 조종), FD = 비행 지시기(초록 막대), A/THR = 자동 추력.'];
    case 'ndSpd': return ['땅 위 속도', `GS ${n(ac.gs / KT)} kt (시속 약 ${n(ac.gs * 3.6)} km)`, 'GS는 땅 위를 실제로 지나가는 속도, TAS는 공기 속을 지나는 진짜 속도입니다. 높이 올라갈수록 속도계 숫자보다 커집니다.'];
    case 'ndWind': return ['바람', '화살표가 바람이 부는 방향', '숫자는 바람이 불어오는 방향(°)과 세기(kt)입니다. 바람이 약하면 나오지 않습니다.'];
    case 'ndTo': return ['다음 지점', ap.lastGuide ? `${ap.lastGuide.wp.name} · ${(ap.lastGuide.distToWp / 1852).toFixed(1)} NM` : '없음', '다음에 지날 지점의 이름, 방향, 거리입니다. 1 NM(해리)은 1.85 km. IAF · FAF는 착륙을 준비하는 지점, RW는 활주로입니다.'];
    case 'ndRange': return ['지도 범위', `앞쪽 ${x.ndRange} NM (약 ${n(x.ndRange * 1.852)} km)`, ', 키로 좁게, . 키로 넓게 볼 수 있습니다.'];
    case 'ndMe': return ['내 비행기', '', '지도에서 내 위치입니다. 지도 위쪽이 지금 기수 방향입니다.'];
    case 'ndMap': return ['항법 지도 (ND)', ap.plan ? '초록 선 = 계획한 경로' : '', '내 비행기를 기준으로 앞쪽을 보여 주는 지도입니다. T/D는 강하를 시작할 지점, 분홍은 공항, 빨강 · 노랑은 나보다 높거나 비슷한 높이의 땅입니다.'];
    case 'n1': return ['엔진 회전 (N1)', `왼쪽 ${n(ac.n1s ? ac.n1s[0] : ac.n1)}% · 오른쪽 ${n(ac.n1s ? ac.n1s[1] : ac.n1)}%`, '엔진 앞 큰 팬이 도는 빠르기로, 클수록 힘이 셉니다. 파란 동그라미는 레버로 정한 목표입니다. 엔진은 몇 초 늦게 따라옵니다.'];
    case 'ff': return ['연료 소모량', `엔진마다 1시간에 약 ${n(ac.fuelFlow / 2 * 3600)} kg`, 'FF는 엔진이 연료를 쓰는 속도입니다.'];
    case 'lever': return ['추력 레버', c.rev ? `역추력 ${n(c.revAmt * 100)}%` : `${n(c.lever * 100)}%`, 'TOGA 최대(4 키) · MCT(3) · CL 상승과 자동 추력 자리(2) · IDLE 최소(1). W로 올리고 S로 내립니다.'];
    case 'flap': return ['플랩', `${ac.flapLabel === '0' ? '접음' : ac.flapLabel + '단'}${Math.abs(ac.flapPos - c.flapLever) > 0.01 ? ' (움직이는 중)' : ''} · 이 상태의 최고 속도 ${n(ac.vfe)} kt`, '날개 뒤쪽 판입니다. 내리면 느린 속도에서도 뜰 수 있습니다. 이륙 1단, 착륙 3단이나 FULL. F로 내리고 R로 올립니다.'];
    case 'gear': return ['랜딩기어 (바퀴)', ac.gearPos > 0.98 ? '내려와 고정됨' : ac.gearPos < 0.02 ? '접혀 있음' : '움직이는 중', '초록 삼각형 3개면 모두 내려온 것입니다. 이륙 직후 올리고, 착륙 약 10 NM 전에 내립니다(G 키).'];
    case 'status': return ['상태 표시줄', [c.parking && '주기 브레이크 걸림', c.autobrake && `오토브레이크 ${['', 'LO', 'MED', 'MAX'][c.autobrake]}`, c.sbArmed && '스포일러 자동', ac.sbPos > 0.02 && '스피드브레이크 펴짐', c.rev && '역추력'].filter(Boolean).join(' · ') || '표시할 것 없음', 'PARK BRK 주기 브레이크(N) · AUTO BRK 자동 브레이크(K) · GND SPLR ARM 착지하면 날개 위 판이 저절로 섬 · SPD BRK 공중에서 속도 줄이는 판(/).'];
    case 'gw': return ['비행기 무게', `${(ac.mass / 1000).toFixed(1)}톤`, 'GW는 사람 · 짐 · 연료를 모두 합친 무게입니다. 무거울수록 더 빨라야 뜹니다.'];
    case 'fob': return ['남은 연료', `${n(ac.fuel)} kg`, 'FOB는 지금 실려 있는 연료입니다. 자동비행 중에는 신경 쓰지 않아도 됩니다.'];
    case 'ths': return ['꼬리날개 각도', `${(ac.ths / DEG).toFixed(1)}°`, 'THS는 앞뒤 균형을 맞추는 꼬리날개입니다. 비행기가 스스로 조절하므로 보지 않아도 됩니다.'];
    case 'sd': return ['시스템 화면 (SD)', '', '바퀴 · 플랩 · 연료 같은 장치의 상태와 경고를 보여 줍니다.'];
  }
  return null;
}

/* ── 화면 위쪽 자동비행 패널(FCU)과 상단 버튼 ── */
export function explainFcu(k, x) {
  const { ap } = x, f = ap.fcu, on = (b) => b ? '켜짐' : '꺼짐';
  const D = {
    spd: ['속도 (SPD)', f.spdMan ? '비행기가 알맞은 속도를 정함 (●)' : `목표 ${f.spd} kt`, '자동 추력이 맞출 속도입니다. 보통은 건드리지 않아도 됩니다.'],
    hdg: ['방위 (HDG)', `목표 ${String(f.hdg).padStart(3, '0')}°`, '자동비행이 향할 방향입니다. ●가 있으면 계획한 경로를 따라가는 중입니다.'],
    alt: ['고도 (ALT)', `목표 ${f.alt.toLocaleString()} ft`, '자동비행이 올라가거나 내려갈 고도입니다. 숫자를 맞춘 뒤 [누름]이나 [당김]을 클릭해야 움직입니다.'],
    vs: ['승강률 (V/S)', ap.vert === 'V/S' ? `${f.vs} ft/분` : '사용 안 함', '1분에 몇 ft씩 오르내릴지 직접 정할 때만 씁니다.'],
    spdPull: ['속도 당김', '', '칸에 적힌 속도로 직접 정해서 비행합니다.'], spdPush: ['속도 누름', '', '비행기가 알맞은 속도를 알아서 정합니다. (추천)'],
    hdgPull: ['방위 당김', '', '계획한 경로를 벗어나 칸에 적힌 방위로 갑니다.'], hdgPush: ['방위 누름', '', '계획한 경로(지도의 초록 선)를 따라갑니다. (추천)'],
    altPull: ['고도 당김', '', '목표 고도까지 바로 올라가거나 내려갑니다.'], altPush: ['고도 누름', '', '계획한 경로에 맞춰 목표 고도로 갑니다. (추천)'],
    vsPull: ['승강률 당김', '', '지금 오르내리는 속도를 그대로 유지합니다.'], vsPush: ['승강률 누름', '', '바로 수평으로 비행합니다.'],
    ap: ['오토파일럿 (AP1)', on(ap.ap), '비행기가 스스로 조종합니다. 이륙 후 100 ft부터 켤 수 있고, 조종간을 움직이면 꺼집니다. (A 키)'],
    athr: ['자동 추력 (A/THR)', on(ap.athr), '속도에 맞춰 추력을 자동으로 조절합니다. 추력 레버가 CL(2 키)에 있어야 합니다. (Shift+A)'],
    loc: ['활주로 방향 잡기 (LOC)', on(ap.armed.loc || (ap.lat || '').startsWith('LOC')), '좌우 방향만 활주로에 맞춥니다. 보통은 옆의 APPR을 씁니다. (L 키)'],
    appr: ['자동 접근 (APPR)', on(ap.armed.gs || ['G/S', 'G/S*', 'LAND'].includes(ap.vert)), '활주로 방향과 내려가는 각도를 모두 맞춥니다. AP와 함께 켜 두면 착륙까지 자동입니다. (Shift+L)'],
    fd: ['비행 지시기 (FD)', on(ap.fd), '자세계에 가야 할 방향을 초록 막대로 보여 줍니다. (D 키)'],
    guide: ['경로 링', '', '계획한 경로를 하늘에 고리로 보여 줍니다. 고리를 통과하면 바른 길입니다. (U 키)'],
    ndDn: ['지도 좁게', '', '항법 지도를 가까이 봅니다. (, 키)'], ndUp: ['지도 넓게', '', '항법 지도를 멀리 봅니다. (. 키)'],
  };
  if (/[+-]$/.test(k)) { const b = D[k.slice(0, -1)]; return [b[0], b[1], `${k.endsWith('+') ? '값 올리기' : '값 내리기'} · Shift를 누르고 클릭하면 10배씩. 숫자 위에서 마우스 휠로도 바꿀 수 있습니다.`]; }
  return D[k] || null;
}
