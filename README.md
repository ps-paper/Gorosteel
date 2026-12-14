# Gorosteel (고로쇠)

**유압 시스템 4대 핵심 부품 통합 이상진단 및 정비 의사결정 시스템**

[![CI](https://github.com/ps-paper/Gorosteel/actions/workflows/ci.yml/badge.svg)](https://github.com/ps-paper/Gorosteel/actions/workflows/ci.yml)

유압 설비의 압력·유량·온도·진동 신호로 **냉각기, 밸브, 펌프, 축압기**의 상태를 각각 판정하고, 대시보드에서 점검 우선순위를 보여 주는 시스템입니다. 남은 수명(P-F 곡선), 2주 정기점검 전 메일 리포트, 예비품 재고·발주 판단도 함께 제공합니다.

- **바로 보기 (설치 없이)**: https://gorosteel.onrender.com
  무료 서버라 15분 동안 접속이 없으면 잠듭니다. 첫 접속은 깨어나는 데 1분 정도 걸립니다.
- **현장 맥락**: 포스코 광양 3연주 유압설비 이상감지 사례(연주 세그먼트, 압연 AGC 실린더)를 참고했습니다.
- **데이터**: UCI "Condition Monitoring of Hydraulic Systems" (2,205 사이클, 센서 17개, CC BY 4.0)

| 영역 | 사용 기술 (버전) |
| --- | --- |
| 모델 | 상태 분류 LDA(4개 부품), 건강 지수 회귀 RandomForest(밸브·펌프)·Ridge(냉각기·축압기), scikit-learn 1.7.2 |
| 백엔드 | Python 3.10, FastAPI 0.162.5, uvicorn 0.54.0, SQLite |
| 프론트엔드 | Node.js 22, React 19, TypeScript 5, Vite 8, three.js(3D) |
| 운영 | Docker Compose, Render(배포판), GitHub Actions(CI), Airflow 2.10.5(재학습), Prometheus 3.5·Grafana 12.1(모니터링) |

모델 성능(시간 순서 블록 5-fold, macro F1): 냉각기 0.98, 밸브 1.00, 펌프 1.00, 축압기 0.74. 축압기는 목표 0.85에 못 미쳐 화면에 "신뢰도 낮음·참고"로 표시합니다(결정 D12).

## 목차

1. [빠른 실행 (Docker, 권장)](#1-빠른-실행-docker-권장)
2. [Docker 없이 실행 (개발용)](#2-docker-없이-실행-개발용)
3. [환경 설정](#3-환경-설정)
4. [선택 기능: 메일 리포트 · 재학습 · 모니터링 · 로그](#4-선택-기능)
5. [자동 시험](#5-자동-시험)
6. [버전 관리](#6-버전-관리)
7. [재현 절차](#7-재현-절차)
8. [폴더 구성](#8-폴더-구성)
9. [데이터](#9-데이터-uci-condition-monitoring-of-hydraulic-systems)
10. [프로젝트 진행 과정](#10-프로젝트-진행-과정)
11. [문서와 참고 자료](#11-문서와-참고-자료)

---

## 1. 빠른 실행 (Docker, 권장)

명령 세 줄로 화면과 API를 함께 띄웁니다. Python·Node.js를 따로 설치하지 않아도 됩니다.

### 준비물

| 프로그램 | 버전 | 확인 명령 | 비고 |
| --- | --- | --- | --- |
| Git | 2.x | `git --version` | |
| Git LFS | 3.x | `git lfs version` | 3D 화면의 바닥 질감·배경 이미지가 LFS로 저장되어 있습니다. Git for Windows에는 기본 포함 |
| Docker Desktop | Docker Engine 24 이상, Compose v2 | `docker compose version` | 실행 전에 Docker Desktop을 켜 둡니다 |

디스크 여유 공간은 기본 실행에 약 2 GB(이미지 2개 약 1.3 GB), Airflow까지 쓰면 약 5 GB가 필요합니다. 메모리는 4 GB 이상을 권장합니다. 시험한 환경: Windows 11, Docker 29.

### 실행

```bash
git lfs install                                   # 처음 한 번
git clone https://github.com/ps-paper/Gorosteel.git
cd Gorosteel
docker compose up --build -d                      # 첫 빌드는 인터넷 속도에 따라 5~10분
docker compose ps                                 # backend가 healthy, frontend가 Up이면 준비 완료
```

> GitHub의 "Download ZIP"은 LFS 이미지를 받지 못할 수 있습니다. `git clone`을 사용해 주세요.
> 이미 LFS 없이 받았다면 `git lfs pull`을 한 번 실행합니다.

### 확인

| 주소 | 기대 결과 |
| --- | --- |
| http://localhost:5173/ | 대시보드(3D 설비 화면, 4개 부품 카드) |
| http://localhost:5173/api/health | `"status":"ok"`, `"modelVersion":"lda-hi-v2-block5-rul-v2"` |

백엔드는 시작할 때 모델 결과 파일을 읽느라 30~60초 걸립니다. 그동안 `docker compose ps`에 `health: starting`이 보이고, 화면은 그 뒤에 열립니다.

> 2주 리포트 화면에서 메일을 보내려 하면 "메일 설정이 없습니다"가 나옵니다. 정상입니다. 메일 계정·비밀번호는 저장소에 올리지 않으므로, 메일 발송이 필요할 때만 3절대로 `backend/.env`를 만듭니다. 나머지 기능은 설정 없이 모두 동작합니다.

### 처음 써 보기

1. **대시보드**(`/`) 맨 위 운전 제어 줄의 재생(▶, "운전 시작") 버튼을 누르면 가상 운전이 시작됩니다. 배속 버튼(X1~X4)으로 빠르게 돌릴 수 있습니다. 1 사이클 = 가상 1일이고, 한 운전은 90일입니다.
2. 부품 상태가 나빠지면 점검 순위와 **알림 센터**(`/alerts`)에 점검 요청이 쌓입니다. 14일마다 정기점검이 자동으로 돌아갑니다.
3. 부품 카드를 누르면 부품 상세(`/equipment/:부품`)에서 판정 근거, 남은 수명(P-F 곡선), 정비 기록을 봅니다.
4. 왼쪽 위 로고를 누르면 메뉴가 열립니다. **센서 시계열**(`/sensors`)에서 센서 이력과 정비 전후를, **2주 리포트·예비품**(`/report`)에서 정기점검 전 리포트와 예비품 발주 판단을 봅니다.

API 목록과 응답 형식은 [docs/api-interface.md](docs/api-interface.md)에 있습니다.

### 끄기 · 다시 켜기

```bash
docker compose stop            # 끄기 (정비 기록 유지)
docker compose up -d           # 다시 켜기
docker compose up --build -d   # 코드를 새로 받은 뒤 (git pull 후)
docker compose down            # 컨테이너 삭제 (정비 기록 볼륨은 유지)
docker compose down -v         # 정비 기록(SQLite 볼륨)까지 모두 삭제
```

### 문제가 생겼을 때

| 증상 | 해결 |
| --- | --- |
| `Cannot connect to the Docker daemon` / `error during connect` | Docker Desktop을 켜고 엔진이 시작될 때까지 기다린 뒤 다시 실행 |
| Windows에서 빌드가 `additional privileges requested`로 멈춤 | PowerShell에서 `$env:BUILDX_BAKE_ENTITLEMENTS_FS=0` 후 다시 실행 (영구 설정: `setx BUILDX_BAKE_ENTITLEMENTS_FS 0`) |
| `port is already allocated` (5173) | 5173을 쓰는 다른 프로그램을 끄거나 `docker compose ps -a`로 이전 실행을 확인 |
| 화면은 뜨는데 "판정 데이터 파일을 불러오지 못했습니다" | 백엔드가 아직 시작 중입니다. 1분 뒤 새로고침, 계속되면 `docker compose logs --tail 80 backend` 확인 |
| 3D 화면 바닥이 검거나 질감이 없음 | LFS 이미지가 빠졌습니다. `git lfs pull` 후 `docker compose up --build -d` |
| 화면이 예전 버전 같음 | `git pull` 후 `docker compose up --build -d`, 브라우저 강력 새로고침(Ctrl+Shift+R) |

---

## 2. Docker 없이 실행 (개발용)

코드를 고치면서 바로 확인할 때 씁니다. 터미널 두 개를 씁니다.

### 준비물

| 프로그램 | 버전 | 비고 |
| --- | --- | --- |
| Python | **3.10 권장** (3.10~3.13 가능) | 고정한 numpy 2.2.6이 3.14를 지원하지 않습니다. 3.14만 있으면 1절 Docker를 씁니다 |
| Node.js | **22** (npm 포함) | `node --version` |

### 백엔드 (터미널 1, 저장소 루트에서)

```bash
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1   |   macOS·Linux·Git Bash: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

http://localhost:8000/docs 에서 API를 직접 시험할 수 있습니다(FastAPI 자동 문서). 메일 설정(`backend/.env`)을 쓰려면 `uvicorn app.main:app --reload --port 8000 --env-file .env`로 실행합니다.

### 프론트엔드 (터미널 2, 저장소 루트에서)

```bash
cd frontend
npm ci                                  # package-lock.json 버전 그대로 설치
cp .env.example .env.local              # 처음 한 번 (PowerShell: Copy-Item .env.example .env.local)
npm run dev                             # http://localhost:8443
```

개발 서버(Vite)는 `/api`로 시작하는 요청을 백엔드(`http://127.0.0.1:8000`)로 넘깁니다. 대시보드에 4개 부품이 보이고 "판정 데이터 파일을 불러오지 못했습니다" 안내가 없으면 둘이 이어진 것입니다.

### 분석·노트북 (선택)

```bash
pip install -r ml/requirements.txt      # 노트북·분석용 (범위 지정). 공식 재현은 7절 기준 환경
jupyter notebook ml/notebooks
```

---

## 3. 환경 설정

설정 없이도 1절·2절 실행은 됩니다. 아래는 기능을 켜거나 포트를 바꿀 때만 필요합니다.

### 백엔드: `backend/.env`

`backend/env.example`을 `backend/.env`로 복사해 채웁니다. Docker 실행 시 `compose.yaml`이 이 파일을 자동으로 읽고, 파일이 없어도 실행됩니다.

| 변수 | 용도 | 기본값 |
| --- | --- | --- |
| `GOROSTEEL_SMTP_HOST`, `GOROSTEEL_SMTP_PORT` | 리포트 메일 서버 | `smtp.gmail.com`, `587` |
| `GOROSTEEL_SMTP_SECURITY` | `starttls`(587) · `ssl`(465) · `none` | 비우면 포트로 정함 |
| `GOROSTEEL_SMTP_USER`, `GOROSTEEL_SMTP_PASSWORD` | 메일 계정과 앱 비밀번호 | 비우면 메일 발송 꺼짐 |
| `GOROSTEEL_MAIL_FROM` | 보내는 사람 | `GOROSTEEL_SMTP_USER` |
| `GOROSTEEL_REPORT_TO` | 받는 사람(쉼표 구분) | 없음 |
| `GOROSTEEL_PUBLIC_URL` | 메일 속 링크의 기준 주소 | `http://localhost:5173` |
| `GOROSTEEL_REPORT_AUTO_DAYS` | 다음 정기점검 N일 전부터 자동 발송 | 비우면 수동 발송만 |
| `LOG_LEVEL`, `LOG_FILE` | 로그 수준, 파일 저장 경로 | `INFO`, 화면에만 출력 |

> **비밀 정보 관리**: `backend/.env`는 `.gitignore`에 들어 있어 저장소에 올라가지 않습니다. 비밀번호는 이 파일에만 쓰고, `env.example`이나 코드·문서에는 쓰지 않습니다. Render 배포판은 Render 대시보드의 Environment 화면에서 같은 이름으로 설정합니다.

### 프론트엔드: `frontend/.env.local`

| 변수 | 용도 | 기본값(`.env.example`) |
| --- | --- | --- |
| `VITE_API_BASE_URL` | API 주소 | `/api` (개발 서버가 백엔드로 전달) |
| `VITE_SIMULATION_MODEL_ARTIFACT_URL` | 모델 결과(피드) 주소 | `/api/rigs/HYD-01/model-feed` |
| `PORT` (실행 시 환경 변수) | 개발 서버 포트 | `8443` |
| `API_PROXY_TARGET` (실행 시 환경 변수) | `/api`를 넘길 백엔드 주소 | `http://127.0.0.1:8000` |

### Docker Compose 포트·비밀번호

모든 포트는 이 PC(127.0.0.1)에서만 열립니다. 바꿀 때는 실행 전에 환경 변수를 정합니다(예: PowerShell `$env:GRAFANA_PORT=19301`).

| 서비스 | 주소 | 바꾸는 변수 | 켜는 방법 |
| --- | --- | --- | --- |
| 화면 + API | http://localhost:5173 | (고정) | 기본 |
| Airflow | http://localhost:18080 | `AIRFLOW_PORT` | `--profile pipeline` |
| Prometheus | http://localhost:19090 | `PROMETHEUS_PORT` | `--profile monitoring` |
| Grafana | http://localhost:19300 | `GRAFANA_PORT`, 관리자 비밀번호 `GRAFANA_ADMIN_PASSWORD`(기본 `gorosteel`) | `--profile monitoring` |

Airflow·모니터링 포트를 18080·19xxx로 둔 이유: Windows가 1024~15000 사이 일부 포트(8080, 9090, 3000 등)를 Hyper-V/WSL용으로 예약해 막히는 경우가 있습니다. 막힌 범위 확인: `netsh interface ipv4 show excludedportrange protocol=tcp`.

---

## 4. 선택 기능

### 2주 점검 리포트 메일 (FR-28)

3절의 `backend/.env`에 메일 계정을 채우면 "2주 리포트·예비품" 화면의 "지금 발송" 버튼과 자동 발송이 켜집니다. Gmail은 2단계 인증을 켠 계정에서 "앱 비밀번호"를 만들어 `GOROSTEEL_SMTP_PASSWORD`에 넣습니다. 설정이 없으면 미리보기만 됩니다.

### 재학습 파이프라인 (Airflow, 결정 D9)

데이터가 5개 블록으로 나뉘어 도착한다고 보고, 블록마다 재학습 → 평가 → 품질 게이트 → 배포를 자동으로 돕니다. 원본 데이터(`data/raw`, 9.2절)가 필요합니다.

```bash
docker compose --profile pipeline up --build -d airflow      # http://localhost:18080 (DAG gorosteel_retrain)
docker compose exec airflow cat /opt/airflow/standalone_admin_password.txt   # 로그인: admin / 출력된 비밀번호
python -m ml.pipeline --blocks 5                             # Airflow 없이 같은 작업 (약 6분)
```

![Airflow 재학습 실행 화면](docs/images/airflow-block2.gif)

단계와 게이트 기준은 [ml/pipeline/README.md](ml/pipeline/README.md)에 있습니다.

### 운영 모니터링: Prometheus · Grafana (결정 D18)

```bash
docker compose --profile monitoring up --build -d   # 화면·API + prometheus + grafana
docker compose --profile monitoring down            # 끄기 (지표 15일 보관, 볼륨 prometheus_data·grafana_data)
```

![Grafana 대시보드 "고로쇠 운영 모니터링" (가상 운전 76일 기록 기준)](docs/images/grafana-dashboard.png)

| 화면 | 주소 | 보는 것 |
| --- | --- | --- |
| Grafana | http://localhost:19300/ | 대시보드 "고로쇠 운영 모니터링" (보기는 로그인 없이, 편집은 admin / `GRAFANA_ADMIN_PASSWORD`) |
| Prometheus | http://localhost:19090/ | 지표 검색, Alerts(경보 7개 상태), Status → Targets(백엔드 `up`) |
| 백엔드 지표 원문 | https://gorosteel.onrender.com/metrics , 2절 실행 시 http://127.0.0.1:8000/metrics | Prometheus가 15초마다 읽는 글자 형식 |

- 지표 3종(`backend/app/metrics.py`): 서비스(요청 수·응답 시간), 모델(버전·결과 파일·인계 모델 일치), 운영·데이터(부품 상태·건강 지수, 최근 14일 센서 평균의 학습 대비 z-점수 = 입력 드리프트, 리포트 메일 이력)
- 경보 규칙(`monitoring/prometheus/alerts.yml`): 백엔드 응답 없음, 응답 시간 상위 5% > 2초, 5xx 지속, 결과 파일 없음, 인계 모델 불일치, 드리프트 |z| > 3(재학습 검토), 부품 위험

### 운영 로그·응답 시간

- 백엔드는 모든 `/api` 요청을 한 줄씩 남깁니다: `시각 수준 app.request GET /api/... -> 상태 (처리 ms)`. 4xx는 WARNING, 5xx·예외는 ERROR.
- 보기: `docker compose logs -f backend` · 오류만: `docker compose logs backend | grep -E "WARNING|ERROR"`
- 응답 헤더 `X-Process-Time-Ms`에 서버 처리 시간이 들어갑니다. 응답 시간 측정(목표 2초 이내): `python backend/scripts/measure_response.py --base http://127.0.0.1:8000`

자세한 운영 절차는 [시스템 운영 가이드 v1.3](문서/04_설계/고로쇠_시스템운영가이드_v1.3.pdf)에 있습니다.

---

## 5. 자동 시험

자동 시험은 모두 186개입니다. 2절 준비(백엔드 `pip install`, 프론트엔드 `npm ci`)를 마친 뒤 실행합니다.

| 실행 위치 | 명령 | 시험 수 |
| --- | --- | --- |
| `backend/` | `python -m unittest discover -s tests` | 66 |
| 저장소 루트 | `python -m unittest ml.pipeline.test_gate` | 7 |
| `frontend/` | `node --test scripts/*.test.mjs` | 113 |
| `frontend/` | `npx tsc -b` (타입 검사), `npm run build` (배포용 빌드) | - |

GitHub Actions([ci.yml](.github/workflows/ci.yml))가 PR마다, 그리고 `develop`·`main` 병합과 `v*` 태그 push 때 위 시험을 **Python 3.10 + Node.js 22**에서 자동으로 돌립니다. 결과는 저장소의 Actions 탭과 위 CI 배지에서 봅니다.

---

## 6. 버전 관리

### 브랜치와 작업 흐름

| 브랜치 | 역할 |
| --- | --- |
| `main` | 릴리스 브랜치. 시험을 통과한 버전만 올리고 태그(`v1.0.0`)를 붙입니다 |
| `develop` | 통합 브랜치. 모든 기능이 여기로 모이고, Render 배포판이 이 브랜치를 자동 배포합니다 |
| `feat/*`, `fix/*`, `docs/*` 등 | 작업 브랜치. `develop`에서 만들어 PR로 합칩니다 |

1. `develop`에서 작업 브랜치를 만듭니다.
2. 작업 후 `develop`으로 PR을 열고 리뷰어를 지정합니다.
3. CI(5절)가 통과해야 병합합니다. 병합은 squash로 해서 PR 하나가 커밋 하나가 되게 합니다.
4. 릴리스 때 `develop`을 `main`에 병합하고 태그를 붙입니다.

규칙의 근거: [Git 브랜치 전략 v0.1](문서/04_설계/고로쇠_Git브랜치전략_v0.1.pdf), [Git 작업 안내 v0.1](문서/04_설계/고로쇠_Git작업안내_v0.1.pdf).

### 버전 번호와 변경 기록

- 버전 번호는 `주.부.수` 형식(Semantic Versioning)입니다. 릴리스 후보는 `-rc.N`을 붙입니다(예: `v1.0.0-rc.1`, 12/10 안정화 버전).
- 버전마다 바뀐 점은 [CHANGELOG.md](CHANGELOG.md)에 New / Feature / Changed / Fixed / Deprecated로 나눠 적습니다.
- API 버전은 `/api/health`와 http://localhost:8000/docs 에 표시됩니다(1.0.0).

### 모델·데이터 버전

| 대상 | 버전 표시 | 확인 방법 |
| --- | --- | --- |
| 모델 | `lda-hi-v2-block5-rul-v2` | `/api/health`의 `modelVersion` |
| 모델 파일 8개 | SHA-256 해시 | `ml/models/handoff/manifest.json`, `python -m ml.pipeline.handoff --verify` |
| 화면 결과 파일 | 인계 모델과 같은 버전인지 | `/api/health`의 `handoff.matchesFeed`가 `true` |
| 데이터 | `hyd_cycles.csv`(기본 74열) → `hyd_cycles_v2.csv`(특징 415개, D8) | `data/processed/` |
| 라이브러리 | 버전 고정 | 7절 표, `backend/requirements.txt` |

### 결정 기록

중요한 선택(데이터 제외, 평가 방식, 모델 선택, 시간 단위 등)은 D1~D18 번호로 근거·대안·영향을 남겼습니다: [의사결정 기록 v0.6](문서/01_기획/고로쇠_의사결정기록_v0.6.pdf).

---

## 7. 재현 절차

같은 데이터에서 같은 모델과 같은 화면 결과가 나오도록 아래를 지킵니다.

### 1) 기준 환경: Python 3.10 + 고정 버전

| 라이브러리 | 버전 | 고정한 곳 |
| --- | --- | --- |
| Python | 3.10 | `backend/Dockerfile`, `deploy/Dockerfile`, CI(`.github/workflows/ci.yml`) |
| scikit-learn | 1.7.2 | `backend/requirements.txt`, `ml/pipeline/requirements-airflow.txt` |
| numpy | 2.2.6 | 〃 |
| pandas | 2.3.3 | 〃 |
| scipy | 1.15.3 | 〃 |
| joblib | 1.6.0 | 〃 |
| Node.js | 22 | `frontend/Dockerfile`, CI. 패키지 버전은 `frontend/package-lock.json`(`npm ci`) |

- 위 버전은 모델 인계물을 만든 환경과 같습니다(`ml/models/handoff/manifest.json`의 `libraries`). 모델 파일(.joblib)은 만든 환경과 같은 scikit-learn·numpy에서만 안전하게 불러올 수 있습니다.
- Airflow 이미지는 공식 이미지(2.10.5) 사정으로 Python 3.12지만, 학습·예측 라이브러리는 위와 같은 버전입니다.
- `ml/requirements.txt`는 노트북·분석용이라 범위(`>=`)로 둡니다. 분석 숫자를 공식으로 다시 낼 때는 위 기준 환경을 씁니다.

### 2) 난수 시드

| 어디 | 시드 |
| --- | --- |
| RandomForest (밸브·펌프 건강 지수, 비교 실험) | `random_state=0` (`ml/pipeline/handoff.py`, `ml/experiments/soa/*.py`) |
| 무작위 교차 검증 (비교용) | `StratifiedKFold(5, shuffle=True, random_state=0)` |
| 공식 평가 (시간 순서 블록 5-fold, D3) | 섞지 않음 → 난수 없음 |
| 파이프라인 데이터 오류 시나리오 | `np.random.default_rng(0)` (`ml/pipeline/steps.py`) |
| LDA·Ridge·StandardScaler | 난수를 쓰지 않음 |

### 3) 처음부터 다시 만들기

```bash
# (1) 원본 받기: data/raw (9.2절)
# (2) 특징 415개(D8)는 ml/experiments/soa/features.py가 원본에서 계산 (캐시는 ml/experiments/soa/cache, git 제외)
#     캐시(pickle)는 만든 환경의 pandas 버전에 묶입니다. 읽기 오류가 나면 cache 폴더를 지우면 원본에서 다시 계산합니다.
# (3) 인계 모델 8개 + manifest를 기준 환경(Docker, Python 3.10)에서 만들기 (Git Bash는 앞에 MSYS_NO_PATHCONV=1)
docker run --rm -v "$PWD:/repo:ro" -v "$PWD/ml/models/handoff:/out" python:3.10-slim sh /repo/ml/pipeline/handoff_docker.sh
# (4) 받은 쪽 검증: 파일 해시 8개, 라이브러리 버전, 입력 열 415개, 기준 사이클 16개 예측이 manifest와 같은지
python -m ml.pipeline.handoff --verify
# (5) 화면 결과 파일 다시 만들기 (블록 5-fold 예측 + RUL·P-F, 게이트 통과 시 배포)
python -m ml.pipeline --blocks 5
```

---

## 8. 폴더 구성

```
Gorosteel/
├─ README.md              이 문서 (실행·설정·버전 관리)
├─ CHANGELOG.md           버전별 변경 기록
├─ compose.yaml           Docker Compose: backend + frontend (+ pipeline, monitoring 프로필)
├─ render.yaml            Render 배포판 설정 (develop 자동 배포)
├─ .github/workflows/     CI (ci.yml)
├─ backend/               FastAPI 서버 → backend/README.md
│  ├─ app/                main.py(진입점), routers/(API), services/(모델 결과·리포트·메일), schemas/, metrics.py
│  ├─ tests/              unittest
│  ├─ scripts/            응답 시간 측정 등
│  └─ env.example         backend/.env 예시
├─ frontend/              React 대시보드 (Vite) → frontend/README.md
│  ├─ src/                App.tsx(화면 경로), 화면·3D·시뮬레이션, *-api.ts(백엔드 호출)
│  ├─ public/assets/      3D 질감·이미지 (Git LFS)
│  └─ scripts/            node --test 시험 (*.test.mjs)
├─ ml/                    데이터 분석·모델
│  ├─ notebooks/          전처리·EDA·학습 노트북
│  ├─ experiments/        모델 비교·특징(D8)·시계열 분해 등 실험 코드와 결과
│  ├─ pipeline/           재학습·블록 평가·게이트·배포, Airflow DAG → ml/pipeline/README.md
│  └─ models/             인계 모델 8개(handoff/)와 화면 결과 파일(uci-lda-health.json)
├─ data/
│  ├─ raw/                UCI 원본 (git 제외, 9.2절에서 받기)
│  └─ processed/          분석용 CSV (hyd_cycles.csv, hyd_cycles_v2.csv, hyd_sensors.csv)
├─ 가설검증/              가설검정 15개 코드와 결과 (화면의 근거 패널이 결과를 읽음)
├─ monitoring/            Prometheus 설정·경보 규칙, Grafana 대시보드
├─ deploy/                Render 배포용 Dockerfile (화면 + API 한 컨테이너)
├─ docs/                  API 명세(api-interface.md), 예비품 데이터, Docker 인계 기록, 그림
└─ 문서/                  산출물 PDF (기획·분석·모델·설계·회의·발표), 목록은 문서/README.md
```

---

## 9. 데이터: UCI Condition Monitoring of Hydraulic Systems

- 출처: ZeMA gGmbH 유압 실험 장치 (Helwig 외, 2015), CC BY 4.0. https://archive.ics.uci.edu/dataset/447
- 실험 장치가 **60초짜리 부하 사이클을 2,205번 반복**하면서 네 부품의 상태를 일부러 바꿔 가며 측정한 데이터입니다.
- 시간이 지나며 실제로 고장 난 기록이 아니라 **설계된 실험**입니다. 그래서 핵심은 **부품별 상태 등급 분류**이고, 남은 수명(RUL)과 P-F 곡선은 건강 지수가 나빠지는 가상 운전 시나리오 위에서 계산합니다(D14). 가상 운전의 1 사이클은 하루 1회 측정으로 가정한 1일입니다(D13).

### 9.1 센서와 라벨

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

라벨(`profile.txt`, 모델이 맞혀야 할 정답):

| 부품 | 컬럼 | 상태 등급: 정상 → 고장 직전 (사이클 수) | 원 논문 기준 난이도 |
| --- | --- | --- | --- |
| 냉각기 | `cooler_pct` | 100 (741) → 20 (732) → 3 (732) % | 쉬움 |
| 밸브 응답 | `valve_pct` | 100 (1125) → 90 (360) → 80 (360) → 73 (360) % | 쉬움 |
| 펌프 내부 누유 | `pump_leak` | 0 (1221) → 1 (492) → 2 (492) | 어려움 |
| 축압기 압력 | `accumulator_bar` | 130 (599) → 115 (399) → 100 (399) → 90 (808) bar | 가장 어려움 |

- `stable_flag`: 0이면 운전이 안정된 상태, 1이면 아직 안정되지 않았을 수 있는 상태입니다(756사이클, 34%).
- 네 부품의 상태 조합 144가지(3×4×3×4)가 모두 들어 있습니다.

### 9.2 원본 데이터 받기 (재학습·재현할 때만)

화면 실행(1절·2절)에는 원본이 필요 없습니다. 분석용 CSV와 모델 결과 파일이 저장소에 들어 있습니다. 재학습(4절)이나 처음부터 다시 만들기(7절)를 할 때만 받습니다.

원본은 용량(zip 약 77MB, 풀면 약 555MB) 때문에 저장소에 올리지 않고, `data/raw/`는 `.gitignore`에 들어 있습니다. 저장소 루트에서 실행합니다.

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

다 받으면 `data/raw/` 바로 아래에 파일 20개가 있어야 합니다: 센서 17개(`PS1~PS6.txt`, `EPS1.txt`, `FS1.txt`, `FS2.txt`, `TS1~TS4.txt`, `VS1.txt`, `CE.txt`, `CP.txt`, `SE.txt`), 라벨 `profile.txt`, 설명서 `description.txt`·`documentation.txt`. 하위 폴더가 생겼다면 파일을 `data/raw/` 바로 아래로 옮깁니다. 브라우저로 받으려면 https://archive.ics.uci.edu/dataset/447 의 Download 버튼을 씁니다.

### 9.3 전처리: 원본 → 분석용 CSV

원본은 센서 하나가 파일 하나이고, 각 파일은 **행 = 사이클, 열 = 그 사이클 안의 시점**인 행렬입니다(PS1은 2,205 × 6,000). 센서마다 샘플링 속도가 달라 열 수가 6,000 / 600 / 60으로 제각각이라, 모델이 쓰는 **1행 = 1사이클** 표로 바꿔야 합니다.

[ml/notebooks/01_preprocessing.ipynb](ml/notebooks/01_preprocessing.ipynb)가 17개 행렬을 사이클 단위 표(`hyd_cycles.csv`)로 합치고, 아래 품질 문제를 처리하고, 센서별 평균·표준편차·최솟값·최댓값을 계산합니다. 셀마다 결과가 저장되어 있어 GitHub에서 열어 보기만 해도 과정을 따라갈 수 있습니다. 모델은 이 위에 특징을 더한 415개(`hyd_cycles_v2.csv`, D8)를 씁니다.

```bash
pip install -r ml/requirements.txt
jupyter notebook ml/notebooks/01_preprocessing.ipynb   # Run All. 1초 단위 시계열(hyd_1hz.csv)은 8절 SAVE_1HZ = True
```

### 9.4 원본 데이터의 함정

공식 설명은 "결측값 없음"이지만 원본을 직접 점검하면(11/25) 아래 문제가 있습니다. 저장소의 CSV는 "처리" 열대로 만든 것입니다.

| 센서 | 발견한 문제 | 처리 | 이유 |
| --- | --- | --- | --- |
| **PS4** | 1,238사이클(56%)에서 60초 내내 0. 이 사이클은 냉각기 3%·20% 구간에만 있음 | 모델 입력에서 제외(D1) | 그대로 두면 "PS4=0이면 냉각기 불량"이라는 엉뚱한 규칙을 배움(**정답 누수**) |
| **FS1** | 최댓값 20.479가 1,002사이클에서 반복. 센서 측정 한계 **포화**로 판단 | 값은 두고 포화 횟수를 `FS1_sat_n`에 기록 | `FS1_max`는 실제 최댓값이 아닐 수 있음 |
| **SE** | 모든 사이클의 1~8초가 0(계산 시작 전 구간) | NaN으로 바꾸고 나머지 52초로 계산 | 처리 전 평균 55.3 → 처리 후 63.8 |
| **CE, CP** | 실제 센서가 아닌 **가상 센서**. CE 평균이 냉각기 등급별로 19.6 / 27.2 / 46.9로 갈림 | 처리 없음 | 냉각기 분류가 쉬운 이유로 해석에 함께 적음 |

그 밖의 구조:

- **사이클 순서**: 냉각기 등급은 사이클 순서대로 3개 블록(0~731번 3%, 732~1463번 20%, 1464번부터 100%)으로만 바뀝니다. 무작위로 섞어 나누면 점수가 부풀려지므로, 공식 평가는 **시간 순서 블록 5-fold**로 합니다(D3).
- **정상 기준선**: 네 부품이 모두 정상인 사이클은 21개뿐이라 정상 기준선은 부품별로 잡습니다.
- **라벨 5개 컬럼**(`cooler_pct`, `valve_pct`, `pump_leak`, `accumulator_bar`, `stable_flag`)은 모델 입력에 넣지 않습니다.

```python
import pandas as pd
df = pd.read_csv("data/processed/hyd_cycles.csv", index_col="cycle")
labels = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar", "stable_flag"]
X = df.drop(columns=labels)
y = df["pump_leak"]   # 분석할 부품 하나를 고름
```

### 9.5 분석에서 모델까지

1. 원본 품질 진단과 정제(9.4), 가설검정 15개(`가설검증/`)
2. 모델 비교: 무작위 분할 대신 시간 블록 5-fold로 평가(D3), 분류는 4개 부품 모두 LDA, 건강 지수 회귀는 밸브·펌프 RandomForest·냉각기·축압기 Ridge(D7)
3. 특징 415개로 통일(D8), 축압기는 목표 미달이라 판정 보류·참고 표시(D12)
4. 가상 운전 시나리오에서 남은 수명·P-F 곡선과 점검 순위(D13, D14), 예비품 준비(D10)
5. 재학습 게이트(D9)와 운영 모니터링(D18)

---

## 10. 프로젝트 진행 과정

5명이 11/25부터 12/15까지 3주 동안 진행했습니다. 산출물 전체 목록과 읽는 순서는 [문서/README.md](문서/README.md)에 있습니다.

| 날짜 | 단계 | 한 일 | 근거 문서 |
| --- | --- | --- | --- |
| 11/25~11/28 | 기획 | 주제 선정, UCI 데이터 전처리, 현업 인터뷰(11/27, 2주 예방정비·PIMS 확인) | 기획안, 현업 인터뷰 보고서 |
| 11/29~12/3 | 분석 | 원본 품질 진단(PS4 누수 제외 D1), 가설검정 15개, 시간 블록 평가 결정(D3), 모델 비교 후 LDA 채택(D7) | 데이터 분석 보고서, 가설검정 결과 |
| 12/4 | 중간 발표 | 개선 제안 6개(시계열 분해, 오경보, 재현성 등)를 WBS에 넣어 모두 처리 | 중간 발표 자료, WBS |
| 12/4~12/9 | 모델·설계·개발 | 특징 415개로 통일(D8), Airflow 재학습 게이트(D9), 예비품 준비(D10), 축압기 보류 규칙(D12), 남은 수명·점검 순위(D14), Docker·Render 배포, CI | SOA v1.1, 아키텍처 정의서, 의사결정 기록 |
| 12/9~12/12 | 시험·안정화 | 통합·시스템 시험, 결함 수정, 안정화 버전 v1.0.0-rc.1, 2주 리포트 메일·부품 상세 화면 | 테스트 결과서, 버그 리스트, 릴리스 노트 |
| 12/13~12/15 | 운영·마무리 | Prometheus·Grafana 모니터링(D18), 사용자 테스트(UAT), 종료 보고서, 최종 발표 | 시스템 운영 가이드, 종료 보고서 |

일하는 방식:

- **범위·일정**: WBS(Google Sheets)로 작업을 나누고 1~3일마다 작업 분배 회의로 조정했습니다. 회의 기록은 `문서/05_회의`에 있습니다.
- **결정 기록**: 중요한 선택은 D1~D18 번호로 남겼습니다(6절).
- **코드 반영**: 모든 변경은 `develop`으로 보내는 PR(#1~#119)로 합쳤고, PR마다 리뷰어를 지정했습니다. 규칙이 숫자로 정해진 기능은 시험을 먼저 썼습니다(TDD).
- **자동 시험**: PR마다 CI가 Python 3.10에서 자동 시험 186개, 타입 검사, 빌드를 돌립니다(5절).
- **재현성**: 라이브러리 버전과 난수 시드를 고정하고, 모델 파일은 해시로 검증합니다(7절).

---

## 11. 문서와 참고 자료

| 문서 | 위치 |
| --- | --- |
| 산출물 전체 목록·읽는 순서 | [문서/README.md](문서/README.md) |
| API 명세 | [docs/api-interface.md](docs/api-interface.md) |
| 백엔드 안내 | [backend/README.md](backend/README.md) |
| 프론트엔드 안내 | [frontend/README.md](frontend/README.md) |
| 재학습 파이프라인 | [ml/pipeline/README.md](ml/pipeline/README.md) |
| 시스템 운영 가이드 | [문서/04_설계/고로쇠_시스템운영가이드_v1.3.pdf](문서/04_설계/고로쇠_시스템운영가이드_v1.3.pdf) |
| 변경 기록 | [CHANGELOG.md](CHANGELOG.md) |

참고 자료:

- UCI 데이터셋: https://archive.ics.uci.edu/dataset/447/condition+monitoring+of+hydraulic+systems (CC BY 4.0)
- 원 논문: Helwig, Pignanelli, Schütze, "Condition Monitoring of a Complex Hydraulic System Using Multivariate Statistics", I2MTC 2015, doi:10.1109/I2MTC.2015.7151267
- 포스코 광양 예지정비 (3연주 유압설비 이상감지): https://www.namdonews.com/news/articleView.html?idxno=925192
