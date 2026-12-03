# OSM 원본 업로드 폴더

`tools/osm-export.html`(사이트: /korea-flight-sim/tools/osm-export.html)에서 받은
`osm-raw-RKSI.json`, `osm-raw-RKPK.json`, `osm-raw-RKPC.json`을 이 폴더에 올립니다.

변환: `python3 tools/build_osm.py --raw data/osm-raw` → `data/osm/<ICAO>.json`

데이터: © OpenStreetMap contributors (ODbL 1.0) — https://www.openstreetmap.org/copyright
