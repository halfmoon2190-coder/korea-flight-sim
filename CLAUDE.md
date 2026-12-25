# Korea Flight Sim — 작업 인수인계 (Claude용)

브라우저 기반 여객기 운항 시뮬레이터. 인천(RKSI)·김해(RKPK)·제주(RKPC) 노선, A320급 가상 기체 KF-320.
배포: GitHub Pages (`main` 브랜치 루트) → https://halfmoon2190-coder.github.io/korea-flight-sim/

## 사용자에 대해
- 한국어로 대화. 회계·재무 전문가이며 코딩은 잘 모름(바이브 코딩). 항공 운항 경험도 많지 않음.
- 선택지가 있으면 **대안을 표로 제시하고 추천안을 명확히** 말한 뒤, 승인받으면 진행하는 방식을 선호.
- 결과 보고는 쉬운 말로, 무엇을 확인했고 무엇을 확인하지 못했는지 정직하게.
- PC: Windows 11 노트북, i5-1335U, 16GB, Intel Iris Xe(내장), 화면 1536×864(배율 1.25), 60Hz, Chrome.
  - 2D 계기판 모드 60fps, 3D 조종석 모드 45fps 이상(2026-12 개편 후 사용자 확인, 이전 약 35) → **2D가 기본**, 3D 조종석은 선택(기본 끔).
  - OSM 실제 공항 배치 적용 후에도 2D 모드 60fps 유지 확인(2026-12, 사용자 PC).
- 조이스틱: 오락실형 **디지털 8방향** 스틱(DragonRise 0079:0006). 브라우저에 **장치 2개로 인식**되어 입력을 합산함.
  축 0/1 = 방향, 버튼 0~7 사용. 기본 배정: 0 추력+, 1 추력−, 2 플랩↑, 3 플랩↓, 4 기어, 5 브레이크, 6 스피드브레이크, 7 시점.
- 지금까지 피드백: 스틱 반응이 약간 느렸음(기본값 상향함), 3D 조종석 계기는 너무 작아 잘 안 씀, 조종석 아래 시야 → 계기판 크기 선택(Q 키)으로 해결. 전반적으로 만족.

## 구조
- `fly.html` + `js/main.js`: 비행 화면, 모든 모듈 연결과 메인 루프(물리 120Hz 고정 스텝, 시간 가속)
- `js/sim/`: `aircraft.js`(6자유도 물리·FBW 정상/지상/플레어 법칙·엔진 2개·기어·오토브레이크·FLEX·고장), `a320.js`(기체 데이터),
  `autopilot.js`(AP·A/THR·FD 모드, 복행, 자동착륙), `perf.js`(연료표·이륙 성능 시뮬·착륙거리), `weather.js`, `atmo.js`
- `js/nav/fms.js`: 경로(DEP→BASE→IAF→FAF→활주로), 수직 프로파일, T/D
- `js/world/`: `world.js`(환경·시간대·연습 월드), `korea.js`·`terrain.js`(지형 LOD 청크, 공항 평탄화, 도시), `runway.js`, `clouds.js`
- `js/geo/`: `proj.js`(LCC 투영, 자오선 수렴각, 자북 편차 8.5°W), `airports.js`(OurAirports 활주로 좌표 + 근사 터미널 배치)
- `js/ui/`: `instruments.js`(PFD·엔진/시스템), `nd.js`, `minimap.js`, `ops.js`(운항 준비·체크리스트창·평가서·기록부), `landing.js`
- `js/ops/`: `checklists.js`, `monitor.js`(단계 감시·안정접근·평가), `atc.js`(지상관제 `ground()` 포함), `failures.js`,
  `taxi.js`(지상 활주: 푸시백 운동학 · 경로 진행 · 정지선 허가 · 자동 지상 활주(pure pursuit) · 평가)
- `js/world/taxinet.js`: 공항 기하에서 유도로 그래프 자동 생성(평행 유도로 `twy.name`, 연결로 A1.., 평행 활주로 횡단로, 계류장 통로, 게이트 7개/터미널, 계류장 연결 P1..), Dijkstra
  - (OSM 자료가 없을 때만 쓰는 근사 배치) 연결로 위치는 활주로 길이 비율 [0.02…0.98], 가까운 평행 활주로끼리 위치를 맞춰 횡단로를 만듦
- `js/world/osmnet.js`: **OSM 공항 자료**(`data/osm/<ICAO>.json`)가 있으면 `attachOsm()`이 `ap.net`을 `OsmTaxiNet`(TaxiNet과 같은 API)으로 교체
  - 유도로/taxilane → 노드·간선(OSM 노드 공유), 활주로와 나란한 간선 제거, 끊긴 끝점 6m 내 연결, 중심선 교차점 = rwy 노드(12m 내 병합)
  - 정지선: rwy 노드에서 유도로를 따라 중심선 W/2+62m(OSM holding_position 우선), 교차점이 먼저 나오면 그 직전. hold→rwy는 직선 1개(taxi.js 조건)
  - 주기장: parking_position(way 방향=기수) 중 터미널 110m 이내 또는 탑승교 끝 45m 이내. 기준점은 터미널 벽에서 26m 이상(앞바퀴 정지선 보정)
  - 가장 큰 연결 부분만 사용. lineupNode는 활주로 끝 450m 이내 진입점만(아니면 게이트 출발 불가 → 활주로 시작)
  - 이름 없는 유도로는 이웃 이름 상속, 번호 없는 주기장은 순서 번호
- `js/world/osmfacilities.js`: 계류장(+주기장별 보완 포장), 건물 돌출(높이·층수, 기본값), 탑승교(OSM 또는 생성), 김해처럼 터미널 자료가 없으면 탑승교 뿌리 뒤 근사 블록
- 공항 그래픽 1차(2026-12, 이미지 파일 없이 코드로 생성 → 용량 증가 거의 없음):
  - `js/world/textures.js`: 콘크리트 · 아스팔트 · 타이어 자국 · 외벽(terminal/hangar/other, 밤 창문 emissive) · 탑승교 캔버스 질감. `pavementMaterial()`(얼룩 + 밤 투광등), `groundDetail()`(잔디결)
  - `js/world/airportdetail.js`: 표지판(글자판 atlas 1장: 활주로 진입 빨강, 갈림길 노랑/검정, 게이트 번호) · 건물 그림자(위에서 본 캔버스 1장, 해 방향이 바뀌면 다시 그림) · 투광등 기둥과 바닥 빛
  - 시간대 연동: `korea.setLight({level, sun, shadow})` → 각 그룹 `userData.setLight`. 밤 기체 밝기 `korea.floodAt()` → `model.setFlood()`. 착륙등은 게이트에서 끔, 지상 저속은 약하게
  - 비용 주의: 로그 깊이 버퍼는 early-z가 없어 겹친 바닥 층을 모두 계산함 → 지형 · 포장 셰이더의 texture 읽기를 늘리지 말 것(잔디 1회, 포장 얼룩 1회). 소프트웨어 렌더링 기준 이전 대비 1.2~1.45배
  - 유도로 포장은 활주로 안쪽에서 잘라냄(`outside`/`inRwy`), 꺾인 곳은 삼각형으로 메움. 갓길 y 0.07, 바닥 글자 0.235, 그림자 0.26
  - 1차 적용 후 사용자 PC에서 프레임 괜찮음 확인(2026-12)
- 공항 그래픽 2차(2026-12): 주기된 비행기 · 지상 차량 (비행 시작마다 새 배치, `store 'traffic'` off/normal/busy)
  - `js/ops/parking.js`(그래픽 없음, taxitest에서 검사): `planParking()` 도착 후보 게이트와 진입로 · 모든 유도로(날개폭+3m) · 건물 · 탑승교 · 투광등을 비우고 배치, 약 30%는 1.5배 큰 기체. `footprint()`/`hits()` 겹침 계산
  - `js/world/traffic.js`: `buildTraffic(ap)` InstancedMesh(기체 · 도색 · 창문 · 그림자 · 차량 8종), 터미널 앞 도로 왕복 차량, `PushTug`(토잉카). 대수 상한은 그래픽 품질별 `LIMIT`
  - `net.freeStands`가 있으면 `setupArrival`이 그중에서만 게이트 배정. 접촉 시 감점 `parkedHit`
  - `osmnet.js`: 날개가 탑승교와 겹치는 주기장은 정지 위치를 최대 24m 뒤로 (OSM 위치가 앞바퀴 기준인 경우)
  - 프레임 시간은 소프트웨어 렌더링 기준 1차 대비 약 4~8% 증가, 삼각형 최대 +20%. 사용자 PC에서 55fps 이상 확인(2026-12)
- 바닥에 닿은 느낌(2026-12, 사용자 지적: 활주로에서 떠 있는 느낌): `js/view/groundfeel.js`
  - 원인: 해 그림자 카메라 깊이 범위가 12km라 bias가 6m에 해당 → 낮은 물체 그림자가 모두 사라졌음. near/far 2500~3500으로 수정(범위를 넓히지 말 것)
  - 그림자는 기체를 합친 `casterGeo()` 한 덩어리가 만듦(색 안 그림, 조종석 시점에서도 유지). 모델 부품과 탑승교는 castShadow 끔. 바퀴 밑 접지 그늘은 텍스처 1장(그래픽 '낮음'에서도 보임)
  - `GroundShake`: 이동 거리 기준 요철 + 이음매 덜컹임(활주로 15m, 그 밖 7.5m, 앞바퀴→주바퀴) + 접지 충격. 조종석 시점 바깥 카메라에만 적용. 메뉴 `store 'shake'` off/normal/strong
  - 소리: 굴림 소리 260Hz 이상으로 올림(노트북 스피커), `audio.thump()` · `audio.touchdown()`
- 탑승교 · 벽 통과 수정(2026-12, 사용자 지적: 푸시백 때 조종석이 벽을 통과하는 느낌):
  - 원인: 고정된 탑승교가 기수 · 조종석을 가로질렀고(동체는 겹침 검사에서 빠져 있었음), 김해 근사 터미널이 게이트 자리를 침범
  - `js/world/gates.js`(그래픽 없음): `planGates(ap)` → `ap.bridges`, `stand.bridge`. 붙은 자세 `dock(k)`와 물러난 자세 `rest`, 드나드는 자리 `sweep()`, `missingTerminals()`(조종석 둘레 11m 비움), `wallSegs()`
  - `js/world/jetbridges.js`: InstancedMesh 1개. 내 게이트는 `korea.updateBridges()`가 푸시백 요청 때 6초간 물리고 주기 완료 때 붙임(`pushWait` 7초). 주기된 비행기는 `plane.dock`일 때만 붙음
  - 조종석 시점 near 0.3m. taxitest '게이트 여유' 항목이 모든 게이트 · 푸시백 양방향을 검사
- 3D 조종석 개편(2026-12): 이미지 파일 없이 코드로 생성, 처음 켤 때 `cockpit.build()` 한 번
  - `js/view/cockpit.js`(모양 · 화면 · 레버 · 조명), `cockpittex.js`(패널 그림 atlas 2048 + 밤 글자 발광 atlas, 단위 mm), `mesher.js`(색 합친 메시, traffic.js와 공용)
  - 별도 장면 `cockpit.scene`/`cockpit.cam`. main.js `renderView()`: 바깥 풍경은 `windowRect()`(창문 6장을 시야로 자른 범위)만 scissor로 그린 뒤 `clearDepth` 후 조종석. 2D 모드도 불투명 계기판 아래쪽은 그리지 않음
  - 창 모양(WIN)이나 벽을 바꾸면 틈으로 빈 화면이 보일 수 있음 → scissor 있음/없음 픽셀 비교로 확인할 것
  - 화면은 한 프레임에 하나만 갱신(PFD 20 · ND 8 · 엔진 7 · 보조 6 · SD 2Hz, FCU · MCDU는 내용이 바뀔 때만)
  - Q 키 시선 5개 `LOOKS`: 바깥 → 내 계기 확대 → 가운데 계기 → 레버 · 주기 브레이크 → 전체
  - 마우스 조작 `js/view/cockpitclick.js` `CockpitControls`: `cockpit.hot(id, 행렬, 폭, 높이)`(면) · `cockpit.grip(id, 그룹, 위치, 반지름)`(움직이는 손잡이)로 등록한 곳을 광선으로 찾음.
    왼쪽 클릭 = 누름, 오른쪽 = 당김, 휠 = 값, 추력 · 플랩 · 스피드브레이크는 끌기. 동작은 `handleAction`/`fcuAction`/`setFlap`을 그대로 호출. 새 버튼 = `hot()` + `run()` + `info()`(풍선 도움말)
    되는 것: FCU 4개 노브와 4개 버튼, FD, ND 범위, 오토브레이크, 기어(중력 내림은 두 번 클릭), 추력, 플랩, 스피드브레이크, 주기 브레이크, 사이드스틱(AP 해제). 오버헤드 · MCDU · 무전 등은 그림
    시험: `__kfs.cpCtl.screenOf(id)`로 화면 좌표를 얻어 실제 마우스 이벤트로 클릭
  - 소프트웨어 렌더링 프레임 시간(제주 이륙, 1536×730): 3D 바깥 248→189ms, 3D 계기 304→78ms, 2D 210→138ms. 사용자 PC 45fps 이상 확인
- 위성사진 지형(2026-12, 사용자 승인: 제주 시험 적용 → 괜찮으면 인천 · 김해 · 비행 구간으로 확대): `data/sat/<지역>_<i>_<j>.jpg` + `index.json`, 제주 15장 3.4MB
  - 1차 사용자 확인: 2D 60fps 가까이, 다만 "예전보다 나아졌는지 잘 모르겠다" → 대비 · 선명도 올림(`grade`/`sharpen`), 시작 전 미리 받기 26→48km(12NM 시작 때 발밑 사진이 늦게 뜨던 문제)
  - 조각 1장 = 지형 청크 1개(16km). 공항 9km 안은 1600px(10m), 나머지 800px(20m). 바다뿐인 조각은 없음 → 기존 바다색과 이어지게 구워 둠
  - 만들기: `pip install rasterio numpy pillow scipy` → `python3 tools/build_sat.py RKPC --cache <임시 폴더>` (클라우드에서 AWS sentinel-cogs 직접 받기 가능). 지역 추가 = `REGIONS`에 맑은 날 장면 · 범위 · UTM 구역 추가
  - 활주로 · 유도로 자리는 주변 풀색으로 메움(`pave_mask`). 바다색은 terrain.js `C` · `rawHeight`와 같은 식이므로 그쪽을 바꾸면 다시 만들 것. `MAP_MEAN` = terrain.js `SAT_MEAN`
  - terrain.js `satMaterial()`: 사진 + 무늬 2장 읽기(무늬로 읽는 위치를 흔들어 가까이서 덜 흐리게). 사진은 청크가 보일 때 받고 멀어지면 버림, 한 프레임에 1장씩 적용. 못 받으면 기존 색 그대로
  - 비용(소프트웨어 렌더링 960×540, 저고도): 사진 끔 322ms 대비 필터 8/4 553 · 4/4 492 · 4/1 362ms → `ANISO`를 품질별로 [사진, 무늬] 2/1 · 4/1 · 8/4로 둠
  - 메뉴 `store 'sat'`(기본 켬, 바로 적용). 출처 표기 필수: "Contains modified Copernicus Sentinel data 2022, 2024, 2026"
- 입체 나무 · 집(2026-12, 사용자 승인: 제주 시험 → 괜찮으면 인천 · 김해로): `data/scenery/<지역>_<i>_<j>.bin`(건물 9바이트씩) · `.png`(숲 1비트, 10m) + `index.json`, 제주 8.6만 채 1.6MB
  - 건물 = Overture Maps(OSM + 동아시아 건물 자료) 실제 위치 · 크기 · 방향, 높이와 지붕색은 대부분 추정. 숲 = ESA WorldCover 2021. 출처 표기 필수(fly.html · index.html · README). 배포판(release) 이름은 두어 달마다 지워지므로 `REL`을 최신으로 바꿀 것
  - 만들기: `python3 tools/build_scenery.py RKPC --cache <임시 폴더>` (pyarrow shapely requests 추가 필요, S3에서 직접 받기 가능 · 1분 이내). 지역 = build_sat.py `REGIONS`
  - 공항 경계 · 활주로 · 유도로 · 진입등 자리는 굽는 단계에서 비움, 공항 주변 높이는 제한. taxitest '나무 · 집'이 침범 여부를 검사
  - `js/world/scenery.js` `Scenery`: 건물 2km · 나무 1km 칸별 InstancedMesh. 보이는 거리 = K × 크기(큰 순서로 정렬 → `trim()`이 count만 조절), 셰이더가 거리 끝에서 높이를 줄여 서서히 나타남. 900m 밖 나무는 `treeFar`
  - 자료가 있는 도시는 기존 임의 상자 건물(`old`)을 숨김. 충돌 판정은 없음. 메뉴 `store 'scenery'` auto(기본)/off/normal/busy(바로 적용)
  - 비용(소프트웨어 렌더링 960×540, 없음→보통): 5NM 외부 351→437ms, 2,500m 앞 조종석 225→310ms. **사용자 PC에서 첫 버전(보통 고정)은 60→약 35fps로 떨어짐**
- 풍경 경량화(2026-12, 위 35fps 때문): 사용자 PC에서 약 50fps(풍경이 하한 30%까지 줄어든 상태) → 나무 · 집보다 나머지가 무거움 → 아래 2차
  - `Scenery.govern(fps, lo, hi)`: 메뉴 '자동'일 때 main.js가 1초마다 fps를 넘기면 `LEVELS`(보이는 거리 배율, 화면 해상도 배율) 단계를 옮김. 55 미만 2번이면 내리고 58.5 이상 8번이면 올림(3D 조종석은 40/50), 올렸다가 느려지면 3분간 그 단계 유지. `store 'gfxLevel'`에 기억, 처음 3단계. fps 아래에 '풍경 N% 선명 N%'
  - 2차(사용자 PC 제주 착륙 55fps 이상 유지 확인): 2.5km 밖 땅은 `markFar()`가 정점 깊이 재질(`depth.js` `farVersion`)로 바꿈, 잔디 무늬는 textureLod(textureGrad는 내장 그래픽에서 느림), 해상도 배율은 `renderView()`에서 적용(계기 · 글씨는 별도라 그대로, 3D 조종석 제외)
  - 계기판 캔버스는 계기판 크기만(`inst.layout()`), 창틀은 `#hudFrame`에 한 번만 그림. PFD 초당 30번, ND · 엔진은 번갈아 15번
  - 메뉴 '⏱ 그래픽 측정'(`js/ui/gfxtest.js`): 부분별로 꺼 보며 한 장 그리는 시간을 잼 → **사용자 PC에서 무엇이 무거운지 알려면 이 결과를 받을 것**
  - 소프트웨어 렌더링 2.5km 앞 2D 조종석: 풍경 30% 209 → 132ms(선명 82% 포함), 보통 238 → 201ms
  - terrain.js: 가까운 청크를 블록(4×4 · 2×2)으로 나눠 화면 밖 블록 제외 → `chunk.parts`(메시 여러 개, 정점 공유). 먼 땅은 잔디 무늬를 읽지 않음, 가장 촘촘한 격자는 5km 안만
  - 집 · 나무 재질은 `vertexDepth()`로 gl_FragDepth를 쓰지 않음(그래픽 칩이 가려진 화소를 미리 거르게). 착륙등은 낮에 `visible=false`. 2D 계기판은 초당 30번만 그림
  - 소프트웨어 렌더링 3km 앞 외부 시점: 삼각형 868k → 보통 553k · 60% 472k · 40% 430k, 풍경이 더하는 시간 63 → 60% 25 · 40% 15ms
- 인천 · 김해로 확대(2026-12, 제주 2차 경량화 후 사용자 PC 착륙 55fps 이상 유지 확인 → 확대): 사진 인천 24장 4.3MB · 김해 16장 4.7MB, 건물 각 약 12만 채, 숲
  - `build_sat.py` `region(k)` · `tile_list(reg)`: 섬이 아닌 지역은 bbox(core)에 가운데가 드는 조각만 만들고 원본은 둘레까지 받음. `patch` = 구름 자리를 다른 날 사진으로, `bridges` = 바다 위 다리를 지우지 않을 자리(인천대교)
  - 장면: 인천 · 제주 2024-05-16, 김해 2022-05-24, 인천 구름 자리만 2026-05-31 → 출처 연도 2022, 2024, 2026
  - 사진 끝이 육지인 지역은 `index.json` regions의 `island:false`, `sea`(바다뿐인 조각). terrain.js `edgeOf()`가 모서리 비율을 구해 기존 땅색과 서서히 섞음
  - `build_scenery.py`: 공항에서 9km 밖은 멀수록 작은 건물을 뺌(자료 크기), 판상형 아파트 높이 추정, 숲 자료 여러 장(3°) 이어 붙임
  - 자료가 있는 조각 안의 상자 건물만 `old`로 숨김(`scn.has(x, z)`) → 도시가 경계에 걸쳐도 겹치지 않음
  - `scenery.js` `load()`: 조각을 하나씩, 가까운 것부터, 7ms마다 쉬며 풂. 땅 높이 격자 `T.gnd`는 조각마다 1개를 칸이 같이 씀(불러올 때 멈칫함 방지)
  - 비용(소프트웨어 렌더링, 2.5km 앞 2D 조종석 '보통'): 인천 118 → 163ms, 김해 98 → 165ms, 제주 159 → 166ms. 인천 · 김해도 사용자 PC 55fps 이상 확인(2026-12)
- OSM 자료 갱신: 사용자 PC에서 `tools/osm-export.html`(사이트) → 원본 3개를 GitHub `data/osm-raw/`에 업로드 → `python3 tools/build_osm.py --raw data/osm-raw`
  (클라우드 환경에서는 overpass-api.de · download.geofabrik.de 연결이 끊겨 직접 받을 수 없었음)
- 포장 높이(로그 깊이 버퍼라 polygonOffset 무효 → y 띄움): 계류장 0.10, 유도로 0.14, 원판 0.135, 노란 선 0.22, 활주로 0.12/0.22
  - 지형 평탄화: `taxiPads(net)` → `ap.geo.extraPads` (korea.js에서 Terrain 생성 전에 설정)
- `js/view/taxiguide.js`: 3D 초록 안내선 · 활성 정지선 등 · 지상 지도(기수 위)
- `js/view/`: `model.js`(외부 기체), `cockpit.js`(3D 조종석), `camera.js`, `routeguide.js`(3D 링)
- `data/terrain/`: 높이맵 PNG(값 = (고도+500)×4, R상위·G하위 바이트). `node tools/build-terrain.mjs`로 재생성(AWS Terrain Tiles)
- `vendor/three.module.min.js`: three.js r170 (빌드 도구 없음, ES 모듈 직접 로드)

- 초보자 안내(2026-12, 사용자 요청): `store 'coach'` full(단계 안내+계기 설명, 기본)/tips(설명만)/off. O 키 · 화면 위 '안내' 버튼 · 메뉴로 전환
  - `js/ops/coach.js` `Coach.update(dt, x)` → `{step, fly}`(그래픽 없음). 푸시백 ~ 게이트 주기까지 지금 할 일 하나, 직접 조종 때 방향키 힌트(예측값 기준, 톡톡 누르기), 플레어 · 복행 권고
  - `js/ui/coachui.js`: 안내 창(#coach) · 가운데 큰 신호(#coachCue) · 방향 힌트(#coachFly) · 계기 강조 테두리 · 설명 풍선(#exTip). Enter = [대신 하기]
  - 방향 힌트 #coachFly는 계기판 오른쪽 빈 곳(자리가 없거나 3D 조종석이면 안내 창 위), 잘하고 있다는 표시도 그쪽. 가운데 #coachCue는 now/warn만 (2026-12, 사용자 지적: 시야를 가림)
  - 점검표 완료 알림은 `checklists.js`의 `done` 문구 사용 ("착륙 (LANDING) 완료"가 착륙했다는 뜻으로 읽혔음)
  - `js/ui/explain.js`: 계기 구역 표(한 변 비율)와 한글 설명 · FMA 약어 풀이 · FCU 버튼 설명. **instruments.js · nd.js 배치를 바꾸면 `REGIONS`도 맞출 것**
  - 3D 조종석은 `cockpit.hot('scr:pfd'…)` 화면 구역으로 같은 설명을 `#cpTip`에 표시(클릭 대상 아님)
  - `tools/coachtest.js`: 안내에 나온 키만 누르는 가상의 초보자가 이륙 · 자동/직접 착륙 · 복행을 끝내는지 검사(-v 로 과정 출력). 안내 문구나 조건을 바꾸면 반드시 실행
- 새 경로 만들기(2026-12, 사용자 승인 A안): 직접 조종으로 경로를 벗어나도 감점 없음. Y 키 · 안내 창 · 화면 위 `#rrBtn`(필요할 때만 보임)으로 지금 위치에서 다시 만듦
  - `js/nav/reroute.js`(그래픽 없음): `makeReroute()` 짧은 후보부터 `tryPlan()`으로 간단히 날려 봄(선회 반경 · 강하 거리 · 산 1,000ft · 지도 범위) → 첫 통과안. 너무 높거나 지나쳤으면 TURN 지점으로 돌아 나감
  - `applyReroute()`는 AP · FCU 고도까지 맞춤. `routeStatus()` = off(5NM, NAV 중 20NM) · high · past · blocked. 새 경로 직후 4분은 off를 알리지 않음
  - `glideBlocked()`: 김해 18L/18R은 3° 접근로가 산에 막혀 자동착륙하면 추락(기존 문제) → 40NM 전에 알리고 새 경로는 반대쪽 36으로 바꿈
  - main.js `reroute()`가 관제(`atc.reroute`) · 감시 · 순항 빨리 감기 · `route.destRwy`까지 갱신. navBox는 경로 위에서는 경로 거리 기준
  - 순항 고도는 남은 거리에서 올라갔다 내려올 수 있는 가장 높은 고도(1,000ft 단위). 그 길이 없을 때만 지금 고도로 낮게
- 목적지 변경(2026-12, 사용자 요청): Shift+Y · 화면 위 `#destBtn` · 안내 창의 '다른 공항으로' · 비행 중 메뉴에서 도착지를 바꾸고 '계속 비행'
  - `js/nav/divert.js`(그래픽 없음): `runwayOptions()` · `pickRunway()`(앞산 · 2,200m 미만 제외, 맞바람 쪽에서 가장 가까운 경로) · `estimate()`(거리 · 시간 · 연료). 창은 `js/ui/destpanel.js`
  - main.js `changeDest()` → 공중은 `reroute(target)`, 이륙 전은 계획만 다시 만듦. 뒤처리는 `afterPlan()` 한 곳(관제 · 평가 연료 · 빨리 감기 · `route.dest`)
  - `route`는 지금 비행의 노선이자 메뉴 선택값: 비행 중 메뉴는 `menuLive`에 보관했다가 `settleMenu()`로 되돌리거나 목적지 변경으로 처리. `planned` = 원래 도착지(다시 시작할 때 복구)
- 항공사 임무 · 손익(2026-12, 사용자 승인): 메뉴 세 번째 갈래(`menuTab` 'airline', `store 'tab'`). **비행은 그대로 `mode==='route'`**
  - `js/ops/airline.js`(그래픽 없음): `RATES`(가상 단가) · `TEMPLATES`(임무 15종, lv 0~3) · `offers(st)`(같은 seq · 위치 · 등급이면 같은 목록) · `budget()` 계획 · `result()` 실적 · `settle()` 계정별 금액 · `commit()` 회사 상태 반영 · `plRows()` 엑셀 표
  - 계정 구분 rev/var/ext/fix → 매출 − 변동비 − 특별비용 = 공헌이익, − 고정비 = 영업이익. 새 계정은 `ACCOUNTS`에만 넣으면 표 · CSV에 나옴
  - 시계는 `monitor.t.off`(PREFLIGHT가 끝난 때)부터 주기까지 게임 속 시간. 중간부터 시작하면 건너뛴 구간은 계획대로 운항한 것으로 계산, 경력 점수만 줄임
  - `js/ui/airline.js` `AirlineDesk`: `prepare()`가 노선 · 탑재 · 날씨를 임무 값으로 바꾸고 원래 설정은 `stash`에 보관(저장소에는 쓰지 않음) → `idle()`/`drop()`에서 되돌림. 비행 시작 버튼은 `launch()`(임무 여부 결정), 다시 시작은 `startFlight()`
  - 정산은 `finishFlight()`에서 한 번만. 공중에서 끝내기 · 다시 시작은 반영 안 함, 사고 뒤 '평가서 보기'는 사고 정산, 다른 공항 착륙은 회항
  - 실제 비행의 시간 · 연료는 계획의 99~100%(안내대로 비행한 3개 노선 측정) → 연료 목표 105%, 정시 15분
  - `store 'airline'` = 현금(자본금 1억) · xp · 평판 · 위치 · 누적 · 기록 200건 · 바꾼 단가
- 속도계(2026-12, 사용자 요청): 고도처럼 현재 속도 상자(1 kt 단위, 0부터). 땅에서는 아래에 `GS`(지상 속도)도 표시. 알파벳 키는 모두 사용 중
- 빨리 감기 버튼 `#ffBtn`(2→4→8배→정상). `=`/`-` 키 · 순항 자동 빨리 감기와 같은 `timeScale` 사용. 할 일이 생기면 정상 속도로 돌아옴
- 화면 위 알림은 `#topStack`에 쌓임(경고 → 큰 신호 → 방향 힌트 → toast). 지형 경고는 이륙 후 6초간, 상승 중 저고도에서는 여유를 줄여 오경보 방지

## 좌표 · 단위 규칙
- 월드: x=동, y=위, z=남(북=−z), m. 기체 로컬: x=오른쪽, y=위, z=꼬리(기수=−z). 각속도 로컬 w=(q, −r, −p).
- `ac.heading`은 **지도 격자 기준**, 화면 표시는 `ac.dispHeading`(= 격자 + 수렴각 + 자북편차). FCU HDG는 자북 기준.
- 바람은 `ac.wind`(월드 벡터, 공기 이동 방향)로 매 스텝 주입. IAS/TAS는 공기 상대속도.
- 평지(연습) 월드의 지면 층은 depthTest 없이 renderOrder로 그림. 한반도 월드는 로그 깊이 버퍼 + 높이 오프셋.

## 검증 (변경 후 반드시 실행)
```
npm install            # pngjs (지형 빌드 · 노선 테스트용)
node tools/simtest.js  # 비행 물리 18항목
node tools/aptest.js --route   # 자동비행·날씨·고장·관제·인천→김해 실제 지형 자동비행 (약 28항목, 수 초)
node tools/taxitest.js         # 유도로 네트워크·푸시백·자동 지상 활주·게이트 주기 (세 공항, OSM 자료 사용)
node tools/taxitest.js --approx  # 같은 검사를 근사 배치로
for i in 1 2 3 4; do node tools/diverttest.js --part $i/4 & done; wait    # 목적지 변경 후 착륙 · 활주로 추천 · 시간/연료 예상
node tools/airlinetest.js      # 임무 목록 · 손익 계산 · 회사 상태
node tools/coachtest.js        # 초보자 안내대로 비행하면 착륙까지 되는지
for i in 1 2 3 4; do node tools/reroutetest.js --part $i/4 & done; wait   # 무작위 위치에서 새 경로로 착륙 · 정상 비행에서 잘못 권하지 않는지
```
브라우저 확인은 로컬 서버(`python -m http.server`)를 띄운 뒤 Playwright로 `window.__kfs` 디버그 API를 사용
(`setRoute`, `setScenario`, `setEnv`, `startFlight`, `ff(초)` 빨리 감기, `rig.set(view)`, `taxi`, `autoFf` 등).
`ff()`는 물리·AP·지상 활주만 진행하고 ATC·감시(monitor)·순항 자동 빨리 감기는 실제 프레임에서만 갱신됨에 유의.
헤드리스 SwiftShader는 약 10fps이므로 시간 의존 테스트는 `ff()`를 쓸 것.

## 작업 방식
- 커밋 메시지는 한국어 요약 + 항목. `main`에 직접 커밋·푸시(Pages 자동 배포).
- 개인정보(이메일 등)는 저장소에 넣지 않음. 관제 주파수·터미널 배치는 가상/근사임을 유지.
- 실제 항공사·제조사 로고와 상표는 쓰지 않음(기체명 KF-320, 가상 도색).

## 지상 활주 · 순항 빨리 감기 (2026-12 추가)
- 시작 방식 `gate`: `setupGate()`가 출발 활주로까지 경로가 있는 게이트를 무작위 선택. 키 E 푸시백, J 자동 지상 활주.
- 착륙 후 게이트까지(`store 'taxiIn'`, 기본 켬): 착륙 평가 후 45kt 이하에서 `taxi.setupArrival()`. 게이트에서 정지+주기 브레이크 → `monitor.t.stop` → 평가서.
- 착륙 활주 조향: 45kt 이상에서는 틸러가 없어 방향키가 듣지 않던 문제 수정 → `ctl.gndSteer`(조종사 입력만, AP 명령 제외) × `rolloutSteerMax`(속도 제곱에 반비례). 추력이 CL 미만일 때만 적용(이륙 영향 없음).
  멈춘 채 좌우 키를 누르면 `steerHint()`(main.js)가 움직이는 방법을 안내.
- 지상 시간 가속: 자동 지상 활주 · 푸시백 중 ×4까지. 틸러 조향각은 속도에 따라 감소(`tillerMax`, aircraft.js).
- 순항 자동 빨리 감기(`store 'cruiseFf'` 0/2/4, 기본 4; `'todLead'` 3/5/8분): AP + 순항고도 ±400ft에서 켜지고, T/D까지 남은 시간 ≤ lead면 ×1 + 강하 준비 알림.
- 체크리스트 `before_start`(게이트 출발 전용), `clState.allowed`로 시작 방식별 체크리스트만 따라감. 평가서에 '지상 활주' 항목.

## 남은 아이디어 (사용자에게 제안한 것)
착륙 다시 보기, 저장 · 이어하기, 기내 안내방송 · 좌석벨트, 하늘의 다른 비행기, 비행 구간 위성사진, 핸드폰 조종(사용자가 필요할 때 상의), 임무 기간별(월) 손익 추이, 김해 선회접근(Circling), 경유지 편집, 오버헤드 패널 조작(외부 조명 · 좌석벨트 등), 공항 추가(김포·청주 등), 실시간 날씨 연동.
측풍 자동착륙은 중심선에서 최대 약 11m 벗어날 수 있음(개선 여지). 착륙거리는 공식 기반(이륙거리만 물리 시뮬).
