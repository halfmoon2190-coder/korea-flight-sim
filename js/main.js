// 비행 화면: 모든 모듈 연결 + 메인 루프
import * as THREE from '../vendor/three.module.min.js';
import { Aircraft } from './sim/aircraft.js';
import { AC } from './sim/a320.js';
import { KT, FT, NM, DEG, clamp } from './sim/atmo.js';
import { createEnvironment, createPracticeWorld } from './world/world.js';
import { createKoreaWorld } from './world/korea.js';
import { AIRPORTS } from './geo/airports.js';
import { MAG_VAR_W, toLatLon, trueToMag } from './geo/proj.js';
import { Minimap } from './ui/minimap.js';
import { Autopilot } from './sim/autopilot.js';
import { FlightPlan } from './nav/fms.js';
import { RouteGuide } from './view/routeguide.js';
import { ND_RANGES } from './ui/nd.js';
import { ChecklistState, CHECKLISTS } from './ops/checklists.js';
import { FlightMonitor } from './ops/monitor.js';
import { Weather, WX_PRESETS } from './sim/weather.js';
import { Clouds } from './world/clouds.js';
import { ATC } from './ops/atc.js';
import { FailureManager, FAILURES } from './ops/failures.js';
import { AirlineDesk } from './ui/airline.js';
import { defaultBrief, computeBrief, renderBrief, briefSummary, ChecklistPanel, showReport, saveLog, showLogbook, exportCsv, clearLog } from './ui/ops.js';
import { buildAircraftModel } from './view/model.js';
import { CameraRig } from './view/camera.js';
import { Cockpit } from './view/cockpit.js';
import { CockpitControls } from './view/cockpitclick.js';
import { Input, ACTIONS, saveSettings, defaultSettings } from './input.js';
import { Instruments } from './ui/instruments.js';
import { Audio } from './audio.js';
import { GroundFeel, SHAKE } from './view/groundfeel.js';
import { SCENARIOS, WEIGHTS, ROUTE_STARTS, setupRoute, findRunwayEnd } from './scenarios.js';
import { evaluateLanding } from './ui/landing.js';
import { Taxi } from './ops/taxi.js';
import { PushTug } from './world/traffic.js';
import { TaxiGuide, drawTaxiMap } from './view/taxiguide.js';
import { Coach } from './ops/coach.js';
import { applyReroute, glideBlocked, openEnd, routeStatus } from './nav/reroute.js';
import { runwayOptions, estimate } from './nav/divert.js';
import { renderDest } from './ui/destpanel.js';
import { CoachUI } from './ui/coachui.js';
import { explain, hitRegion } from './ui/explain.js';
import { measureGfx } from './ui/gfxtest.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('kfs.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('kfs.' + k, JSON.stringify(v)); } catch { /* 무시 */ } },
};

/* ───────── 초기화 ───────── */
const quality = store.get('quality', 'medium');
const renderer = new THREE.WebGLRenderer({ antialias: quality !== 'low', powerPreference: 'high-performance', logarithmicDepthBuffer: true });
const dpr = window.devicePixelRatio || 1;
const baseRatio = quality === 'high' ? Math.min(dpr, 1.5) : quality === 'medium' ? Math.min(dpr, 1.0) : Math.min(dpr, 0.75);
renderer.setPixelRatio(baseRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = quality !== 'low';
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
$('view3d').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 1, 60000);
const env = createEnvironment(scene, quality);
const practice = createPracticeWorld(scene, quality);
let korea = null;                 // 노선 모드 선택 시 불러옴
let world = practice;
const rwy = practice.runways[0];

const ac = new Aircraft(world.groundAt);
const model = buildAircraftModel(quality);
scene.add(model.root);
const feel = new GroundFeel(scene, quality !== 'low');
const tug = new PushTug(scene); let floodK = 0;
const rig = new CameraRig(camera, renderer.domElement);
const cockpit = new Cockpit(quality);
let cockpit3d = store.get('cockpit3d_v2', false);
const PANEL_SIZES = { large: 0.40, medium: 0.32, small: 0.25 };
let panelSize = store.get('panelSize', 'medium');
rig.towerPos.copy(world.towerFor(ac.pos));
const input = new Input();
const minimap = new Minimap($('minimap'));
const ap = new Autopilot(ac);
const rings = new RouteGuide(scene);
rings.enabled = store.get('guide', false);
let ndRange = store.get('ndRange', 40);
// 지상 활주 (게이트 출발 · 도착 후 게이트 주기)
const taxi = new Taxi({
  atc: (k, d) => atc.ground(k, d),
  info: (t) => toast(t, 5000),
});
const taxiGuide = new TaxiGuide(scene);
let taxiInPlanned = false, arrivalTried = false, parkedAt = 0, taxiOutStart = null;
// 순항 자동 빨리 감기
const autoFf = { on: false, suppressed: false, done: false };
const brief = Object.assign(defaultBrief(), store.get('brief', {}));
let briefRes = null, briefKey = '';
const perfCache = {};
const clState = new ChecklistState();
const clPanel = new ChecklistPanel(clState);
let monitor = null, reportShown = false, lastWarnings = [];
// 5단계: 날씨 · 시간대 · 관제 · 고장
const weather = new Weather();
const clouds = new Clouds(scene);
const envCfg = Object.assign({ wx: 'calm', tod: 'day', fail: 'none', atc: false, cs: 'KFS101',
  custom: { dir: 270, spd: 12, gust: 0, turb: 0.25, vis: 10000, base: 3000, cover: 0.3 } }, store.get('env', {}));
const atc = new ATC({
  say: (t) => { if (store.get('callout', true)) audio.say(t, 1.08); },
  onMsg: (m) => showRadio(m),
  onDeviation: (t) => monitor?.add('flight', t, -5),
});
const failures = new FailureManager({ onFail: (f) => showEcam(f) });
const landLight = new THREE.SpotLight(0xfff2dd, 0, 1600, 0.24, 0.5, 2);
landLight.position.set(0, -1.2, -13); landLight.target.position.set(0, -40, -400);
model.root.add(landLight); model.root.add(landLight.target);
const inst = new Instruments($('hud'));
inst.scale = ({ large: 0.40, medium: 0.32, small: 0.25 })[store.get('panelSize', 'medium')] || 0.32;
const audio = new Audio();

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
});

/* ───────── 상태 ───────── */
let scenario = SCENARIOS.find(s => s.id === store.get('scenario', 'final4')) || SCENARIOS[1];
let mode = store.get('mode', 'route');
const route = Object.assign({ dep: 'RKSI', depRwy: '33L', dest: 'RKPC', destRwy: '07', start: 'takeoff' }, store.get('route', {}));
let timeScale = 1;
let flight = null;               // 노선 비행 기록 {start, depIcao, destIcao}
let weightKey = store.get('weight', 'normal');
let running = false, paused = false, modalOpen = true;
let speeds = ac.speeds();
let pendingResult = null;

/* ───────── 메뉴 ───────── */
function setWorld(w) {
  world = w;
  practice.group.visible = w === practice;
  if (korea) korea.group.visible = w === korea;
  ac.groundAt = w.groundAt;
  ac.isWater = w.kind === 'korea' ? w.isWater : null;
}

async function ensureKorea() {
  if (korea) return korea;
  $('loadingTerrain').hidden = false;
  korea = await createKoreaWorld(scene, quality, (f) => { $('loadBar').style.width = Math.round(f * 100) + '%'; });
  korea.setSat(store.get('sat', true)); korea.setScenery(store.get('scenery', 'auto')); korea.scenery.setLevel(store.get('gfxLevel', 3));
  scene.add(korea.group);
  minimap.setTerrain(korea);
  $('loadBar').style.width = '100%';
  $('loadingTerrain').hidden = true;
  return korea;
}

// 항공사 임무: 메뉴의 세 번째 갈래. 비행 자체는 노선 비행(mode 'route')과 같음
let menuTab = store.get('tab', mode); if (menuTab === 'airline') mode = 'route';
const desk = new AirlineDesk({ store, route, brief, env: envCfg, toast: (t, ms) => toast(t, ms), running: () => running && !ac.crashed && !reportShown,
  dirty: () => { briefKey = ''; }, openBiz: () => { for (const m of MODALS) $(m).hidden = m !== 'biz'; modalOpen = true; }, launch: () => launch(), openBrief: () => { desk.prepare(); openBrief(); } });
/** 메뉴의 '비행 시작': 임무 갈래면 고른 임무로, 아니면 임무 없이 */
function launch() { if (menuTab === 'airline') desk.begin(); else desk.drop(); return startFlight(); }

function rwyNames(icao) {
  const ap = AIRPORTS.find(a => a.icao === icao);
  return ap.runways.flatMap(r => [r.le, r.he]);
}
function buildRouteMenu() {
  const fill = (sel, items, val) => { sel.innerHTML = ''; for (const [v, t] of items) sel.add(new Option(t, v)); sel.value = val; };
  const aps = AIRPORTS.map(a => [a.icao, `${a.short} (${a.icao})`]);
  if (!rwyNames(route.dep).includes(route.depRwy)) route.depRwy = rwyNames(route.dep)[0];
  if (!rwyNames(route.dest).includes(route.destRwy)) route.destRwy = rwyNames(route.dest)[0];
  fill($('rDep'), aps, route.dep);
  fill($('rDest'), aps, route.dest);
  fill($('rDepRwy'), rwyNames(route.dep).map(n => [n, 'RWY ' + n]), route.depRwy);
  fill($('rDestRwy'), rwyNames(route.dest).map(n => [n, 'RWY ' + n]), route.destRwy);
  const list = $('routeStarts'); list.innerHTML = '';
  for (const st of ROUTE_STARTS) {
    const b = document.createElement('div');
    b.className = 'scen' + (st.id === route.start ? ' sel' : '');
    b.innerHTML = `<b>${st.title}</b><p>${st.desc}</p>`;
    b.onclick = () => { route.start = st.id; store.set('route', route); buildRouteMenu(); };
    b.ondblclick = () => launch();
    list.appendChild(b);
  }
  const a = AIRPORTS.find(x => x.icao === route.dep), b = AIRPORTS.find(x => x.icao === route.dest);
  let info = '';
  if (a !== b) {
    const R = 6371008.8, D = Math.PI / 180;
    const p1 = a.lat * D, p2 = b.lat * D, dl = (b.lon - a.lon) * D;
    const dist = 2 * R * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2)) / 1852;
    const brg = (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / D + 360) % 360;
    const fl = dist > 160 ? 'FL280' : 'FL200';
    info = `노선 <b>${a.short} → ${b.short}</b> · 거리 <b>${dist.toFixed(0)} NM</b> · 자방위 <b>${Math.round(trueToMag(brg))}°</b> · 권장 순항 ${fl} · 예상 약 ${Math.round(dist / 400 * 60 + 15)}분 (시간 가속 가능)`;
  } else info = '같은 공항 — 이착륙·장주 연습 (시작 방식에서 접근/최종접근을 고르면 도착 활주로로 접근합니다)';
  if (b.note) info += `<br>※ ${b.short}: ${b.note}`;
  $('routeInfo').innerHTML = info;
  $('optTraffic').value = store.get('traffic', 'normal');
  $('optSat').checked = store.get('sat', true); $('optScenery').value = store.get('scenery', 'auto');
  $('optShake').value = store.get('shake', 'normal');
  $('optTaxiIn').checked = store.get('taxiIn', true);
  $('optCruiseFf').value = String(store.get('cruiseFf', 4));
  $('optTodLead').value = String(store.get('todLead', 5));
  $('briefSum').textContent = briefRes && briefKey === routeKey() ? briefSummary(briefRes) : '기본값: 승객 150명 · 화물 1.5t · 연료 자동 계산 (눌러서 조정)';
}
['rDep', 'rDepRwy', 'rDest', 'rDestRwy'].forEach(id => $(id).addEventListener('change', () => {
  route.dep = $('rDep').value; route.dest = $('rDest').value;
  route.depRwy = $('rDepRwy').value; route.destRwy = $('rDestRwy').value;
  store.set('route', route); buildRouteMenu();
}));
document.querySelectorAll('.tabs [data-mode]').forEach(b => b.addEventListener('click', () => { menuTab = b.dataset.mode; mode = menuTab === 'airline' ? 'route' : menuTab; store.set('tab', menuTab); store.set('mode', mode); buildMenu(); }));

function buildMenu() {
  document.querySelectorAll('.tabs [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === menuTab));
  const air = menuTab === 'airline'; if (!running || ac.crashed || reportShown) desk.idle(air);
  $('airPanel').hidden = !air; $('envBox').hidden = air; $('speedsInfo').hidden = air; $('startBtn').textContent = air ? '임무 시작' : '비행 시작';
  if (air) desk.render();
  $('routePanel').hidden = menuTab !== 'route';
  $('practicePanel').hidden = mode !== 'practice';
  if (menuTab === 'route') buildRouteMenu();
  const list = $('scenarioList');
  list.innerHTML = '';
  for (const s of SCENARIOS) {
    const b = document.createElement('div');
    b.className = 'scen' + (s === scenario ? ' sel' : '');
    b.innerHTML = `<b>${s.title}</b><span class="badge">${s.badge}</span><p>${s.desc}</p>`;
    b.onclick = () => { scenario = s; store.set('scenario', s.id); buildMenu(); };
    b.ondblclick = () => launch();
    list.appendChild(b);
  }
  const ws = $('optWeight');
  if (!ws.options.length) for (const [k, w] of Object.entries(WEIGHTS)) ws.add(new Option(w.label, k));
  ws.value = weightKey;
  ws.parentElement.hidden = mode === 'route';    // 노선 비행은 운항 준비의 탑재량 사용
  $('optQuality').value = quality;
  $('optSound').checked = store.get('sound', true);
  $('optCallout').checked = store.get('callout', true);
  $('optGuide').checked = store.get('guide', false);
  $('optFd').checked = store.get('fd', true);
  $('opt3d').checked = cockpit3d;
  $('optPanel').value = panelSize;
  $('optCoach').value = coachUi.level;
  buildEnvMenu();
  updateSpeedsInfo();
}
function applyWeight() {
  if (mode === 'route') return;
  const w = WEIGHTS[weightKey];
  ac.payload = w.payload; ac.fuelInit = w.fuel;
}
function updateSpeedsInfo() {
  applyWeight();
  const m = AC.oew + ac.payload + ac.fuelInit;
  const sp = ac.speeds(m);
  $('speedsInfo').innerHTML =
    `참고 속도 (${(m / 1000).toFixed(1)}t): 이륙 <b>V1 ${sp.v1}</b> · <b>VR ${sp.vr}</b> · <b>V2 ${sp.v2}</b> kt ` +
    `&nbsp;|&nbsp; 착륙 FULL <b>VLS ${sp.vlsFull}</b> · <b>VAPP ${sp.vapp}</b> kt &nbsp;|&nbsp; 클린 최소 ${sp.greenDot} kt`;
}
$('optWeight').onchange = (e) => { weightKey = e.target.value; store.set('weight', weightKey); updateSpeedsInfo(); };
$('optQuality').onchange = (e) => {
  store.set('quality', e.target.value);
  if (confirm('그래픽 설정을 적용하려면 페이지를 다시 불러옵니다. 계속할까요?')) location.reload();
};
$('optSound').onchange = (e) => { store.set('sound', e.target.checked); audio.enabled = e.target.checked; };
$('optCallout').onchange = (e) => { store.set('callout', e.target.checked); audio.callouts = e.target.checked; };
$('optGuide').onchange = (e) => { store.set('guide', e.target.checked); rings.enabled = e.target.checked; };
$('optFd').onchange = (e) => { store.set('fd', e.target.checked); ap.fd = e.target.checked; };
$('opt3d').onchange = (e) => { cockpit3d = e.target.checked; store.set('cockpit3d_v2', cockpit3d); };
$('optPanel').onchange = (e) => { panelSize = e.target.value; store.set('panelSize', panelSize); inst.scale = PANEL_SIZES[panelSize]; };
$('optScenery').onchange = (e) => { store.set('scenery', e.target.value); korea?.setScenery(e.target.value); };
$('gfxBtn').onclick = async () => {
  const out = $('gfxOut'), btn = $('gfxBtn'); if (btn.disabled) return; btn.disabled = true; out.hidden = false; out.textContent = '측정 중… (몇 초 걸립니다)';
  await new Promise(r => setTimeout(r, 60));
  try {
    const use3d = cockpit3d && rig.view === 'cockpit', hide = (os) => () => { const v = os.filter(o => o.visible); if (!v.length) return null; v.forEach(o => { o.visible = false; }); return () => v.forEach(o => { o.visible = true; }); };
    const K = korea && world === korea ? korea : null, sc = K?.scenery, tr = K?.terrainRenderer;
    const cases = K ? [['나무·집', hide([sc.group])], ['땅', hide([tr.group])], ['공항·도시', hide(K.group.children.filter(o => o !== sc.group && o !== tr.group))]] : [];
    cases.push(['그림자', () => { if (!env.sun.castShadow) return null; env.sun.castShadow = false; return () => { env.sun.castShadow = true; }; }]);
    const r = await measureGfx(renderer, () => renderView(use3d), cases);
    out.textContent = `그래픽 칩: ${r.gpu}\n화면: ${r.px}${sc ? ` · 풍경 ${sc.density === 'auto' ? Math.round(sc.auto * 100) + '%' : sc.density}` : ''} · 최근 ${$('fps').textContent.replace('\n', ' · ')}\n`
      + r.rows.map(([n, ms, x], i) => `${i ? '  └ ' : ''}${n}: ${ms.toFixed(1)}ms ${x}`).join('\n') + (K ? '' : '\n(노선 비행 중에 재면 땅 · 공항 · 나무를 나눠 보여 줍니다)');
  } catch (e) { out.textContent = '측정하지 못했습니다: ' + e.message; }
  btn.disabled = false; out.scrollIntoView({ block: 'nearest' });
};
$('optSat').onchange = (e) => { store.set('sat', e.target.checked); korea?.setSat(e.target.checked); };
$('optShake').onchange = (e) => { store.set('shake', e.target.value); };
$('optTraffic').onchange = (e) => { store.set('traffic', e.target.value); };
$('optCoach').onchange = (e) => setCoach(e.target.value);
$('optTaxiIn').onchange = (e) => store.set('taxiIn', e.target.checked);
$('optCruiseFf').onchange = (e) => store.set('cruiseFf', +e.target.value);
$('optTodLead').onchange = (e) => store.set('todLead', +e.target.value);
$('startBtn').onclick = () => launch();
$('resumeBtn').onclick = () => closeModal('menu');

async function startFlight() {
  menuLive = planned = null;
  if (mode === 'route') {
    await ensureKorea();
    if (route.start !== 'cruise') await korea.preload(route.start === 'gate' || route.start === 'takeoff' ? route.dep : route.dest);
    setWorld(korea);
    if (!briefRes || briefKey !== routeKey()) recomputeBrief();
    applyBrief();
    speeds = ac.speeds(AC.oew + ac.payload + ac.fuelInit);
    taxi.reset();
    if (route.start === 'gate' && !setupGate()) route.start = 'takeoff';
    planTraffic();
    setupRoute(ac, korea, route, speeds);
    if (ac.toFlap === 2 && ac.wow && route.start !== 'gate') { ac.ctl.flapLever = 2; ac.flapPos = 2; ac.is1F = false; }
    flight = { startTime: ac.time, dep: route.dep, dest: route.dest };
  } else {
    taxi.reset();
    applyWeight();
    ac.toFlap = 1; ac.flexTemp = null;
    speeds = ac.speeds(AC.oew + ac.payload + ac.fuelInit);
    setWorld(practice);
    scenario.setup(ac, rwy, speeds);
    flight = null;
  }
  ac.hdgOffset = hdgOffsetAt();
  ac.updateDerived();
  timeScale = 1;
  Object.assign(autoFf, { on: false, suppressed: false, done: false });
  coach.reset(); coachUi.hide();
  taxiInPlanned = mode === 'route' && store.get('taxiIn', true);
  arrivalTried = false; parkedAt = 0; taxiOutStart = null;
  speeds = ac.speeds();
  setupAutoflight();
  setupMonitor();
  setupEnvironment();
  if (mode === 'route') desk.started({ nm: briefRes.nm, trip: briefRes.fuel.trip, taxi: briefRes.fuel.taxi }, monitor.c.fuelPlan.trip);
  input.pitch = input.roll = 0;
  running = true; paused = false;
  $('pauseLabel').hidden = true;
  $('result').hidden = true; $('crash').hidden = true; $('report').hidden = true;
  pendingResult = null; reportShown = false;
  const isTakeoff = mode === 'route' ? (route.start === 'takeoff' || route.start === 'gate') : scenario.id === 'takeoff';
  rig.set(isTakeoff ? 'cockpit' : rig.view);
  rig.towerPos.copy(world.towerFor(ac.pos));
  rig.update(ac, model, 0.016);
  if (world.prime) world.prime(camera.position);
  if (mode === 'route') minimap.mode = Math.max(minimap.mode, 1);
  audio.enabled = store.get('sound', true); audio.callouts = store.get('callout', true);
  audio.start(); audio.spoken.clear(); feel.shake.reset();
  closeModal('menu');
  const title = mode === 'route' ? `${route.dep} → ${route.dest} · ${ROUTE_STARTS.find(s => s.id === route.start).title}` : scenario.title;
  toast((desk.run ? `🏢 ${desk.run.m.title} · ` : desk.stash ? '연습 비행 (손익에 반영되지 않음) · ' : '') + title + (route.start === 'gate' && mode === 'route' ? ` — 게이트 ${taxi.stand.name}. E: 푸시백 요청, J: 자동 지상 활주` : isTakeoff ? ' — N: 주기 브레이크 해제, 4: TOGA' : ''), 5000);
}

/* 비행 중에 메뉴를 열면 지금 비행의 노선을 보관: 메뉴에서 도착지를 바꾸고 '계속 비행'을 누르면 목적지 변경으로 처리 */
let menuLive = null, planned = null;      // planned: 목적지를 바꾸기 전의 원래 도착지 (다시 시작할 때 되돌림)
function settleMenu(apply) {
  if (!menuLive) return;
  const { dest, destRwy } = route, live = menuLive; menuLive = null;
  Object.assign(route, live.route); mode = live.mode;
  if (apply && mode === 'route' && (dest !== route.dest || destRwy !== route.destRwy)) changeDest(dest, destRwy);
}
function restorePlanned() { if (planned) { Object.assign(route, planned); planned = null; } }

const MODALS = ['dest', 'menu', 'settings', 'help', 'brief', 'report', 'logbook', 'biz'];
function openModal(id) {
  for (const m of MODALS) $(m).hidden = m !== id;
  modalOpen = true;
  if (id === 'menu' && running) {
    if (ac.crashed || reportShown) { settleMenu(false); restorePlanned(); } else menuLive ??= { route: { ...route }, mode };
  }
  if (id === 'menu') { $('resumeBtn').hidden = !running || !!ac.crashed; $('endBtn').hidden = !running || reportShown; buildMenu(); }
  if (id === 'settings') buildSettings();
  if (id === 'help') buildHelp();
  audio.mute(true);
}
function closeModal(id) {
  $(id).hidden = true;
  if (id === 'settings' && running === false) return openModal('menu');
  if (id === 'help' && !running) return openModal('menu');
  modalOpen = MODALS.some(m => !$(m).hidden);
  if (!modalOpen) { audio.mute(paused); document.activeElement?.blur?.(); if (running) settleMenu(true); }     // 메뉴 입력칸에 초점이 남아 조종 키가 막히지 않게
}

/* ───────── 설정 화면 ───────── */
function buildSettings() {
  const s = input.settings;
  const tb = $('btnTable');
  const n = Math.max(8, input.padState.buttons.length || 8);
  tb.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const tr = document.createElement('tr'); tr.id = 'btnRow' + i;
    const sel = document.createElement('select');
    for (const [k, a] of Object.entries(ACTIONS)) sel.add(new Option(a.label, k));
    sel.value = s.buttons[i] || 'none';
    sel.onchange = () => { s.buttons[i] = sel.value; saveSettings(s); };
    tr.innerHTML = `<td class="bn">버튼 ${i}</td><td></td>`;
    tr.children[1].appendChild(sel);
    tb.appendChild(tr);
  }
  $('sensP').value = s.pitchSens; $('sensR').value = s.rollSens; $('invP').checked = s.invertPitch;
  const upd = () => { $('sensPv').textContent = (+$('sensP').value).toFixed(1) + '×'; $('sensRv').textContent = (+$('sensR').value).toFixed(1) + '×'; };
  upd();
  $('sensP').oninput = () => { s.pitchSens = +$('sensP').value; upd(); saveSettings(s); };
  $('sensR').oninput = () => { s.rollSens = +$('sensR').value; upd(); saveSettings(s); };
  $('invP').onchange = () => { s.invertPitch = $('invP').checked; saveSettings(s); };
  $('padInfo').textContent = input.padState.connected
    ? `연결된 조이스틱: ${input.padState.id} — 버튼을 누르면 해당 줄이 밝게 표시됩니다.`
    : '조이스틱이 감지되지 않았습니다. 조이스틱 버튼을 한 번 눌러주세요.';
}
$('setDefault').onclick = () => { input.settings = defaultSettings(); saveSettings(input.settings); buildSettings(); };
function drawStickTest() {
  const cv = $('stickCv'), g = cv.getContext('2d');
  g.clearRect(0, 0, 140, 140);
  g.strokeStyle = '#2a3a4b'; g.strokeRect(10, 10, 120, 120);
  g.beginPath(); g.moveTo(70, 10); g.lineTo(70, 130); g.moveTo(10, 70); g.lineTo(130, 70); g.stroke();
  const x = 70 + input.roll * 58, y = 70 + input.pitch * 58;   // 당김 = 아래
  g.fillStyle = '#2ec5ff'; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#8b9bab'; g.font = '11px sans-serif'; g.fillText('당김', 58, 140 - 2); g.fillText('밀기', 58, 9);
}

function buildHelp() {
  const s = input.settings;
  $('padHelp').innerHTML = '스틱: 앞/뒤 = 기수 내림/올림, 좌/우 = 기울임 (지상 저속: 앞바퀴 조향)<br>' +
    Object.entries(s.buttons).map(([b, a]) => `버튼 ${b}: ${ACTIONS[a]?.label || a}`).join('<br>');
}

/* ───────── 동작 처리 ───────── */
input.on('action', (a) => handleAction(a));
input.on('info', (t) => toast(t));
document.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => handleAction(b.dataset.act)));

function handleAction(a) {
  const c = ac.ctl;
  switch (a) {
    case 'menu': if (!$('menu').hidden && running) closeModal('menu'); else openModal('menu'); return;
    case 'help': if (!$('help').hidden) closeModal('help'); else openModal('help'); return;
    case 'settings': openModal('settings'); return;
    case 'closeSettings': closeModal('settings'); if (running) openModal('menu'); return;
    case 'closeHelp': closeModal('help'); return;
    case 'closeResult': $('result').hidden = true; return;
    case 'restart': $('result').hidden = true; settleMenu(false); restorePlanned(); startFlight(); return;
    case 'hud': inst.visible = !inst.visible; return;
    case 'checklist': if (running) clPanel.toggle(); return;
    case 'panelLook':
      if (!running) return;
      if (cockpit3d && rig.view === 'cockpit') { const p = rig.nextLook(); if (p) toast(`${p} (Q: 다음 시선)`, 1500); return; }
      { // 2D: 계기판 크기 순환 (크게 → 보통 → 작게 → 숨김)
        const order = ['large', 'medium', 'small', 'hidden'];
        const cur = inst.visible ? panelSize : 'hidden';
        const nx = order[(order.indexOf(cur) + 1) % order.length];
        if (nx === 'hidden') { inst.visible = false; toast('계기판 숨김 (Q: 다시 표시)'); }
        else { inst.visible = true; panelSize = nx; store.set('panelSize', nx); inst.scale = PANEL_SIZES[nx]; toast('계기판 ' + { large: '크게', medium: '보통', small: '작게' }[nx]); }
      }
      return;
    case 'logbook': showLogbook(); modalOpen = true; return;
    case 'closeLogbook': closeModal('logbook'); return;
    case 'closeBiz': $('biz').hidden = true; openModal('menu'); return;
    case 'closeReport': closeModal('report'); return;
    case 'closeBrief': closeModal('brief'); openModal('menu'); return;
    case 'closeDest': closeModal('dest'); return;
    case 'endFlight': $('crash').hidden = true; settleMenu(false); closeModal('menu'); finishFlight(); return;
    case 'map': minimap.mode = (minimap.mode + 1) % 3; toast(['지도 끄기', '지도: 전체', '지도: 주변 60NM'][minimap.mode]); return;
  }
  if (running && !modalOpen && (a === 'pushback' || a === 'autoTaxi')) return taxiAction(a);
  if (a === 'coachMode') { const L = ['full', 'tips', 'off']; setCoach(L[(L.indexOf(coachUi.level) + 1) % 3], true); return; }
  if (!running || modalOpen) return;
  if (a === 'coachDo') { if (!paused) coachUi.run(); return; }
  if (fcuAction(a)) return;
  switch (a) {
    case 'pause': paused = !paused; $('pauseLabel').hidden = !paused; audio.mute(paused); break;
    case 'reroute': reroute(); break;
    case 'destMenu': openDest(); break;
    case 'view': toast('시점: ' + rig.next()); break;
    case 'flapDown': case 'flapUp': setFlap(c.flapLever + (a === 'flapDown' ? 1 : -1)); break;
    case 'gear':
      if (ac.wow && c.gearDown) { toast('지상에서는 기어를 올릴 수 없습니다'); break; }
      c.gearDown = !c.gearDown; toast(c.gearDown ? '랜딩기어 내림' : '랜딩기어 올림'); break;
    case 'spoiler':
      if (ac.wow) { c.sbArmed = !c.sbArmed; toast(c.sbArmed ? '지상 스포일러 ARM' : '지상 스포일러 해제'); }
      else { c.sbLever = c.sbLever >= 1 ? 0 : c.sbLever >= 0.5 ? 1 : 0.5; toast('스피드브레이크 ' + Math.round(c.sbLever * 100) + '%'); }
      break;
    case 'spoilerArm': c.sbArmed = !c.sbArmed; toast(c.sbArmed ? '지상 스포일러 ARM' : '지상 스포일러 해제'); break;
    case 'parking': c.parking = !c.parking; toast(c.parking ? '주기 브레이크 설정' : '주기 브레이크 해제'); break;
    case 'reverse':
      if (!ac.wow) { toast('역추력은 지상에서만 사용할 수 있습니다'); break; }
      c.rev = !c.rev; c.revAmt = c.rev ? 0.8 : 0; if (c.rev) c.lever = 0; toast(c.rev ? '역추력' : '역추력 해제'); break;
    case 'thrIdle': c.rev = false; c.lever = 0; break;
    case 'thrCl': c.rev = false; c.lever = AC.detents.CL; break;
    case 'thrMct': c.rev = false; c.lever = AC.detents.MCT; break;
    case 'thrToga': c.rev = false; c.lever = 1; break;
    case 'gravityGear': c.gravityGear = true; c.gearDown = true; toast('랜딩기어 중력 비상 내림 — 약 20초'); break;
    case 'autobrake': c.autobrake = (c.autobrake + 1) % 4; toast('오토브레이크 ' + ['끔', 'LO', 'MED', 'MAX'][c.autobrake]); break;
    case 'timeUp': case 'timeDown': {
      const next = a === 'timeUp' ? Math.min(ac.wow ? 4 : 8, timeScale * 2) : Math.max(1, timeScale / 2);
      if (next > 1 && !timeAccelAllowed()) { toast(ac.wow ? '땅에서는 푸시백 · 자동 지상 활주(J) 중에만 빨리 감을 수 있습니다' : '땅에서 2,500 ft 이상 올라가면 빨리 감을 수 있습니다', 3500); break; }
      if (autoFf.on) { autoFf.on = false; autoFf.suppressed = true; }
      timeScale = next; toast(timeScale > 1 ? `${timeScale}배 빨리 감기` : '정상 속도'); updateNav(); break;
    }
  }
}

/** 플랩 레버를 n단으로 (키보드 · 3D 조종석 공통) */
function setFlap(n) {
  const c = ac.ctl, from = c.flapLever;
  c.flapLever = clamp(n, 0, 4);
  if (c.flapLever === from) return;
  if (c.flapLever === 1) ac.is1F = ac.wow || (from >= 2 && ac.ias < 210);
  toast('플랩 ' + (c.flapLever === 1 && ac.is1F ? '1+F' : AC.configs[c.flapLever].name));
}

/* 3D 조종석 마우스 조작 */
const cpCtl = new CockpitControls(cockpit, renderer.domElement, {
  ac, ap, toast, setFlap, act: handleAction, fcu: fcuAction, ndRange: () => ndRange,
  enabled: () => running && !modalOpen && !ac.crashed,
  manual: () => { if (taxi.auto) { taxi.auto = false; toast('추력 레버 조작 — 자동 지상 활주 해제'); } },
  click: () => audio.beep(1500, 0.02),
  explain: (panel, [u, v]) => { const r = coachUi.level !== 'off' && hitRegion(panel, u, v); return r ? explain(r[0], explainCtx()) : null; },
});

/* 초보자 안내 */
const coach = new Coach();
let lastGuideInfo = null, coachT = 0;
function explainCtx() { return { ac, ap, sp: speeds, ndRange, guide: lastGuideInfo }; }
const coachUi = new CoachUI({
  inst, dom: renderer.domElement, input, ctx: explainCtx, active: () => running && !modalOpen && !ac.crashed,
  actions: { act: handleAction, fcu: fcuAction, setFlap }, onSkip: () => { coach.skip(); coachT = 1; },
  beep: (tone) => { if (tone === 'do') audio.beep(1100, 0.06); else { audio.beep(1250, 0.12); setTimeout(() => audio.beep(1250, 0.12), 170); } },
});
coachUi.setLevel(store.get('coach', 'full'));
function setCoach(level, note = false) {
  coachUi.setLevel(level); store.set('coach', level); $('coachBtn').classList.toggle('on', level !== 'off'); $('optCoach').value = level;
  if (note) toast({ full: '초보자 안내: 단계 안내 + 계기 설명', tips: '초보자 안내: 계기 설명만 (계기에 마우스를 올리세요)', off: '초보자 안내 끔 (O 키로 다시 켜기)' }[level], 2500);
}
setCoach(coachUi.level);
/** 안내 갱신 (0.1초마다, 시간은 비행 시간 기준) */
function updateCoach(dt) {
  coachUi.tick(dt);
  if (coachUi.level !== 'full' || !running || !monitor || ac.crashed) { coachUi.hide(); return; }
  if (paused || modalOpen || (coachT += dt) < 0.1) return;
  const before = coach.step?.id;
  const out = coach.update(coachT * timeScale, { ac, ap, sp: speeds, taxi, flown: monitor.airborne, canDivert: mode === 'route', warnings: lastWarnings, atcWait: atc.enabled && !!atc.c && !atc.takeoffCleared,
    ff: { scale: timeScale, auto: autoFf.on, allowed: timeAccelAllowed() } });
  coachT = 0;
  if (timeScale > 1 && !autoFf.on && out.step.id !== before && ['do', 'now', 'warn'].includes(out.step.tone)) { timeScale = 1; toast('할 일이 있어 정상 속도로 돌아왔습니다', 2500); updateNav(); }
  coachUi.show(out);
}
$('ffBtn').onclick = () => {
  $('ffBtn').blur(); if (!running || modalOpen) return;
  if (timeScale < (ac.wow ? 4 : 8)) return handleAction('timeUp');
  if (autoFf.on) { autoFf.on = false; autoFf.suppressed = true; }
  timeScale = 1; toast('정상 속도'); updateNav();
};
let cpHinted = false;

let toastTimer = null;
function toast(text, ms = 1800) {
  const t = $('toast'); t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

/* ───────── 착륙 유도 (활주로 연장선 · 3° 활공경로) ───────── */
function computeGuide() {
  let best = null;
  for (const r of world.runways) for (const end of r.ends) {
    const loc = r.local(end, ac.pos);
    if (loc.u > 300 || loc.u < -20 * NM) continue;
    const hdgDiff = Math.abs(((ac.heading - end.hdg + 540) % 360) - 180);
    if (hdgDiff > 75) continue;
    const distLoc = r.L - loc.u + 300;                      // 반대쪽 끝 너머 로컬라이저
    const locDev = -Math.atan2(loc.v, distLoc) / DEG;
    if (Math.abs(locDev) > 10) continue;
    const dGs = 300 - loc.u;                                // 시단 300m 너머 활공경로 기준점
    const h = ac.pos.y - 2.9 - end.thr.y;
    const gsAng = Math.atan2(h, dGs) / DEG;
    const cand = { active: true, name: end.name, locDev, gsDev: gsAng - 3, gsValid: loc.u < 0 && dGs > 0, distNm: Math.max(0, -loc.u) / NM };
    // 노선 비행 중에는 도착 활주로를 우선 표시
    cand.pref = mode === 'route' && r.airport && r.airport.icao === route.dest && end.name === route.destRwy;
    if (!best || (cand.pref && !best.pref) || (cand.pref === best.pref && Math.abs(cand.locDev) < Math.abs(best.locDev))) best = cand;
  }
  return best;
}

/* ───────── 이벤트 · 경고 ───────── */
function processEvents() {
  while (ap.events.length) {
    const e = ap.events.shift();
    if (e === 'ap_off') { apOffAlert(); }
    if (e === 'retard') audio.say('retard', 1.1);
    if (e === 'go_around') {
      audio.say('go around, flaps', 1.1);
      const end = ap.app.end;
      const plan = new FlightPlan(world, { start: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9 }, end, cruiseAlt: ap.fcu.alt * FT });
      ap.plan = plan; rings.setPlan(plan);
      toast('복행 — 추력 TOGA, 플랩 한 단 올림, 상승 확인 후 기어 올림. 다시 접근하려면 HDG 누름(NAV) 후 APPR', 6000);
    }
  }
  while (ac.events.length) {
    const e = ac.events.shift();
    if (e.type === 'touchdown') { pendingResult = { td: e.data, at: performance.now() + 2500 }; feel.shake.touchdown(e.data.fpm); audio.touchdown(Math.min(1, 0.35 + Math.abs(e.data.fpm) / 500)); }
    if (e.type === 'tailstrike') { toast('⚠ 꼬리 접촉 (TAIL STRIKE)', 3000); }
    if (e.type === 'crash') {
      $('crashReason').textContent = e.reason;
      $('crash').hidden = false; $('crashAir').hidden = !desk.run;
      audio.mute(true);
    }
  }
  if (pendingResult && performance.now() > pendingResult.at && !ac.crashed) {
    const td = pendingResult.td;
    const r = evaluateLanding(td, world.runways, speeds.vapp);
    pendingResult = null;
    monitor?.onTouchdown({ ...r, fpm: Math.round(td.fpm) });
    $('resGrade').textContent = r.grade; $('resGrade').className = 'grade ' + r.grade;
    $('resTitle').textContent = `${r.title} (${r.pts}점)`;
    let sub = r.runway ? `활주로 ${r.runway}` : '활주로 밖 접지';
    if (flight && r.runway) {
      const mins = Math.round((td.time - flight.startTime) / 60);
      const apName = AIRPORTS.find(x => x.icao === (r.airport || flight.dest))?.short || '';
      sub = `${apName} ${sub} · 비행시간 ${mins}분`;
    }
    $('resSub').textContent = sub;
    $('resTable').innerHTML = r.items.map(it => `<tr><td>${it.label}</td><td class="g-${it.grade}">${it.value}</td><td class="muted">${it.note}</td></tr>`).join('');
    $('result').hidden = false;
    try {
      const log = store.get('logbook', []);
      log.unshift({ t: Date.now(), scen: scenario.id, pts: r.pts, grade: r.grade, fpm: Math.round(td.fpm) });
      store.set('logbook', log.slice(0, 50));
    } catch { /* 무시 */ }
  }
}

let warnKey = '';
function updateWarnings() {
  const ws = ac.crashed ? [] : ac.warnings();
  if (!ac.crashed && running && ac.airTime > 6 && terrainAhead()) ws.unshift({ id: 'TERRAIN', level: 'red', text: 'TERRAIN · PULL UP 지형 접근' });
  lastWarnings = ws;
  const key = ws.map(w => w.id).join(',');
  if (key !== warnKey) {
    warnKey = key;
    $('warnings').innerHTML = ws.map(w => `<div class="warn ${w.level}">${w.text}</div>`).join('');
  }
  if (paused || modalOpen) return;
  for (const w of ws) {
    if (w.id === 'STALL') audio.warn('STALL', 'stall, stall', 2);
    if (w.id === 'OVERSPEED') audio.warn('OVERSPEED', 'overspeed', 4);
    if (w.id === 'GEAR') audio.warn('GEAR', 'too low, gear', 4);
    if (w.id === 'SINK') audio.warn('SINK', 'sink rate', 3);
    if (w.id === 'TERRAIN') audio.warn('TERRAIN', 'terrain, terrain, pull up', 3);
    if (w.level === 'red' && timeScale > 1) { timeScale = 1; toast('경고 — 시간 가속 해제'); }
  }
}

/* 멈춘 채로 좌우 키를 누르면 움직이는 방법을 안내 (앞바퀴는 굴러가야 방향이 바뀜) */
let steerT = 0, steerHintAt = -1e9;
function steerHint(dt) {
  const st = taxi.active ? taxi.stage : null;
  if (!ac.wow || ac.gs > 0.5 * KT || Math.abs(input.roll) < 0.9 || st === 'push' || st === 'pushWait') { steerT = 0; return; }
  steerT += dt;
  if (steerT < 0.6 || performance.now() - steerHintAt < 10000) return;
  steerHintAt = performance.now();
  toast(st === 'gate' ? '게이트에 주기 중입니다 — E 키로 푸시백을 먼저 요청하세요'
    : ac.ctl.parking ? '멈춰 있어 방향이 바뀌지 않습니다 — N(주기 브레이크 해제) → W로 추력을 살짝 올린 뒤 ← → 로 조향하세요'
    : '멈춰 있어 방향이 바뀌지 않습니다 — W로 추력을 살짝 올려 움직이면서 ← → 로 조향하세요' + (taxi.active ? ' (자동 활주: J)' : ''), 6000);
}

/* ───────── 화면 그리기: 계기판에 가려진 바깥 풍경은 계산하지 않음 ───────── */
function renderView(use3d) {
  const W = window.innerWidth, H = window.innerHeight;
  // 자동 조절: 느리면 바깥 풍경의 해상도를 조금 낮춤 (계기 · 글씨는 별도라 그대로, 3D 조종석은 계기가 흐려지므로 제외)
  const ratio = baseRatio * (korea && world === korea && !use3d ? korea.scenery.resScale : 1);
  if (Math.abs(renderer.getPixelRatio() - ratio) > .001) renderer.setPixelRatio(ratio);
  if (use3d) {
    cockpit.aim(rig.look);
    const r = cockpit.windowRect(camera, W, H);
    renderer.autoClear = false; renderer.setScissorTest(false); renderer.clear();
    if (r) { renderer.setScissor(r.x, r.y, r.w, r.h); renderer.setScissorTest(true); renderer.render(scene, camera); renderer.setScissorTest(false); }
    renderer.clearDepth(); renderer.render(cockpit.scene, cockpit.cam);
    renderer.autoClear = true;
    return;
  }
  // 2D 조종석: 불투명한 계기판 틀 위쪽만
  const top = rig.view === 'cockpit' && inst.visible && inst.panelRect ? Math.ceil(inst.panelRect.y - 6) : H;
  const cut = top > 0 && top < H;
  if (cut) { renderer.setScissor(0, H - top, W, top); renderer.setScissorTest(true); }
  renderer.render(scene, camera);
  if (cut) renderer.setScissorTest(false);
}
/** MCDU 표시 (비행계획 요약) */
function mcduInfo() {
  if (mode !== 'route') return { title: 'PRACTICE', rows: [['WIND', windInfo() ? `${Math.round(windInfo().dir)}/${Math.round(windInfo().spd)}` : 'CALM']] };
  return { title: 'F-PLN SUMMARY', rows: [['FROM / TO', `${route.dep}/${route.dest}`], ['DEP RWY', route.depRwy], ['ARR RWY', route.destRwy], ['CRZ ALT', ap.plan ? `FL${String(Math.round(ap.plan.cruiseAlt / FT / 100)).padStart(3, '0')}` : '-----', '#3fd4ff'], ['VAPP', `${Math.round(speeds.vapp)} KT`, '#3fd4ff'], ['PHASE', monitor?.phase || '-', '#fff']] };
}

/** 노면 흔들림 · 덜컹 소리 (시간 가속 중에는 약하게) */
function groundShake(dt) {
  const r = world.runways.find(q => { const x = ac.pos.x - q.center.x, z = ac.pos.z - q.center.z; return Math.abs(x * q.dir.x + z * q.dir.z) < q.L / 2 + 60 && Math.abs(x * q.right.x + z * q.right.z) < q.W / 2 + 8; });
  const push = taxi.active && taxi.stage === 'push', v = Math.min(ac.gs, 90) || (push ? 1 : 0);
  feel.shake.step(dt, { v, wow: ac.wow, noseDown: ac.gearComp?.[0] > 0, onRunway: !!r, scale: SHAKE[store.get('shake', 'normal')] ?? 1 });
  if (feel.shake.thump > 0.02) { audio.thump(feel.shake.thump); feel.shake.thump = 0; }
}

/* ───────── 메인 루프 ───────── */
const DT = 1 / 120;
let acc = 0, last = performance.now(), fpsAcc = 0, fpsN = 0, hudT = 1, warnT = 0, spT = 0, fcuT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const frozen = !running || paused || modalOpen || !!ac.crashed;
  input.update(dt, ac, frozen);
  if (!frozen) {
    if (timeScale > 1 && !timeAccelAllowed()) { timeScale = 1; autoFf.on = false; toast(ac.wow ? '시간 가속 해제' : '저고도 — 시간 가속 해제'); }
    if (taxi.auto && input.manualGround()) { taxi.auto = false; toast('조종 입력 — 자동 지상 활주 해제'); }
    acc += dt * timeScale;
    let n = 0;
    const maxN = 24 * timeScale;
    const userTakeover = Math.abs(input.pitch) > 0.35 || Math.abs(input.roll) > 0.35;
    while (acc >= DT && n < maxN) {
      if (ap.ap && userTakeover) ap.disconnect('조종간 입력 — AP 해제');
      ac.wind = weather.sample(DT, ac.altFt, Math.max(0, ac.ra), ac.hdgOffset || 0);
      ap.update(DT);
      taxi.preStep(DT, ac);
      ac.step(DT); acc -= DT; n++;
      taxi.postStep(DT, ac);
    }
    if (n >= maxN) acc = 0;
    ac.hdgOffset = hdgOffsetAt();
  }
  if (!frozen) steerHint(dt);
  processEvents();
  if (running && monitor && !frozen) updateTaxi(dt * timeScale);
  if (running && monitor && !frozen) {
    monitor.update(dt * timeScale, lastWarnings, ap.lastGuide);
    if (monitor.t.stop && !reportShown && performance.now() > (pendingReportAt ||= performance.now() + 2500)) finishFlight();
    updateCruiseFf();
  }
  if (running && monitor && !frozen) {
    atc.update(dt * timeScale, ac, ap, monitor.phase, ap.lastGuide, ap.plan);
    failures.update(dt * timeScale, ac, ap, monitor.phase, speeds);
  }
  if (running && monitor) clPanel.tick({ ac, ap, vapp: speeds.vapp, phase: monitor.phase, dt, taxiStage: taxi.active || taxi.stage === 'parked' || taxi.stage === 'done' ? taxi.stage : null, onComplete: (cl) => toast('✓ 점검표: ' + cl.done) });

  model.root.position.copy(ac.pos);
  model.root.quaternion.copy(ac.q);
  // 3D 조종석: 렌더 전에 자세를 맞춰야 흔들림이 없음
  const use3d = cockpit3d && rig.view === 'cockpit';
  if (use3d) cockpit.build();
  rig.setPanel3d(cockpit3d); cockpit.root.visible = use3d;
  model.update(ac, now / 1000);
  rig.update(ac, model, dt * (frozen ? 1 : timeScale));
  feel.place(ac, rig.view);
  if (!frozen) groundShake(dt);
  if (rig.view === 'cockpit') feel.apply(camera);
  if (rig.view === 'tower') rig.towerPos.copy(world.towerFor(ac.pos));
  const camFt = camera.position.y / FT;
  env.update(camera, ac.pos, world.kind === 'korea' ? (quality === 'low' ? 40000 : 55000) : 34000, running && weather.inCloud(camFt));
  if (running && weather.base !== null) {
    const night = env.time === 'night';
    clouds.update(camera.position, weather.base * FT, weather.top * FT, weather.cover, scene.fog.far * 1.5, scene.fog.color,
      night ? { light: new THREE.Color(0.18, 0.2, 0.24), dark: new THREE.Color(0.08, 0.09, 0.11) } : env.time === 'day' ? { light: new THREE.Color(1, 1, 1), dark: new THREE.Color(0.72, 0.75, 0.8) } : { light: new THREE.Color(1, 0.86, 0.76), dark: new THREE.Color(0.55, 0.5, 0.55) });
  } else clouds.update(camera.position, null);
  // 밤 등화: 게이트에서는 끔, 지상 저속은 활주등(약하게), 이착륙은 착륙등
  const atGate = taxi.active && ['gate', 'pushWait', 'push', 'parked'].includes(taxi.stage) || taxi.stage === 'parked';
  landLight.visible = env.time === 'night';                        // 낮에는 조명 계산에서 아예 뺌 (세기 0이어도 모든 화소가 계산함)
  landLight.intensity = env.time !== 'night' || ac.gearPos <= 0.5 || !running || atGate ? 0 : ac.wow && ac.gs < 30 * KT ? 3e4 : 2.5e5;
  world.update(camera.position, ac.pos, frozen ? 0 : dt);
  tug.update(frozen ? 0 : dt * timeScale, ac, taxi, floodK);
  if (use3d) {
    cockpit.aim(rig.look);
    if (running && !modalOpen && !cpHinted && !$('toast').classList.contains('on')) { cpHinted = true; toast('3D 조종석: 버튼 · 노브 · 레버에 마우스를 올리면 조작법이 보입니다', 4500); }
  }
  cpCtl.update(dt);
  if (korea && world === korea) korea.updateBridges(frozen ? 0 : dt * timeScale, taxi);
  renderView(use3d);

  const guide = lastGuideInfo = computeGuide();
  const ndCtx = running ? { world, plan: ap.plan, ap, range: ndRange, airports: ndAirports(), wind: windInfo() } : null;
  // 계기판은 1초에 30번이면 충분 (매 프레임 그리면 그래픽 칩 부담이 큼)
  hudT += dt; if (hudT > 0.028) { inst.draw(ac, { view: rig.view, guide, speeds, ap, nd: ndCtx, panel3d: use3d }, frozen ? 0 : hudT); hudT = 0; }
  if (use3d) {
    cockpit.update(ac, ap, inst, { guide, speeds, nd: ndCtx || { world, plan: null, ap, range: ndRange, airports: [] }, mcdu: mcduInfo() }, lastWarnings, dt, env);
  }
  updateCoach(dt);
  rings.update(ac, ap.lastGuide ? ap.lastGuide.s : 0, running && !ac.crashed && !ac.wow);
  taxiGuide.update(taxi, dt);
  fcuT += dt; if (fcuT > 0.1) { fcuT = 0; updateFcu(); }
  audio.update(ac, rig.view, frozen);

  warnT += dt; if (warnT > 0.25) { warnT = 0; floodK = korea && world === korea ? korea.floodAt(ac.pos) : 0; model.setFlood(floodK); updateWarnings(); updateNav(); }
  const showTaxi = running && taxi.active && !ac.crashed;
  $('taxiPanel').hidden = !showTaxi;
  if (showTaxi) { if (!$('minimap').hidden) $('minimap').hidden = true; }
  else minimap.draw(ac, world, mode === 'route' && running ? route : null);
  spT += dt; if (spT > 2) { spT = 0; if (running) { const v = speeds.vapp; speeds = ac.speeds(); speeds.vapp = v; ap.speeds = speeds; } }
  if (!$('settings').hidden) {
    drawStickTest();
    input.padState.buttons.forEach((b, i) => { const r = $('btnRow' + i); if (r) r.classList.toggle('on', !!b); });
  }
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 1) {
    const f = fpsN / fpsAcc, sc = korea && world === korea ? korea.scenery : null; fpsAcc = 0; fpsN = 0;
    if (sc && running && !frozen && !document.hidden && (use3d ? sc.govern(f, 40, 50) : sc.govern(f))) store.set('gfxLevel', sc.level);
    $('fps').textContent = Math.round(f) + ' fps' + (sc?.cells.size && sc.density === 'auto' && sc.auto < .995 ? `\n풍경 ${Math.round(sc.auto * 100)}%${sc.resScale < 1 && !use3d ? ` 선명 ${Math.round(sc.res * 100)}%` : ''}` : '');
  }
}

// 시작 시 메뉴 뒤 배경으로 접근 장면을 보여줌
SCENARIOS[1].setup(ac, rwy, ac.speeds());
rig.set('chase');
buildMenu();
$('loading').remove();
requestAnimationFrame(frame);

// 디버그/테스트용
window.__kfs = {
  feel, audio,
  ac, rig, input, cockpit, cpCtl, inst, scene, camera, startFlight, handleAction, route, minimap, renderer, ap, rings,
  get world() { return world; }, get korea() { return korea; },
  setScenario: (id) => { scenario = SCENARIOS.find(s => s.id === id); mode = 'practice'; },
  setRoute: (cfg) => { Object.assign(route, cfg); mode = 'route'; },
  get timeScale() { return timeScale; }, get monitor() { return monitor; }, get running() { return running; }, get modalOpen() { return modalOpen; },
  /** 테스트용 빨리 감기 (초) */
  weather, atc, failures, env, setEnv: (cfg) => Object.assign(envCfg, cfg),
  ff(sec) { const n = Math.round(sec / DT); for (let i = 0; i < n && !ac.crashed; i++) { ac.wind = weather.sample(DT, ac.altFt, Math.max(0, ac.ra), ac.hdgOffset || 0); ap.update(DT); taxi.preStep(DT, ac); ac.step(DT); taxi.postStep(DT, ac); if (i % 120 === 0) { ac.hdgOffset = hdgOffsetAt(); if (running && monitor) updateTaxi(1); } } processEvents(); },
  taxi, tug, autoFf, coach, coachUi, desk, launch,
};

/* ───────── 2단계 보조 기능 ───────── */
function hdgOffsetAt() {
  if (world.kind !== 'korea') return 0;
  return world.hdgOffset(ac.pos.x, ac.pos.z) + MAG_VAR_W;
}
function timeAccelAllowed() {
  if (ac.crashed) return false;
  if (ac.wow) return taxi.active && (taxi.auto || taxi.stage === 'push' || taxi.stage === 'pushWait') && ac.gs < 30 * KT;
  return ac.raFt > 2500;
}
/** 지상 접근 경고: 현재 속도로 10~40초 뒤 위치의 지형과 비교 */
function terrainAhead() {
  if (ac.wow || ac.raFt > 5000 || ac.tas < 50) return false;
  const landing = ac.gearPos > 0.9 && ac.ctl.flapLever >= 3;
  for (const t of [10, 20, 30, 40]) {
    const x = ac.pos.x + ac.vel.x * t, z = ac.pos.z + ac.vel.z * t, y = ac.pos.y + ac.vel.y * t;
    const g = world.groundAt(x, z);
    // 이륙 · 복행 직후에는 낮은 것이 당연하므로 여유를 현재 높이에 맞춰 줄임 (올라가는 길의 산은 그대로 경고)
    const margin = landing ? 30 : ac.vel.y > 1 ? clamp(ac.ra * 0.5, 8, 150) : 150;
    if (y - g < margin && !(landing && nearRunway(x, z))) return true;
  }
  return false;
}
function nearRunway(x, z) {
  for (const r of world.runways) if (Math.hypot(x - r.center.x, z - r.center.z) < r.L / 2 + 6000) return true;
  return false;
}
/** 임무 비행: 정시 도착까지 남은 시간 한 줄 */
function airLine() {
  const m = desk.left(airMin()); if (m === null || !desk.run) return '';
  return `<br>🏢 ${desk.run.m.title} · ` + (m >= 0 ? `정시 도착까지 <b>${Math.floor(m)}분</b>` : `<b class="bad-t">${Math.ceil(-m)}분 지연</b>`);
}
function updateNav() {
  updateReroute();
  const box = $('navBox'), fb = $('ffBtn');
  $('destBtn').hidden = !running || mode !== 'route' || !!ac.crashed || !!monitor?.landing;
  fb.classList.toggle('on', timeScale > 1); fb.classList.toggle('dim', timeScale <= 1 && !(running && timeAccelAllowed()));
  fb.textContent = timeScale > 1 ? `⏩ ${timeScale}배` + (autoFf.on ? ` 자동 · 강하까지 ${Math.max(0, Math.round(autoFf.tSec / 60))}분` : '') : '⏩ 빨리 감기';
  if (!(running && mode === 'route' && korea && world === korea) || (taxi.active && ac.wow)) { box.hidden = true; return; }
  const nv = korea.nav(ac.pos, route.dest);
  const brg = Math.round(trueToMag(nv.brgTrue));
  const gs = Math.max(ac.gs / KT, 1);
  // 계획 경로 위에 있으면(또는 자동비행이 따라가는 중이면) 경로를 따라 남은 거리와 강하 지점, 벗어나 있으면 직선거리 기준
  // 활주로를 마주 보고 최종 접근 중이면(최종접근 시작 포함) 활주로 끝까지 직선거리
  const L = ap.loc, fin = !ac.wow && !ap.ga && L && L.u < (ac.raFt < 150 ? 2500 : 0) && -L.u < 13 * 1852 && L.hdgDiff < 30 && (L.u > -300 ? Math.abs(L.v) < 150 : Math.abs(L.locDev) < 5) && !(ap.ap && ap.lat === 'NAV');
  const g = ap.lastGuide, on = !fin && !ac.wow && g && g.i <= ap.plan.rwyIdx && (Math.abs(g.xte) < 5 * 1852 || ap.ap && ap.lat === 'NAV'), dist = fin ? Math.max(0, -L.u) / 1852 : on ? g.toRwy / 1852 : nv.distNm, left = on ? ap.plan.todDistance(g.s) / 1852 : 0;
  // 강하 중에는 점점 느려지고 마지막 20 NM은 약 175 kt
  const app = Math.min(dist, 20), cr = Math.max(0, Math.min(left, dist - app)), ete = (on ? cr / (ac.altFt * FT > ap.plan.cruiseAlt - 600 ? gs : (gs + 430) / 2) + (dist - app - cr) / ((gs + 270) / 2) + app / Math.min(175, Math.max(gs, 100)) : dist / gs) * 60;
  const tod = Math.max(0, (ac.altFt - nv.ap.elevFt - 3000) / 1000 * 3 + 10);   // 3NM/1000ft 강하 + 10NM
  box.hidden = false;
  box.style.top = '90px'; box.style.right = '10px'; box.style.left = 'auto';
  box.innerHTML = `목적지 <b>${nv.ap.short} ${nv.ap.icao}</b> · RWY ${route.destRwy}<br>` +
    `거리 <b>${nv.distNm.toFixed(0)} NM</b> · 방위 <b>${String(brg).padStart(3, '0')}°</b> (현재 ${String(Math.round(ac.dispHeading)).padStart(3, '0')}°)<br>` +
    (ac.wow && monitor?.landing ? '착륙했습니다' : `예상 ${ete < 600 ? Math.round(ete) + '분' : '--'}` + (fin ? ` · 활주로까지 ${dist.toFixed(1)} NM` : on ? ` · 경로로 ${Math.round(dist)} NM` + (left > 0 ? ` · 강하까지 ${Math.round(left)} NM` : '') : nv.distNm < 5 ? '' : ` · 강하 시작 약 ${Math.round(tod)} NM 전`) +
    (!fin && (on ? left <= 0 && ac.pos.y - 2.9 > ap.plan.profileAlt(g.s) + 1500 * FT : nv.distNm < tod) && ac.altFt > nv.ap.elevFt + 4000 ? ' <b>← 강하하세요</b>' : '')) + airLine();
}

/* ───────── 3단계: 자동비행 ───────── */
function setupAutoflight() {
  ap.reset();
  ap.fd = store.get('fd', true);
  ap.speeds = speeds;
  let dst, depEnd = null, destName = '', cruiseAlt;
  if (mode === 'route') {
    dst = findRunwayEnd(korea, route.dest, route.destRwy);
    if (route.start === 'takeoff') depEnd = findRunwayEnd(korea, route.dep, route.depRwy).end;
    destName = route.dest;
    if (route.start === 'cruise') cruiseAlt = ac.pos.y - 2.9;
  } else {
    dst = { rwy, end: rwy.ends[0] };
    if (scenario.id === 'takeoff') depEnd = rwy.ends[0];
    cruiseAlt = 3000 * FT;
    destName = 'TRNG';
  }
  if (mode === 'route' && briefRes && route.start !== 'cruise') cruiseAlt = briefRes.cruiseFt * FT;
  dst.end.blocked = glideBlocked(world, dst.end);
  const plan = new FlightPlan(world, { start: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9 }, depEnd, end: dst.end, destName, cruiseAlt });
  ap.plan = plan; ap.app = dst;
  rings.setPlan(plan);
  ap.fcu.hdg = Math.round(ac.dispHeading);
  ap.fcu.spd = Math.round(Math.max(ac.ias, 160));
  ap.fcu.alt = Math.round((ac.wow ? plan.cruiseAlt / FT : ac.altFt) / 100) * 100;
  const start = mode === 'route' ? route.start : scenario.id;
  if (start === 'cruise') {
    ac.ctl.lever = AC.detents.CL;
    ap.athr = true; ap.n1Trim = ac.n1;
    ap.ap = true; ap.setLat('NAV'); ap.setVert('ALT');
    ap.fcu.alt = Math.round(ac.altFt / 100) * 100;
    toast('AP1 · A/THR 켜진 상태로 순항 중 — ND의 T/D에서 강하하세요', 4000);
  }
}

/** 비행 중 새 경로를 만들 수 없는 이유 (없으면 '') */
function rerouteBar() {
  if (ac.wow || ac.raFt < 1000) return '땅에서 1,000 ft 이상 올라간 뒤에 새 경로를 만들 수 있습니다';
  if (!ap.app?.end.blocked && ap.loc && ap.loc.u < 0 && ap.loc.hdgDiff < 30 && Math.abs(ap.loc.locDev) < 3 && ac.raFt < 2500) return '착륙 접근 중입니다. 다시 접근하거나 다른 곳으로 가려면 4 키(TOGA)로 복행하세요';
  return '';
}
/** 지금 위치에서 목적지까지 새 경로 (Y 키 · 안내 창 · 화면 위 버튼). target { rwy, end, icao }: 목적지 변경 */
function reroute(target = null) {
  const bar = rerouteBar(); if (bar) { toast(bar, 3500); return false; }
  const was = target?.end.name || ap.app?.end.name, plan = applyReroute(world, ac, ap, target);
  if (!plan) { toast('여기서는 새 경로를 만들지 못했습니다. 조금 더 올라가거나 방향을 바꾼 뒤 다시 눌러 주세요', 5000); return false; }
  afterPlan(target);
  const end = ap.app.end;
  toast((target ? `목적지 변경: ${AIRPORTS.find(a => a.icao === target.icao).short} ` : '새 경로: ') + `활주로 ${end.name}까지 ${Math.round(plan.totalToRwy / 1852)} NM, 고도 ${ap.fcu.alt.toLocaleString()} ft` + (was !== end.name ? ` · ${was} 앞에 산이 있어 반대쪽 ${end.name}로 바꿨습니다` : '') + (ap.ap ? '' : ' · A 키로 오토파일럿을 켜면 따라갑니다'), 7000);
  return true;
}
/** 경로가 바뀐 뒤 표시 · 평가 · 관제 · 빨리 감기를 새 경로에 맞춤 */
function afterPlan(target) {
  const plan = ap.plan, end = ap.app.end, ft = Math.round(plan.cruiseAlt / FT / 100) * 100, to = target && AIRPORTS.find(a => a.icao === target.icao);
  rings.setPlan(plan);
  end.blocked = glideBlocked(world, end);
  if (monitor) { monitor.c.landRwy = ap.app; monitor.c.cruiseFt = ft; monitor.gates = {}; }
  if (mode === 'route') {
    if (end.name !== route.destRwy || to && to.icao !== route.dest) planned ??= { dest: route.dest, destRwy: route.destRwy };
    if (to && to.icao !== route.dest && monitor) {
      monitor.add('flight', `목적지 변경: ${AIRPORTS.find(a => a.icao === route.dest).short} → ${to.short}`, 0);
      monitor.c.destElevFt = to.elevFt;
      // 연료 평가: 지금까지 쓴 양 + 새 목적지까지. 이미 다른 공항으로 돌린 것이므로 교체공항 연료는 따로 요구하지 않음
      const fp = monitor.c.fuelPlan, e = estimate(plan, ac.mass, ac.fuel);
      if (fp) monitor.c.fuelPlan = { ...fp, trip: Math.round(monitor.startFuel - ac.fuel + e.use), alternate: ac.wow ? fp.alternate : 0 };
      if (flight) flight.dest = to.icao;
    }
    if (to) route.dest = to.icao;
    route.destRwy = end.name;
  }
  atc.reroute(ft, Math.round(plan.iafAlt / FT / 100) * 100, end.name, to ? { dest: to.icao, destElevFt: to.elevFt } : null, ac.wow);
  if (autoFf.on) timeScale = 1;
  Object.assign(autoFf, { on: false, suppressed: false, done: false, armed: false });
  updateNav();
}

/* ── 목적지 변경 (Shift+Y · 화면 위 버튼 · 비행 중 메뉴) ── */
function destBar() {
  if (mode !== 'route' || !korea) return '목적지는 노선 비행에서만 바꿀 수 있습니다';
  if (ac.wow) return monitor?.airborne ? '이미 착륙했습니다. 다른 공항으로 가려면 메뉴에서 새 비행을 시작하세요' : ac.gs > 30 * KT ? '이륙 활주 중에는 바꿀 수 없습니다. 이륙한 뒤 바꾸세요' : '';
  return rerouteBar().replace('새 경로를 만들 수', '목적지를 바꿀 수');
}
const groundStart = () => ac.wow ? { depEnd: route.start === 'takeoff' ? findRunwayEnd(korea, route.dep, route.depRwy).end : null } : null;
function openDest() {
  const bar = destBar(); if (bar) { toast(bar, 3500); return; }
  const comp = (end) => weather.components((end.hdg + korea.hdgOffset(end.thr.x, end.thr.z) + MAG_VAR_W + 360) % 360);
  const now = AIRPORTS.find(a => a.icao === route.dest);
  $('destNow').textContent = `지금 목적지: ${now.short} 활주로 ${route.destRwy} · 고르는 동안 비행은 멈춰 있습니다. ${weather.atis()} · 연료 ${Math.round(ac.fuel).toLocaleString()} kg`;
  renderDest($('destList'), {
    world, ground: groundStart(), mass: ac.mass, fuel: ac.fuel, extra: ac.wow ? 200 : 0, now: { icao: route.dest, rwy: route.destRwy },
    state: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9, track: ac.track, gs: Math.max(ac.gs, 60) },
    airports: AIRPORTS.map(a => ({ icao: a.icao, short: a.short, options: runwayOptions(world, korea.runways.filter(r => r.airport.icao === a.icao).flatMap(rwy => rwy.ends.map(end => ({ rwy, end }))), comp) })),
    onPick: (icao, rwyName) => { closeModal('dest'); changeDest(icao, rwyName); },
  });
  openModal('dest');
}
function changeDest(icao, rwyName) {
  const bar = destBar(); if (bar) { toast(bar, 3500); return false; }
  const target = { ...findRunwayEnd(korea, icao, rwyName), icao };
  if (!ac.wow) return reroute(target);
  // 이륙 전: 출발 활주로부터 계획을 다시 만듦
  const app = openEnd(world, target), same = icao === route.dest;
  ap.plan = new FlightPlan(world, { start: { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9 }, ...groundStart(), end: app.end, destName: icao, cruiseAlt: same ? ap.plan.cruiseAlt : undefined });
  ap.app = { rwy: app.rwy, end: app.end }; ap.fcu.alt = Math.round(ap.plan.cruiseAlt / FT / 100) * 100;
  afterPlan(target);
  const e = estimate(ap.plan, ac.mass, ac.fuel, 200);
  toast(`목적지 변경: ${AIRPORTS.find(a => a.icao === icao).short} 활주로 ${app.end.name} · ${Math.round(e.nm)} NM, 순항 ${ap.fcu.alt.toLocaleString()} ft` + (e.level === 'ok' ? '' : ' · ⚠ 연료가 빠듯합니다. 메뉴의 운항 준비에서 연료를 더 실으세요'), 7000);
  return true;
}
let rrNoted = '';
/** 경로 이탈 버튼과 알림 (단계 안내를 꺼 두었을 때도) */
function updateReroute() {
  const s = running && !ac.crashed ? routeStatus(ac, ap) : null;
  $('rrBtn').hidden = !s;
  const k = s ? s.why : '';
  if (k && k !== rrNoted && coachUi.level !== 'full') toast({ off: '계획 경로에서 벗어났습니다', high: '이대로 내려가기에는 너무 높습니다', past: '목적지 활주로를 지나쳤습니다', blocked: `${ap.app.end.name} 활주로 앞에 산이 있어 자동착륙을 할 수 없습니다` }[k] + ' — Y 키: 새 경로 만들기', 5000);
  if (k || !ap.lastGuide || Math.abs(ap.lastGuide.xte) < 3 * 1852) rrNoted = k;
}

function ndAirports() {
  if (world.kind === 'korea') return korea.airports.map(a => ({ x: a.geo.pos.x, z: a.geo.pos.z, name: a.icao }));
  return [{ x: 0, z: 0, name: 'TRNG' }];
}

let apOffTimer = null;
function apOffAlert() {
  let el = document.getElementById('apOff');
  if (!el) { el = document.createElement('div'); el.id = 'apOff'; el.textContent = 'AP OFF'; document.body.appendChild(el); }
  el.hidden = false;
  clearTimeout(apOffTimer); apOffTimer = setTimeout(() => { el.hidden = true; }, 2500);
  audio.beep(880, 0.15); setTimeout(() => audio.beep(660, 0.15), 180); setTimeout(() => audio.beep(880, 0.15), 360);
}

/** FCU 조작 (키보드 · 버튼 공통). 처리했으면 true */
function fcuAction(a, shift = false) {
  const big = shift;
  switch (a) {
    case 'ap': ap.toggleAP(); break;
    case 'athr':
      ap.toggleATHR();
      if (ap.athr && ac.ctl.lever > AC.detents.CL + 0.01) toast('A/THR은 추력 레버가 CL(2) 이하일 때 작동합니다');
      break;
    case 'loc': ap.armLoc(); break;
    case 'appr': ap.armAppr(); break;
    case 'fd': ap.fd = !ap.fd; store.set('fd', ap.fd); toast(ap.fd ? 'FD 켜짐' : 'FD 꺼짐'); break;
    case 'guide': rings.enabled = !rings.enabled; store.set('guide', rings.enabled); toast(rings.enabled ? '3D 경로 링 켜짐' : '3D 경로 링 꺼짐'); break;
    case 'ndDn': case 'ndUp': {
      const i = ND_RANGES.indexOf(ndRange);
      ndRange = ND_RANGES[Math.max(0, Math.min(ND_RANGES.length - 1, (i < 0 ? 2 : i) + (a === 'ndUp' ? 1 : -1)))];
      store.set('ndRange', ndRange); break;
    }
    case 'spd-': ap.setSpd(big ? -10 : -1); break;
    case 'spd+': ap.setSpd(big ? 10 : 1); break;
    case 'spdPull': ap.pullSpd(); break;
    case 'spdPush': ap.pushSpd(); break;
    case 'hdg-': ap.setHdg(big ? -10 : -1); break;
    case 'hdg+': ap.setHdg(big ? 10 : 1); break;
    case 'hdgPull': ap.pullHdg(); break;
    case 'hdgPush': ap.pushHdg(); break;
    case 'alt-': ap.setAlt(big ? -1000 : -100); break;
    case 'alt+': ap.setAlt(big ? 1000 : 100); break;
    case 'altPull': ap.pullAlt(); break;
    case 'altPush': ap.pushAlt(); break;
    case 'vs-': ap.setVs(-100); break;
    case 'vs+': ap.setVs(100); break;
    case 'vsPull': ap.pullVs(); break;
    case 'vsPush': ap.pushVs(); break;
    default: return false;
  }
  updateFcu();
  return true;
}
document.querySelectorAll('#fcu [data-f]').forEach(b => b.addEventListener('click', (e) => { if (running && !modalOpen) fcuAction(b.dataset.f, e.shiftKey); b.blur(); }));
document.querySelectorAll('#fcu .fcu-sec').forEach(sec => {
  const k = sec.dataset.k;
  sec.querySelector('.win').addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!running || modalOpen) return;
    fcuAction(k + (e.deltaY < 0 ? '+' : '-'), e.shiftKey);
  }, { passive: false });
});

function updateFcu() {
  const el = $('fcu');
  el.hidden = !running || !inst.visible;
  if (el.hidden) return;
  const f = ap.fcu;
  $('fSpd').textContent = f.spdMan ? '---●' : String(f.spd);
  const latMan = ['NAV', 'LOC*', 'LOC', 'LAND', 'ROLL OUT'].includes(ap.lat);
  $('fHdg').textContent = latMan ? '---●' : String(f.hdg).padStart(3, '0');
  $('fAlt').textContent = String(f.alt).padStart(5, '0') + (['CLB', 'DES'].includes(ap.vert) ? '●' : '');
  $('fVs').textContent = ap.vert === 'V/S' ? (f.vs >= 0 ? '+' : '−') + String(Math.abs(f.vs)).padStart(4, '0') : '-----';
  const set = (id, lit, arm) => { const b = $(id); b.classList.toggle('lit', !!lit); b.classList.toggle('arm', !lit && !!arm); };
  set('bAp', ap.ap); set('bAthr', ap.athr, ap.athrArmed);
  set('bLoc', ['LOC*', 'LOC', 'LAND'].includes(ap.lat) && !ap.armed.gs && !['G/S', 'G/S*', 'LAND'].includes(ap.vert), ap.armed.loc && !ap.armed.gs);
  set('bAppr', ['G/S', 'G/S*', 'LAND', 'FLARE'].includes(ap.vert), ap.armed.gs);
  set('bFd', ap.fd); set('bGuide', rings.enabled);
  $('fcuMsg').textContent = ap.msg || '';
}

/* ───────── 4단계: 운항 준비 · 감시 · 평가 ───────── */
let pendingReportAt = 0;
function routeKey() { return `${route.dep}|${route.depRwy}|${route.dest}|${route.destRwy}`; }
function routeGeo() {
  const dep = findRunwayEnd(korea, route.dep, route.depRwy), dst = findRunwayEnd(korea, route.dest, route.destRwy);
  const plan = new FlightPlan(korea, { start: { x: dep.end.thr.x, z: dep.end.thr.z, alt: dep.end.thr.y }, depEnd: dep.end, end: dst.end });
  const depAp = AIRPORTS.find(a => a.icao === route.dep), dstAp = AIRPORTS.find(a => a.icao === route.dest);
  return {
    planDistNm: plan.totalToRwy / NM, planCruiseFt: Math.round(plan.cruiseAlt / FT / 1000) * 1000,
    depRwyLen: Math.round(dep.rwy.L), destRwyLen: Math.round(dst.rwy.L), depElevFt: depAp.elevFt, destElevFt: dstAp.elevFt,
    speedsFor: (m) => ac.speeds(m),
    wind: (() => {
      const wx = new Weather();
      wx.set(envCfg.wx === 'custom' ? envCfg.custom : WX_PRESETS[envCfg.wx]);
      const mag = (dst.end.hdg + korea.hdgOffset(dst.end.thr.x, dst.end.thr.z) + MAG_VAR_W + 360) % 360;
      wx.resolve(mag);
      const c = wx.components(mag);
      return wx.spd < 1 ? null : { text: wx.atis(), head: c.head, cross: c.cross };
    })(),
  };
}
function recomputeBrief() {
  briefRes = computeBrief(brief, route, routeGeo(), perfCache);
  briefKey = routeKey();
  return briefRes;
}
function applyBrief() {
  const r = briefRes;
  ac.payload = r.payload;
  let fuel = r.fuel.block - (route.start === 'gate' ? 0 : r.fuel.taxi);
  if (route.start === 'cruise') fuel -= r.fuel.trip * 0.5;
  if (route.start === 'app12' || route.start === 'final4') fuel -= r.fuel.trip * 0.95;
  ac.fuelInit = Math.max(1500, fuel);
  ac.toFlap = +brief.toFlap;
  ac.flexTemp = r.thrust === 'FLEX' ? r.flexTemp : null;
}
async function openBrief() {
  await ensureKorea();
  toast('이착륙 성능 계산 중…', 1500);
  await new Promise(r => setTimeout(r, 30));
  for (const m of MODALS) $(m).hidden = m !== 'brief';
  modalOpen = true;
  const upd = () => { recomputeBrief(); renderBrief(brief, briefRes, route); };
  upd();
  const bind = (id, key, num = false) => { $(id).onchange = () => { brief[key] = num ? +$(id).value : $(id).value; if (!desk.stash) store.set('brief', brief); upd(); }; };
  $('bPax').disabled = $('bCargo').disabled = !!desk.stash;      // 임무의 탑재량은 정해져 있음
  bind('bPax', 'pax', true); bind('bCargo', 'cargo', true); bind('bExtra', 'extra', true); bind('bFl', 'fl');
  bind('bAltn', 'altn'); bind('bFlap', 'toFlap', true); bind('bThr', 'thrust'); bind('bFlex', 'flex'); bind('bAb', 'ab', true);
}
$('briefBtn').onclick = () => openBrief();
$('bApply').onclick = () => { closeModal('brief'); launch(); };
$('bSave').onclick = () => { closeModal('brief'); openModal('menu'); };
$('lbCsv').onclick = () => exportCsv();
$('lbClear').onclick = () => clearLog();

function setupMonitor() {
  clState.reset();
  const start = mode === 'route' ? route.start : scenario.id;
  const exp = {
    gate: ['before_start', 'before_to', 'after_to', 'approach', 'landing', 'after_ldg'],
    takeoff: ['before_to', 'after_to', 'approach', 'landing', 'after_ldg'],
    cruise: ['approach', 'landing', 'after_ldg'], free: ['approach', 'landing', 'after_ldg'],
    app12: ['approach', 'landing', 'after_ldg'], final12: ['approach', 'landing', 'after_ldg'], circuit: ['approach', 'landing', 'after_ldg'],
    final4: ['landing', 'after_ldg'],
  }[start] || [];
  clState.current = exp[0] || 'before_to';
  clState.allowed = exp;
  const depAp = mode === 'route' ? AIRPORTS.find(a => a.icao === route.dep) : { elevFt: 0 };
  const dstAp = mode === 'route' ? AIRPORTS.find(a => a.icao === route.dest) : { elevFt: 0 };
  monitor = new FlightMonitor({
    ac, ap, vr: speeds.vr, vapp: speeds.vapp, depElevFt: depAp.elevFt, destElevFt: dstAp.elevFt,
    cruiseFt: ap.plan ? ap.plan.cruiseAlt / FT : null, checklists: clState, expectedChecklists: exp,
    fuelPlan: mode === 'route' && briefRes ? { trip: Math.round(briefRes.fuel.trip * (start === 'takeoff' || start === 'gate' ? 1 : start === 'cruise' ? 0.5 : 0.05)) + (start === 'gate' ? briefRes.fuel.taxi : 0) + (store.get('taxiIn', true) ? Math.round(briefRes.fuel.taxi * 0.6) : 0), reserve: briefRes.fuel.reserve, alternate: briefRes.fuel.alternate } : null,
    startedOnGround: ac.wow, landRwy: ap.app,
    taxiStage: () => taxi.stage, taxiIn: () => taxiInPlanned,
  });
  pendingReportAt = 0;
}
/** 푸시백(출발)부터 지금 또는 주기까지 걸린 게임 속 시간(분) */
const airMin = () => monitor?.t.off == null ? 0 : ((monitor.t.stop ?? ac.time) - monitor.t.off) / 60;
function finishFlight() {
  if (!monitor || reportShown) return;
  settleMenu(false);
  reportShown = true;
  const start = mode === 'route' ? ROUTE_STARTS.find(s => s.id === route.start).title : scenario.title;
  const routeText = mode === 'route' ? `${route.dep} ${route.depRwy} → ${route.dest} ${route.destRwy} · ${start}` : `연습 공항 · ${start}`;
  const wxTxt = envCfg.wx !== 'calm' ? ' · ' + (envCfg.wx === 'custom' ? '사용자 날씨' : WX_PRESETS[envCfg.wx].label.split(' (')[0]) : '';
  const todTxt = envCfg.tod !== 'day' ? ' · ' + { dawn: '새벽', dusk: '석양', night: '야간' }[envCfg.tod] : '';
  const failTxt = failures.fired ? ' · 고장: ' + FAILURES[failures.pick].label : '';
  const rep = monitor.report({ routeText: routeText + wxTxt + todTxt + failTxt });
  const pl = mode === 'route' ? desk.finish(rep, { usedMin: airMin(), landedAt: rep.landing ? AIRPORTS.find(a => korea.nav(ac.pos, a.icao).distNm < 4)?.icao ?? null : null }) : null;
  for (const m of MODALS) $(m).hidden = true;
  showReport(rep, pl?.html); modalOpen = true;
  saveLog({
    date: rep.date, route: mode === 'route' ? `${route.dep}→${route.dest}` : '연습', start, flightMin: rep.flightMin, blockMin: rep.blockMin,
    fuelUsed: rep.fuelUsed, fuelRemain: rep.fuelRemain, maxAlt: rep.maxAlt, landingGrade: rep.landing?.grade ?? null, landingPts: rep.landing?.pts ?? null,
    fpm: rep.landing?.fpm ?? null, ga: rep.ga, overall: rep.overall, grade: rep.grade, crashed: rep.crashed,
  });
}

/* ───────── 5단계: 환경 · 훈련 ───────── */
function buildEnvMenu() {
  const wp = $('wxPreset');
  if (!wp.options.length) {
    for (const [k, p] of Object.entries(WX_PRESETS)) wp.add(new Option(p.label, k));
    wp.add(new Option('사용자 설정', 'custom'));
    for (const [k, f] of Object.entries(FAILURES)) $('failSel').add(new Option(f.label, k));
    const save = () => { store.set('env', envCfg); envSummary(); };
    wp.onchange = () => { envCfg.wx = wp.value; $('wxCustom').hidden = wp.value !== 'custom'; save(); };
    $('tod').onchange = () => { envCfg.tod = $('tod').value; save(); };
    $('failSel').onchange = () => { envCfg.fail = $('failSel').value; save(); };
    $('atcOn').onchange = () => { envCfg.atc = $('atcOn').checked; save(); };
    $('callsign').onchange = () => { envCfg.cs = ($('callsign').value || 'KFS101').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); save(); };
    const cf = [['wDir', 'dir'], ['wSpd', 'spd'], ['wGust', 'gust'], ['wTurb', 'turb'], ['wVis', 'vis'], ['wBase', 'base'], ['wCover', 'cover']];
    for (const [id, k] of cf) $(id).onchange = () => { envCfg.custom[k] = +$(id).value; save(); };
  }
  wp.value = envCfg.wx; $('tod').value = envCfg.tod; $('failSel').value = envCfg.fail; $('atcOn').checked = envCfg.atc; $('callsign').value = envCfg.cs;
  const c = envCfg.custom;
  $('wDir').value = c.dir; $('wSpd').value = c.spd; $('wGust').value = c.gust; $('wTurb').value = c.turb; $('wVis').value = c.vis; $('wBase').value = c.base; $('wCover').value = c.cover;
  $('wxCustom').hidden = envCfg.wx !== 'custom';
  envSummary();
}
function envSummary() {
  const t = { day: '낮', dawn: '새벽', dusk: '석양', night: '밤' }[envCfg.tod];
  const w = envCfg.wx === 'custom' ? `바람 ${envCfg.custom.dir}°/${envCfg.custom.spd}kt` : WX_PRESETS[envCfg.wx].label.split(' (')[0];
  $('envSum').textContent = `— ${w} · ${t}${envCfg.atc ? ' · 관제' : ''}${envCfg.fail !== 'none' ? ' · 고장: ' + FAILURES[envCfg.fail].label : ''}`;
}
function destRunwayMag() {
  if (!ap.app) return 0;
  return (ap.app.end.hdg + hdgOffsetAt() + 360) % 360;
}
function setupEnvironment() {
  const p = envCfg.wx === 'custom' ? { ...envCfg.custom, base: envCfg.custom.cover > 0 ? envCfg.custom.base : null } : WX_PRESETS[envCfg.wx];
  weather.set(p);
  weather.resolve(destRunwayMag());
  env.setConditions({ time: envCfg.tod, vis: weather.vis, overcast: weather.cover > 0.8 ? weather.cover : weather.cover * 0.3 });
  practice.setNight(envCfg.tod === 'night');
  korea?.setNight(envCfg.tod === 'night');
  // 공항 불빛: 밤 1, 새벽·석양 0.5, 저시정 0.35 · 건물 그림자: 흐리면 옅게
  const dim = weather.vis < 5000 ? 0.35 : 0;
  korea?.setLight({ level: { night: 1, dawn: 0.5, dusk: 0.5 }[envCfg.tod] ?? dim, sun: env.sunDir,
    shadow: envCfg.tod === 'night' ? 0 : ({ dawn: 0.28, dusk: 0.28 }[envCfg.tod] ?? 0.48) * (1 - Math.min(1, weather.cover)) });
  clouds.key = '';
  // 관제
  atc.enabled = envCfg.atc;
  $('radio').hidden = true;
  if (envCfg.atc) {
    const start = mode === 'route' ? route.start : scenario.id;
    const depAp = mode === 'route' ? AIRPORTS.find(a => a.icao === route.dep) : null;
    const dstAp = mode === 'route' ? AIRPORTS.find(a => a.icao === route.dest) : null;
    const wxEn = () => weather.spd < 1 ? 'calm' : `${String(Math.round(weather.dir / 10) * 10 || 360).padStart(3, '0')} at ${Math.round(weather.spd)}${weather.gust ? ` gusting ${Math.round(weather.spd + weather.gust)}` : ''}`;
    atc.start({
      cs: envCfg.cs, dep: mode === 'route' ? route.dep : 'TRNG', dest: mode === 'route' ? route.dest : 'TRNG',
      depRwy: mode === 'route' ? route.depRwy : '33L', destRwy: mode === 'route' ? route.destRwy : '33L', start,
      cruiseFt: Math.round((ap.plan ? ap.plan.cruiseAlt / FT : 5000) / 100) * 100,
      iafFt: Math.round((ap.plan ? ap.plan.iafAlt / FT : 3000) / 100) * 100,
      depElevFt: depAp ? depAp.elevFt : 0, destElevFt: dstAp ? dstAp.elevFt : 0,
      wxText: () => weather.atis(), wxEn,
    });
  }
  // 고장
  ac.fail = { eng: [false, false], gear: false, flaps: false };
  ac.ctl.gravityGear = false;
  failures.reset(envCfg.fail);
  $('ecam').hidden = true;
}
let radioTimer = null;
function showRadio(m) {
  $('radioFrom').textContent = '📻 ' + m.from;
  $('radioKo').textContent = m.ko;
  $('radioEn').textContent = m.en + (m.readEn ? `  ↳ ${m.readEn}` : '');
  $('radio').hidden = false;
  clearTimeout(radioTimer); radioTimer = setTimeout(() => { $('radio').hidden = true; }, 11000);
}
function showEcam(f) {
  $('ecamTitle').textContent = '⚠ ' + f.title;
  $('ecamSteps').innerHTML = f.steps.map(x => `<li>${x}</li>`).join('');
  $('ecam').className = f.level === 'amber' ? 'amber' : '';
  $('ecam').hidden = false;
  audio.warn('FAIL', f.level === 'red' ? 'engine failure' : 'caution', 1);
  for (let i = 0; i < 3; i++) setTimeout(() => audio.beep(f.level === 'red' ? 1000 : 700, 0.2), i * 300);
  if (timeScale > 1) { timeScale = 1; }
  monitor?.add('flight', `고장 발생: ${f.title.split(' · ')[1] || f.title}`, 0);
  clPanel.visible = false; $('clPanel').hidden = true;
}
$('ecamOk').onclick = () => { $('ecam').hidden = true; };
function windInfo() {
  const w = ac.wind;
  const spd = Math.hypot(w.x, w.z) / KT;
  if (spd < 1) return null;
  const toGrid = Math.atan2(w.x, -w.z) / DEG;
  const fromMag = (toGrid + 180 + (ac.hdgOffset || 0) + 720) % 360;
  return { dir: fromMag, spd };
}

/* ───────── 지상 활주 ───────── */
/** 게이트 출발: 출발 활주로까지 경로가 있는 게이트를 골라 배치 */
function setupGate() {
  const apObj = korea.airports.find(a => a.icao === route.dep);
  const r = apObj?.geo.runways.find(x => x.le === route.depRwy || x.he === route.depRwy);
  if (!apObj?.net || !r || !apObj.net.rwyNodes.get(r)) { toast(`활주로 ${route.depRwy}는 유도로 자료가 없어 활주로에서 시작합니다`, 5000); return false; }
  const endIsA = r.le === route.depRwy;
  const stands = apObj.net.stands.slice().sort(() => Math.random() - 0.5);
  for (const st of stands) {
    if (!taxi.setupDeparture(apObj, st, r, endIsA)) continue;
    ac.placeOnGround(st.x, st.z, st.hdg);
    ac.ctl.flapLever = 0; ac.flapPos = 0; ac.is1F = false; ac.ctl.sbArmed = false; ac.ctl.autobrake = 0;
    return true;
  }
  toast(`활주로 ${route.depRwy} 끝까지 이어진 유도로 자료가 없어 활주로에서 시작합니다`, 5000);
  return false;
}

function taxiAction(a) {
  if (a === 'pushback') {
    if (taxi.active && taxi.stage === 'gate') { taxi.requestPushback(); toast(atc.enabled ? '푸시백 요청 — 지상관제 승인 대기' : '푸시백을 시작합니다', 2500); }
    else toast(taxi.active && taxi.mode === 'out' ? '이미 푸시백했습니다' : '게이트에서 출발할 때만 사용합니다 (시작 방식: 게이트에서 출발)');
    return;
  }
  if (!taxi.active || !ac.wow) { toast('자동 지상 활주는 지상 활주 안내 중에만 사용할 수 있습니다'); return; }
  if (['gate', 'pushWait', 'push'].includes(taxi.stage)) { toast('먼저 푸시백을 하세요 (E)'); return; }
  if (taxi.stage === 'exit' && ac.gs > 40 * KT) { toast('충분히 감속한 뒤 사용할 수 있습니다'); return; }
  taxi.auto = !taxi.auto;
  if (!taxi.auto && timeScale > 1 && ac.wow) timeScale = 1;
  toast(taxi.auto ? '자동 지상 활주 — 안내선을 따라 이동하고 정지선에서 멈춥니다 (조종 입력 시 해제 · = 키: 시간 가속)' : '자동 지상 활주 해제', 4000);
}

/** 주기된 비행기 · 지상 차량 배치: 비행마다 새로 (내 게이트는 비움) */
const TRAFFIC = { off: 0, normal: 0.55, busy: 0.9 };
function planTraffic() {
  for (const a of korea.airports) a.net.freeStands = null;
  korea.planTraffic(Math.floor(Math.random() * 1e6), TRAFFIC[store.get('traffic', 'normal')] ?? TRAFFIC.normal, taxi.stand ? { [route.dep]: [taxi.stand] } : {});
}

let taxiPanelT = 0;
function updateTaxi(dt) {
  // 도착: 착륙 후 감속하면 게이트까지 경로 설정
  if (taxiInPlanned && !arrivalTried && monitor.landing && ac.wow && ac.gs < 45 * KT && !taxi.active) {
    arrivalTried = true;
    const apObj = korea?.airports.find(a => a.icao === route.dest);
    const r = apObj?.geo.runways.find(x => x.le === route.destRwy || x.he === route.destRwy);
    let ok = false;
    if (apObj?.net && r && apObj.net.rwyNodes.get(r)) {
      const v = Math.abs((ac.pos.x - r.A.x) * -r.dir.z + (ac.pos.z - r.A.z) * r.dir.x);
      const u = (ac.pos.x - r.A.x) * r.dir.x + (ac.pos.z - r.A.z) * r.dir.z;
      if (v < r.W && u > -100 && u < r.L + 100) ok = taxi.setupArrival(apObj, r, ac.pos, r.le === route.destRwy ? 1 : -1, ac.gs);
    }
    if (ok) toast(`초록 안내선을 따라 ${taxi.routeText[0] ? taxi.routeText[0] + ' 유도로로 ' : ''}빠져나가 게이트 ${taxi.stand.name}로 가세요 (자동 활주: J)`, 6000);
    else taxiInPlanned = false;
  }
  if (taxi.active && taxi.mode === 'out' && !ac.wow) taxi.active = false;     // 안내 없이 이륙
  if (taxi.mode === 'out' && taxiOutStart === null && taxi.stage === 'push') taxiOutStart = ac.time;
  const r = taxi.update(dt, ac);
  if (r === 'departed') monitor.add('taxi', `출발 지상 활주 완료 (게이트 ${taxi.stand.name} → RWY ${route.depRwy}, 약 ${Math.max(1, Math.round((ac.time - (taxiOutStart ?? ac.time)) / 60))}분)`, 0);
  if (r === 'parked') { monitor.add('taxi', `게이트 ${taxi.stand.name} 주기 완료`, 0); monitor.t.stop = ac.time; toast(`게이트 ${taxi.stand.name} 도착 — 운항 종료`, 4000); }
  if (ac.wow && ac.gs > 0.2 && taxi.stage !== 'push' && korea && korea.touchingParked(ac.pos, ac.heading)) taxi.event('주기된 비행기와 접촉 — 안내선을 따라가세요', -20, 'parkedHit');
  while (taxi.events.length) {
    const e = taxi.events.shift();
    monitor.add('taxi', e.text, e.delta);
    if (e.delta < 0) toast('⚠ ' + e.text, 3500);
  }
  const now = performance.now();
  if (taxi.active && now - taxiPanelT > 180) {
    taxiPanelT = now;
    drawTaxiMap($('taxiMap'), taxi, ac);
    $('taxiInfo').innerHTML = taxi.status(ac);
    $('tpPush').hidden = !(taxi.mode === 'out' && taxi.stage === 'gate');
    $('tpAuto').hidden = ['gate', 'pushWait', 'push'].includes(taxi.stage);
    $('tpAuto').classList.toggle('lit', taxi.auto);
  }
}

/* ───────── 순항 자동 빨리 감기 ───────── */
function updateCruiseFf() {
  const max = +store.get('cruiseFf', 4);
  if (mode !== 'route' || autoFf.done || ac.wow || !ap.plan || !ap.lastGuide) { autoFf.tSec = 0; return; }
  const tSec = ap.plan.todDistance(ap.lastGuide.s) / Math.max(ac.gs, 60);
  autoFf.tSec = tSec;
  const lead = +store.get('todLead', 5) * 60;
  const cruiseFt = ap.plan.cruiseAlt / FT;
  if (tSec > lead + 30) autoFf.armed = true;
  // 강하 준비 알림 (빨리 감기를 켰든 안 켰든 한 번)
  if (autoFf.armed && tSec <= lead && ac.altFt > cruiseFt - 2000) {
    autoFf.done = true; autoFf.on = false;
    if (timeScale > 1) timeScale = 1;
    toast(`강하 준비 — T/D(강하 시작점)까지 약 ${Math.max(1, Math.round(tSec / 60))}분. 접근 브리핑 · 오토브레이크 · 체크리스트(C)를 준비하세요`, 8000);
    audio.beep(660, 0.25); setTimeout(() => audio.beep(880, 0.35), 320);
    return;
  }
  if (!max) return;
  const cruising = ap.ap && Math.abs(ac.altFt - cruiseFt) < 400 && Math.abs(ac.vs / FT * 60) < 600 &&
    !lastWarnings.some(w => w.level === 'red') && $('ecam').hidden;
  if (autoFf.on && !cruising) { autoFf.on = false; timeScale = 1; toast('순항 조건이 바뀌어 빨리 감기를 멈춥니다 (AP 해제 · 고도 변경 · 경고)', 4000); return; }
  if (autoFf.suppressed && !cruising) autoFf.suppressed = false;
  if (!autoFf.on && !autoFf.suppressed && cruising && tSec > lead + 30 && timeScale < max) {
    autoFf.on = true; timeScale = max;
    toast(`순항 고도 도달: 자동으로 ${max}배 빨리 감습니다. 강하 ${lead / 60}분 전에 정상 속도로 돌아옵니다 (화면 위 ⏩ 버튼으로 조절)`, 6000);
  }
}
