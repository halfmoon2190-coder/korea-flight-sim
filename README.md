# Korea Flight Sim

인천(RKSI) · 김해(RKPK) · 제주(RKPC) 세 공항을 오가는 브라우저 기반 여객기 운항 시뮬레이터입니다.

## 실행

- 온라인: GitHub Pages 주소 (`https://halfmoon2190-coder.github.io/korea-flight-sim/`)
- 로컬: 저장소 폴더에서 간단한 웹 서버를 띄운 뒤 브라우저로 접속합니다.
  (`python -m http.server 8000` → `http://localhost:8000`)
  ※ `index.html`을 더블클릭해 `file://`로 열면 모듈 로딩이 막혀 동작하지 않습니다.

## 진행 상황

| 단계 | 내용 | 상태 |
|---|---|---|
| 0 | 환경 점검 (PC 성능 · 조이스틱 인식) | ✅ |
| 1 | 기본 비행 (비행 물리 · 이착륙 · 조이스틱) | ✅ |
| 2 | 한반도 지형 + 3개 공항 (노선 비행, 지도, 시간 가속) | ✅ |
| 3 | 오토파일럿 · 오토스로틀 · FD · ND · 간이 FMS · ILS 자동착륙 · 3D 경로 링 | ✅ |
| 4 | 운항 준비(탑재·연료·이착륙 성능·FLEX), 오토브레이크, 복행, 체크리스트, 운항 평가서, 비행 기록부(CSV) | ✅ |
| 5 | 날씨(바람·돌풍·난기류·시정·구름), 시간대(야간), 관제(ATC) 무전, 고장 훈련(엔진·기어·플랩·자동비행) | ✅ |
| + | 3D 조종석, 계기판 크기 선택 | ✅ |
| + | 게이트 푸시백 · 유도로 지상 활주(안내선 · 정지선 · 자동 지상 활주 · 지상관제) · 착륙 후 게이트 주기 · 순항 자동 빨리 감기 | ✅ |
| + | 실제 공항 배치(OpenStreetMap): 유도로 이름 · 계류장 · 터미널 건물 · 탑승교 · 주기장 번호, 지상 활주도 실제 유도로를 따라감 | ✅ |
| 추가 | 항공사 임무(등급별 임무 15종) · 비행별 손익계산서(계획 대비 실적) · 단가 설정 · 엑셀용 저장 | ✅ |
| + | 공항 그래픽: 표면 질감 · 타이어 자국 · 유리 외벽 · 유도로 표지판 · 건물 그림자 · 밤 투광등 · 주기된 비행기와 지상 차량 | 🧪 시험 중 |

## 구성

- `index.html` — 시작 화면
- `fly.html` — 비행 화면 (1단계 연습 비행)
- `check.html` — 0단계 환경 점검 도구
- `js/sim/` — 비행 물리(6자유도), A320급 데이터, 전자식 조종(FBW) 법칙, 대기 모델, 자동비행(AP · A/THR · FD)
- `js/nav/` — 간이 FMS (경유지 · 수직 프로파일 · 강하 시작점)
- `js/sim/perf.js` — 운항 연료(비행 물리로 보정), 이륙 거리(물리 시뮬레이션), FLEX, 착륙 거리
- `js/ops/` — 체크리스트, 비행 단계 감시 · 안정 접근 판정 · 운항 평가, 관제(ATC), 고장 훈련, 지상 활주(`taxi.js`)
- `js/world/taxinet.js` — 유도로 네트워크 자동 생성(평행 유도로 · 연결로 · 활주로 횡단로 · 계류장 · 게이트)과 경로 탐색
- `js/sim/weather.js` · `js/world/clouds.js` — 바람 · 난기류 · 시정 · 구름층
- `js/world/` — 연습 월드, 한반도 지형(LOD 청크 · 공항 평탄화 · 도시), 활주로(표지 · 등화 · PAPI)
- `js/geo/` — 람베르트 정각원추 투영, 자북 편차, 공항 데이터
- `data/terrain/` — 높이맵 (`node tools/build-terrain.mjs`로 재생성)
- `js/view/` — 기체 모델 · 3D 조종석(패널 · 오버헤드 · 페데스탈 · 계기 화면 · 움직이는 레버/사이드스틱 · 마우스 클릭 조작) · 카메라 · 3D 경로 링
- `js/ui/` — 계기(PFD · 엔진/시스템), 착륙 평가
- `js/input.js` — 키보드 · 조이스틱(디지털 램프 보정, 버튼 배정)
- `js/audio.js` — 엔진음 · 콜아웃
- `tools/simtest.js` — 비행 물리 자동 검증 (`node tools/simtest.js`)
- `tools/aptest.js` — 자동비행 검증 (`node tools/aptest.js --route`: 인천→김해 실제 지형 자동비행 · 자동착륙)
- `js/ops/airline.js` · `js/ui/airline.js` — 항공사 임무 · 손익계산(가상 단가) · 경영 실적 · CSV
- `tools/airlinetest.js` — 임무 · 손익 검증 (`node tools/airlinetest.js`)
- `tools/taxitest.js` — 지상 활주 검증 (`node tools/taxitest.js`: 세 공항 게이트↔활주로 경로 · 푸시백 · 자동 지상 활주 · 게이트 주기)
- `css/` — 스타일
- `vendor/` — 외부 라이브러리 (three.js r170, MIT 라이선스)

## KF-320 (가상 기체)

A320급 협동체 쌍발기의 공개 성능 수준을 참고한 가상 기체입니다.
날개면적 122.6m², 최대이륙중량 78t, 엔진 2 × 120kN, 전자식 조종(정상 · 지상 · 플레어 법칙, 받음각 · 자세 · 과속 보호).

## 사용한 오픈소스 · 데이터 (출처)

- [three.js](https://threejs.org/) — MIT License (`vendor/LICENSE-three.txt`)
- 지형 고도: [AWS Open Data Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen/Tilezen Terrarium).
  포함 자료: SRTM (NASA), GMTED2010 (USGS), ETOPO1 (NOAA) 등 — 각 자료의 출처 표기 조건에 따름
- 공항 · 활주로 좌표: [OurAirports](https://ourairports.com/data/) — 퍼블릭 도메인
- 위성사진(인천 · 김해 · 제주 주변): Contains modified Copernicus Sentinel data 2022, 2024, 2026 (Sentinel-2 L2A, AWS 공개 자료) — `tools/build_sat.py`로 보정 · 분할
- 입체 건물(인천 · 김해 · 제주 주변): [Overture Maps](https://overturemaps.org) buildings 2026-12 (© OpenStreetMap contributors, ODbL · Shi et al. 2023 동아시아 건물 자료 doi:10.5281/zenodo.8174931, CC BY 4.0) · 숲: © ESA WorldCover project 2021, Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (CC BY 4.0) — `tools/build_scenery.py`로 가공 (`data/scenery`는 ODbL)
- 공항 유도로 · 계류장 · 건물 · 탑승교 · 주기장: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) — [ODbL 1.0](https://opendatacommons.org/licenses/odbl/).
  `data/osm-raw/`(Overpass 원본) → `python3 tools/build_osm.py --raw data/osm-raw` → `data/osm/<ICAO>.json`. 원본은 `tools/osm-export.html`에서 받습니다.
- OSM 자료가 없는 부분(김해 터미널 건물, 제주 주기장 번호)과 도시 위치는 근사값이며, OSM 자료가 없으면 공항 배치 전체를 근사 배치로 대체합니다. 관제 주파수 · 교신 내용은 가상입니다. 항공 운항에 사용할 수 없습니다.
