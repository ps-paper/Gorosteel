# Gorosteel

**유압 시스템 4대 핵심 부품 통합 이상진단 및 정비 의사결정 시스템**

압력·유량·온도·진동 신호로 유압 시스템의 냉각기, 밸브, 펌프, 축압기 상태를 각각 분류하고, 대시보드에서 설비별 점검 우선순위를 보여 줍니다. 여기에 잔여 수명(P-F 곡선), 2주 정기점검 전 메일 리포트, 예비품 재고·발주 판단을 더했습니다.

- 핵심 기술: 상태 분류 LDA(4개 부품), 건강 지수 회귀 RandomForest(밸브·펌프)·Ridge(냉각기·축압기) (결정 D7), 시간 블록 5-fold 평가(D3), FastAPI + React(TypeScript, Vite, 3D) 대시보드, Docker·Render 배포, Airflow 재학습 게이트(D9)
- 제철소 맥락: 포스코 광양 3연주 유압설비 이상감지 사례. 연주 세그먼트, 압연 AGC 실린더
- 분석 기준: [docs/G-1.md](docs/G-1.md) (강의 지식 베이스). 분석 도구와 판단 원칙은 G-1을 따릅니다.

---

## 프로젝트 진행 과정

5명이 11/25부터 12/15까지 3주 동안 진행했습니다. 산출물 전체 목록과 읽는 순서는 [문서/README.md](문서/README.md)에 있습니다.

| 날짜 | 단계 | 한 일 | 근거 문서 |
| --- | --- | --- | --- |
| 11/25~11/28 | 기획 | 주제 선정, UCI 데이터 전처리, 현업 인터뷰(11/27, 2주 예방정비·PIMS 확인) | 기획안, 현업 인터뷰 보고서 |
| 11/29~12/3 | 분석 | 원본 품질 진단(PS4 누수 제외 D1), 가설검정 15개, 시간 블록 평가 결정(D3), 모델 비교 후 LDA 채택(D7) | 데이터 분석 보고서, 가설검정 결과 |
| 12/4 | 중간 발표 | 87/100. 개선 제안 6개(시계열 분해, 오경보, 재현성 등)를 WBS에 넣어 모두 처리 | 중간 발표 종합 평가 |
| 12/4~12/9 | 모델·설계·개발 | 특징 415개로 통일(D8), Airflow 재학습 게이트(D9), 예비품 준비(D10), 축압기 보류 규칙(D12), 남은 수명·점검 순위(D14), Docker·Render 배포, CI | SOA v1.1, 아키텍처 정의서, 의사결정 기록 |
| 12/9~12/12 | 시험·안정화 | 통합·시스템 시험, 결함 26건 수정, 안정화 버전 v1.0.0-rc.1, 2주 리포트 메일·부품 상세 화면 | 테스트 결과서, 버그 리스트, 릴리스 노트 |
| 12/13~12/15 | 운영·마무리 | Prometheus·Grafana 모니터링(D18), 사용자 테스트(UAT), 종료 보고서, 최종 발표 | 시스템 운영 가이드, 종료 보고서 |

일하는 방식

- **범위·일정**: WBS(Google Sheets)로 작업을 나누고 1~3일마다 작업 분배 회의로 조정했습니다. 회의 기록은 `문서/05_회의`에 있습니다.
- **결정 기록**: 중요한 선택은 D1~D18 번호로 남기고 근거·대안·영향을 적었습니다([의사결정 기록 v0.6](문서/01_기획/고로쇠_의사결정기록_v0.6.pdf)).
- **코드 반영**: 모든 변경은 `develop`으로 보내는 PR(#1~#109)로 합쳤고, PR마다 리뷰어를 지정했습니다. 규칙이 숫자로 정해진 기능은 테스트를 먼저 썼습니다(TDD).
- **자동 시험**: PR마다 GitHub Actions가 Python 3.10에서 자동 시험 186개(백엔드 66, 게이트 7, 프론트 113), 타입 검사, 빌드를 돌립니다([ci.yml](.github/workflows/ci.yml)).
- **재현성**: 라이브러리 버전과 난수 시드를 고정하고, 모델 파일은 해시로 검증합니다(아래 "재현 절차").

## 1. 폴더 구성

```
Gorosteel/
├─ frontend/            React 대시보드 (Vite)
│  ├─ src/              App.tsx(화면 경로), DashboardOverview·InspectionReportPage 등 화면, *-api.ts 백엔드 호출
│  └─ scripts/          node --test 시험 (*.test.mjs)
├─ backend/             FastAPI 서버
│  └─ app/
│     ├─ main.py        서버 진입점
│     ├─ config.py      경로·설정
│     ├─ routers/       API 엔드포인트
│     ├─ schemas/       요청·응답 형식
│     └─ services/      모델 결과 파일 읽기(model_feed), 리포트·메일(report) 등
│  └─ tests/            unittest
├─ ml/                  데이터 분석·모델 학습
│  ├─ notebooks/        전처리·EDA·학습 노트북
│  │  └─ 01_preprocessing.ipynb   원본 → 분석용 CSV (정제 초안)
│  ├─ pipeline/         재학습·블록 평가·게이트·배포 (Airflow DAG가 호출)
│  └─ models/           인계 모델 8개(handoff/)와 화면 결과 파일(uci-lda-health.json)
├─ data/
│  ├─ raw/              UCI 원본 (git 제외, 약 600MB)
│  └─ processed/        분석용 CSV
├─ deploy/              Render 배포용 Dockerfile (화면 + API 한 컨테이너)
├─ docs/                G-1, 진행 요약
└─ 문서/                산출물 PDF (기획·분석·모델·설계·회의·발표), 목록은 문서/README.md
```

| 경로 | 내용 | git |
| --- | --- | --- |
| `data/raw/` | **원본 데이터** (정제 전). 센서별 txt 17개, 라벨 `profile.txt`, 설명서 2개 | 제외 (각자 다운로드, 3절) |
| `data/processed/hyd_cycles.csv` | **메인 분석 데이터.** 1행 = 1사이클 (2,205행 × 74열) | 포함 |
| `data/processed/hyd_sensors.csv` | 센서 사전과 품질 메모 | 포함 |
| `data/processed/hyd_1hz.csv` | 1초 단위 시계열 (132,300행). 파형을 볼 때만 사용 | 제외 (스크립트로 생성) |
| `ml/notebooks/01_preprocessing.ipynb` | 원본 → 분석용 CSV 전처리 노트북 (정제 방식은 초안) | 포함 |
| `docs/G-1.md` | 강의 지식 베이스 (분석 원칙의 기준 문서) | 포함 |
| `docs/프로젝트_진행요약.md` | 주제 선정 경위와 진행 기록 | 포함 |

## 역할 분담

| 영역 | 폴더 | 할 일 안내 |
| --- | --- | --- |
| 데이터 분석·모델 | `ml/`, `data/` | 이 README의 4~6절 |
| 백엔드 | `backend/` | [backend/README.md](backend/README.md) |
| 프론트엔드 | `frontend/` | [frontend/README.md](frontend/README.md) |

세 영역은 두 가지 약속으로 이어집니다. 담당자끼리 먼저 맞춰 주세요.

- **ML → 백엔드** (12/8 확정, 배치 예측 구조): 모델 8개(분류 4 + 건강 지수 회귀 4)와 manifest는 `ml/models/handoff/`에 있습니다. 파이프라인(`ml/pipeline`)이 이 모델로 예측해 결과 파일 `ml/models/uci-lda-health.json`을 만들고, 백엔드는 그 결과 파일만 읽습니다(파일이 바뀌면 자동으로 다시 읽음). 입력 열은 D8 특징 415개이며 순서는 manifest의 `inputColumns`입니다.
- **백엔드 → 프론트엔드**: API 경로와 응답 형식입니다. 초안은 [backend/README.md](backend/README.md)에 있습니다.

## 빠른 시작

처음 한 번은 각 폴더의 패키지를 설치합니다. 가상환경(`python -m venv .venv`)을 쓰는 것을 권장합니다.

화면 이미지 일부(3D 바닥 질감·아바타)는 Git LFS로 저장되어 있어, 저장소를 받기 전에 `git lfs install`을 한 번 실행합니다(이미 받았다면 `git lfs pull`). Docker로 한 번에 띄우는 방법과 운영 절차는 `문서/04_설계/고로쇠_시스템운영가이드_v1.2.pdf`를 봅니다.

```bash
# 1) 백엔드 (터미널 1)
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload          # http://localhost:8000/docs 에서 API 확인

# 2) 프론트엔드 (터미널 2)
cd frontend
npm install
cp .env.example .env.local             # 처음 한 번, 기존 설정이 없을 때
npm run dev                            # http://localhost:8443

# 3) 분석·학습
pip install -r ml/requirements.txt
jupyter notebook ml/notebooks
```

프론트엔드가 `/api`로 보내는 요청은 개발 서버가 백엔드(8000번 포트)로 전달합니다. 대시보드에 4개 부품 상태가 보이고 "판정 데이터 파일을 불러오지 못했습니다" 안내가 없으면 둘이 제대로 이어진 것입니다. 시험: `cd backend && python -m unittest discover -s tests`, `cd frontend && node --test scripts/*.test.mjs`.

## 재현 절차 (WBS 4.4.7, 12/8)

같은 데이터에서 같은 모델·같은 화면 결과가 나오도록 아래를 지킵니다.

### 1) 기준 환경: Python 3.10 + 고정 버전

| 라이브러리 | 버전 | 어디에 고정했나 |
|---|---|---|
| Python | 3.10 | `backend/Dockerfile`, `deploy/Dockerfile`, CI(`.github/workflows/ci.yml`) |
| scikit-learn | 1.7.2 | `backend/requirements.txt`, `ml/pipeline/requirements-airflow.txt` |
| numpy | 2.2.6 | 〃 |
| pandas | 2.3.3 | 〃 |
| scipy | 1.15.3 | 〃 |
| joblib | 1.6.0 | 〃 |

- 이 버전은 모델 인계물을 만든 환경과 같습니다(`ml/models/handoff/manifest.json`의 `libraries`). 모델 파일(.joblib)은 만든 환경과 같은 scikit-learn·numpy에서만 안전하게 불러올 수 있습니다.
- Airflow 이미지는 Airflow 2.10.5 공식 이미지라 Python 3.12지만, 학습·예측 라이브러리는 위와 같은 버전입니다.
- numpy 2.2.6은 Python 3.10~3.13만 지원합니다. 내 PC가 Python 3.14면 Docker(`docker compose up`)로 실행합니다.
- `ml/requirements.txt`는 노트북·분석용이라 범위(`>=`)로 둡니다. 분석 숫자를 공식으로 다시 낼 때는 위 기준 환경을 씁니다.

### 2) 난수 시드

| 어디 | 시드 |
|---|---|
| RandomForest (밸브·펌프 건강 지수, 비교 실험) | `random_state=0` (`ml/pipeline/handoff.py`, `ml/experiments/soa/*.py`) |
| 무작위 교차 검증 (비교용) | `StratifiedKFold(5, shuffle=True, random_state=0)` |
| 공식 평가 (시간 순서 블록 5-fold, D3) | 섞지 않음 → 난수 없음 |
| 파이프라인 데이터 오류 시나리오 | `np.random.default_rng(0)` (`ml/pipeline/steps.py`) |
| LDA·Ridge·StandardScaler | 난수를 쓰지 않음 |

### 3) 처음부터 다시 만들기

```bash
# (1) 원본 받기: data/raw (3절)
# (2) 특징 415개(D8)는 ml/experiments/soa/features.py가 원본에서 계산 (캐시는 ml/experiments/soa/cache, git 제외)
#     캐시(pickle)는 만든 환경의 pandas 버전에 묶입니다. 다른 환경에서 읽기 오류가 나면 cache 폴더를 지우면 원본에서 다시 계산합니다.
# (3) 인계 모델 8개 + manifest를 기준 환경에서 만들기 (Git Bash는 앞에 MSYS_NO_PATHCONV=1)
docker run --rm -v "$PWD:/repo:ro" -v "$PWD/ml/models/handoff:/out" python:3.10-slim sh /repo/ml/pipeline/handoff_docker.sh
# (4) 받은 쪽 검증: 파일 해시 8개, 라이브러리 버전, 입력 열 415개, 기준 사이클 16개 예측이 manifest와 같은지
python -m ml.pipeline.handoff --verify
# (5) 화면 결과 파일 다시 만들기 (블록 5-fold 예측 + RUL·P-F, 게이트 통과 시 배포)
python -m ml.pipeline --blocks 5
```

### 4) 자동 확인

- PR마다 CI가 Python 3.10에서 백엔드 시험, 파이프라인 게이트 시험, 프론트 시험·타입 검사·빌드를 돌립니다.
- `/api/health`의 `handoff.matchesFeed`가 `true`면 배포된 인계 모델과 화면 결과 파일이 같은 모델 버전입니다.

## 운영: 로그·응답 시간 (WBS 6.2·5.2, 12/8)

자세한 내용은 `문서/04_설계/고로쇠_시스템운영가이드_v1.2.pdf`.

- 백엔드는 모든 `/api` 요청을 한 줄씩 남깁니다(NFR-10): `시각 수준 app.request GET /api/... -> 상태 (처리 ms)`. 4xx는 WARNING, 5xx·예외는 ERROR.
- 보기: `docker compose logs -f backend` · 오류만: `docker compose logs backend | grep -E "WARNING|ERROR"`
- 설정(`backend/.env`): `LOG_LEVEL`(기본 INFO), `LOG_FILE`(지정 시 파일에도 저장, 5 MB마다 새 파일·3개 보관). 예시는 `backend/env.example`.
- 응답 헤더 `X-Process-Time-Ms`에 서버 처리 시간이 들어갑니다. 응답 시간 측정(NFR-01, 2초 이내): `python backend/scripts/measure_response.py --base http://127.0.0.1:8000`

## 운영: 모니터링 Prometheus · Grafana (결정 D18, 12/14)

자세한 내용은 `문서/04_설계/고로쇠_시스템운영가이드_v1.2.pdf` 5.1절.

```bash
docker compose --profile monitoring up --build -d   # backend·frontend + prometheus + grafana
```

![Grafana 대시보드 "고로쇠 운영 모니터링" (12/13, 가상 운전 76일 기록 기준)](docs/images/grafana-dashboard.png)

| 화면 | 주소 | 보는 것 |
|---|---|---|
| Grafana | http://localhost:19300/ | 대시보드 "고로쇠 운영 모니터링" (로그인 없이 보기, 편집은 admin / `GRAFANA_ADMIN_PASSWORD`, 기본 `gorosteel`) |
| Prometheus | http://localhost:19090/ | 지표 검색, Alerts(경보 7개 상태), Status → Targets(백엔드 `up`) |
| 백엔드 지표 원문 | 배포판 https://gorosteel.onrender.com/metrics , Docker 없이 실행한 백엔드 http://127.0.0.1:8000/metrics | Prometheus가 15초마다 읽는 글자 형식 (Compose에서는 백엔드 포트를 밖에 열지 않으므로 Prometheus 화면에서 확인) |

- 지표 3종 (`backend/app/metrics.py`): 서비스(요청 수·응답 시간, 주소 틀 단위), 모델(버전·결과 파일·인계 모델 일치), 운영·데이터(최근 가상 운전의 부품 상태·건강 지수·등급 분포, 최근 14일 센서 평균의 학습 대비 z-점수 = 입력 드리프트, 리포트 메일 이력).
- 경보 규칙 (`monitoring/prometheus/alerts.yml`): 백엔드 응답 없음, 응답 시간 상위 5% > 2초, 5xx 지속, 결과 파일 없음, 인계 모델 불일치, 드리프트 |z| > 3(재학습 검토), 부품 위험. 알림 발송(Alertmanager)은 현장 단계 과제.
- 기본 실행(`docker compose up`)에는 포함되지 않습니다. 끄기: `docker compose --profile monitoring down` (지표 보관 15일, 볼륨 `prometheus_data`·`grafana_data`).
- 포트가 막히면 `$env:PROMETHEUS_PORT=19091`, `$env:GRAFANA_PORT=19301`처럼 바꿉니다(Windows 예약 포트, Airflow 18080과 같은 이유).

---

## 2. 데이터: UCI Condition Monitoring of Hydraulic Systems

- 출처: ZeMA gGmbH 유압 실험 장치 (Helwig 외, 2015), CC BY 4.0. https://archive.ics.uci.edu/dataset/447
- 실험 장치가 **60초짜리 부하 사이클을 2,205번 반복**하면서, 네 부품의 상태를 일부러 바꿔 가며 측정한 데이터입니다.
- 시간이 지나면서 실제로 고장 난 기록이 아니라 **설계된 실험**입니다. 그래서 남은 수명(RUL)을 예측하기보다 **부품별 상태 등급을 분류**하는 문제로 다룹니다.

### 센서 17개

| 센서 | 물리량 | 단위 | 샘플링 | 사이클당 값 수 |
| --- | --- | --- | --- | --- |
| PS1~PS6 | 압력 | bar | 100Hz | 6,000 |
| EPS1 | 모터 전력 | W | 100Hz | 6,000 |
| FS1, FS2 | 유량 | l/min | 10Hz | 600 |
| TS1~TS4 | 온도 | °C | 1Hz | 60 |
| VS1 | 진동 | mm/s | 1Hz | 60 |
| CE | 냉각 효율 (가상 센서) | % | 1Hz | 60 |
| CP | 냉각 동력 (가상 센서) | kW | 1Hz | 60 |
| SE | 효율 계수 | % | 1Hz | 60 |

### 라벨 (`profile.txt`, 우리가 맞혀야 할 정답)

| 부품 | 컬럼 | 상태 등급: 정상 → 고장 직전 (사이클 수) | 원 논문 기준 난이도 |
| --- | --- | --- | --- |
| 냉각기 | `cooler_pct` | 100 (741) → 20 (732) → 3 (732) % | 쉬움 |
| 밸브 응답 | `valve_pct` | 100 (1125) → 90 (360) → 80 (360) → 73 (360) % | 쉬움 |
| 펌프 내부 누유 | `pump_leak` | 0 (1221) → 1 (492) → 2 (492) | 어려움 |
| 축압기 압력 | `accumulator_bar` | 130 (599) → 115 (399) → 100 (399) → 90 (808) bar | 가장 어려움 |

- `stable_flag`: 0이면 운전이 안정된 상태이고, 1이면 아직 안정되지 않았을 수 있는 상태입니다 (756사이클, 34%).
- 네 부품의 상태 조합 144가지(3×4×3×4)가 모두 들어 있습니다.

---

## 3. 전처리 노트북이 필요한 이유

`data/raw/`는 **정제되지 않은 원본**이라 바로 분석할 수 없습니다.

- 센서 하나가 파일 하나이고, 각 파일은 **행 = 사이클, 열 = 그 사이클 안의 시점**인 행렬입니다. 예를 들어 PS1은 2,205 × 6,000입니다.
- 센서마다 샘플링 속도가 달라 열 수가 6,000 / 600 / 60으로 제각각입니다. 그래서 표 하나로 바로 합칠 수 없습니다.
- RandomForest 같은 모델은 **1행 = 1사이클** 형태의 표가 필요합니다.

[ml/notebooks/01_preprocessing.ipynb](ml/notebooks/01_preprocessing.ipynb)가 하는 일은 세 가지입니다. 셀마다 중간 결과와 그래프가 저장되어 있어서, 실행하지 않고 GitHub에서 열어 보기만 해도 과정을 따라갈 수 있습니다.

1. **구조 변환**: 17개 행렬을 사이클 단위 표(`hyd_cycles.csv`)와 1초 단위 시계열(`hyd_1hz.csv`)로 합칩니다.
2. **품질 처리**: 원본에서 찾은 함정을 처리합니다 (4절).
3. **특징 추출**: 센서마다 사이클 동안의 평균·표준편차·최솟값·최댓값을 계산합니다.

### 원본 데이터 받기 (각자 1회)

원본은 용량(약 555MB) 때문에 저장소에 올리지 않습니다. **각자 UCI에서 받아 `data/raw/`에 풉니다.** 이 폴더는 `.gitignore`에 들어 있어서 실수로 커밋되지 않습니다.

zip(약 77MB) 안에는 폴더 없이 파일 20개가 바로 들어 있습니다. 저장소 루트에서 실행하세요.

```powershell
# Windows (PowerShell)
curl.exe -L -o hydraulic.zip "https://archive.ics.uci.edu/static/public/447/condition+monitoring+of+hydraulic+systems.zip"
Expand-Archive hydraulic.zip -DestinationPath data/raw
Remove-Item hydraulic.zip
```

```bash
# macOS / Linux / Git Bash
curl -L -o hydraulic.zip "https://archive.ics.uci.edu/static/public/447/condition+monitoring+of+hydraulic+systems.zip"
unzip hydraulic.zip -d data/raw && rm hydraulic.zip
```

다 받으면 `data/raw/`에 아래 20개 파일이 있어야 합니다. `data/raw/UCI data/` 같은 하위 폴더가 생겼다면 파일을 `data/raw/` 바로 아래로 옮겨 주세요.

- 센서 17개: `PS1~PS6.txt`, `EPS1.txt`, `FS1.txt`, `FS2.txt`, `TS1~TS4.txt`, `VS1.txt`, `CE.txt`, `CP.txt`, `SE.txt`
- 라벨: `profile.txt`
- 설명서: `description.txt`, `documentation.txt`

받기 어려우면 브라우저에서 https://archive.ics.uci.edu/dataset/447 의 Download 버튼으로 받아도 같은 파일입니다.

### 분석용 CSV 만들기

`data/processed/hyd_cycles.csv`와 `hyd_sensors.csv`는 저장소에 들어 있어서 **원본 없이도 바로 분석할 수 있습니다.** 정제 방식을 바꾸거나 `hyd_1hz.csv`가 필요할 때만 노트북을 다시 실행합니다. 센서 파일을 읽는 데 몇 분 걸립니다.

```bash
pip install -r ml/requirements.txt
jupyter notebook ml/notebooks/01_preprocessing.ipynb   # 처음부터 끝까지 실행 (Run All)
```

- **지금 들어 있는 정제 처리는 초안입니다.** 노트북 5절의 [검토] 항목을 보고 데이터 담당자가 수업에서 배운 방식(G-1)에 맞게 정해 주세요.
- `hyd_1hz.csv`는 노트북 8절의 `SAVE_1HZ = True`로 바꿔야 저장됩니다.
- 처리를 바꾸면 `hyd_cycles.csv`가 달라집니다. 컬럼 이름이나 개수가 바뀌면 백엔드·모델 담당에게 알려 주세요.

---

## 4. 원본 데이터의 함정 (꼭 읽어 주세요)

공식 설명은 "결측값 없음"이지만, 원본을 직접 점검해 보면(2026-11-25) 아래 문제가 있습니다. 지금 저장소의 CSV는 아래 "처리" 열대로 만든 것입니다. 이 처리는 **초안**이고, 데이터 담당자가 노트북에서 바꿀 수 있습니다.

| 센서 | 발견한 문제 | 처리 | 분석할 때 주의 |
| --- | --- | --- | --- |
| **PS4** | 1,238사이클(56%)에서 60초 내내 0. 이 사이클은 **냉각기 3%·20% 구간에만** 있고 100% 구간에는 하나도 없음 | 전부 0인 사이클만 NaN으로 바꿈 | 그대로 두면 모델이 "PS4=0이면 냉각기 불량"이라는 엉뚱한 규칙을 배움(**정답 누수**). 냉각기 모델에서는 PS4를 빼는 것을 우선 검토 |
| **FS1** | 최댓값 20.479가 1,002사이클에서 똑같이 반복되고, 거의 모두 약 9.5초 부근에서 나옴. 센서 측정 한계에 걸린 **포화**로 의심 | 값은 그대로 두고 포화 횟수를 `FS1_sat_n`에 기록 | `FS1_max`는 실제 최댓값이 아닐 수 있으니 신뢰하지 않음 |
| **SE** | 모든 사이클의 1~8초가 0. 측정값이 아니라 계산이 아직 시작되지 않은 구간으로 보임 | NaN으로 바꾸고 나머지 52초로 통계 계산 | 처리 전에는 `SE_min`이 항상 0이었고 평균도 55.3으로 낮게 나왔음 (처리 후 63.8) |
| **CE, CP** | 실제 센서가 아니라 다른 값으로 계산한 **가상 센서**. CE 평균이 냉각기 등급에 따라 19.6 / 27.2 / 46.9로 거의 그대로 갈림 | 처리 없음 | 냉각기 분류가 너무 쉽게 나오는 이유. 결과를 해석할 때 이 점을 함께 적기 |

### 그 밖에 알아 둘 구조

- **안정 플래그**: 냉각기 등급이 바뀐 직후 211사이클은 `stable_flag`=1입니다. 이 사이클을 빼면 1,449사이클이 남습니다.
- **정상 기준선**: 네 부품이 **모두 정상**인 사이클은 21개뿐이고, 그중 안정 상태는 10개입니다. 그래서 정상 기준선은 부품별로 잡습니다.
- **사이클 순서**: 냉각기 등급은 사이클 순서대로 3개 블록(0~731번은 3%, 732~1463번은 20%, 1464번부터는 100%)으로만 바뀝니다. 학습·평가 데이터를 나눌 때 이 순서 효과를 점검합니다.

---

## 5. `hyd_cycles.csv` 컬럼 설명

| 컬럼 | 의미 |
| --- | --- |
| `cycle` | 사이클 번호 (0~2204) |
| `{센서}_mean` / `_std` / `_min` / `_max` | 해당 사이클 60초 동안 센서 값의 평균·표준편차·최솟값·최댓값. 예: `PS1_mean` |
| `FS1_sat_n` | FS1이 포화값(20.479)을 찍은 샘플 수 |
| `cooler_pct`, `valve_pct`, `pump_leak`, `accumulator_bar` | 부품별 상태 등급 (정답) |
| `stable_flag` | 0은 안정, 1은 미안정 |

라벨 5개 컬럼은 모델 입력(X)에 **절대 넣지 않습니다** (정답 누수).

```python
import pandas as pd
df = pd.read_csv("data/processed/hyd_cycles.csv", index_col="cycle")
labels = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar", "stable_flag"]
X = df.drop(columns=labels)
y = df["pump_leak"]   # 분석할 부품 하나를 고름
```

---

## 6. 분석 순서 (G-1 기준)

1. 구조 확인과 센서 카드 작성
2. 안정 플래그로 구간 선별, 사이클 순서 확인
3. 탐색적 분석: 등급별 분포(boxplot), 상관(heatmap)
4. 이상 탐지: 부품별 정상 기준선에 Z-score, IsolationForest
5. 상태 분류: 처음에는 RandomForest·무작위 분할로 시작했으나, 사이클이 시간 순서라 무작위 분할은 점수를 부풀려 시간 블록 5-fold로 평가하고(D4) 최종 모델은 4개 부품 모두 LDA로 정했습니다(D7). PS4는 냉각기 정답 누수라 제외(D1)
6. 평가: 혼동행렬, 상태별 F1·재현율(`classification_report`), 임계값 조정, 비용 판단
7. 대시보드: 부품별 상태와 점검 우선순위 표시 (React, 강의 밖)

강의는 이진 분류(고장 임박 = 1)만 다뤘습니다. 이 프로젝트는 부품마다 3~4등급을 나누는 다중 분류입니다. 강의 흐름 그대로 가려면 "고장 직전 등급 = 1"로 이진 라벨을 만들어 시작할 수 있습니다.

---

## 7. 참고 자료

- UCI 데이터셋: https://archive.ics.uci.edu/dataset/447/condition+monitoring+of+hydraulic+systems
- 원 논문: Helwig, Pignanelli, Schütze, "Condition Monitoring of a Complex Hydraulic System Using Multivariate Statistics", I2MTC 2015, doi:10.1109/I2MTC.2015.7151267
- 포스코 광양 예지정비 (3연주 유압설비 이상감지): https://www.namdonews.com/news/articleView.html?idxno=925192
