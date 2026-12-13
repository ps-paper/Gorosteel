# 백엔드 (FastAPI)

모델 결과 파일을 읽어 부품 판정·건강 지수·남은 수명을 화면에 전달하고, 정비 기록·진단 이력·2주 점검 리포트를 저장·발송하는 서버입니다. 전체 실행 방법과 환경 설정은 [루트 README](../README.md) 1~3절을 먼저 봅니다.

## 실행 (Docker 없이)

Python 3.10을 권장합니다(고정한 numpy 2.2.6 때문에 3.10~3.13만 가능).

```bash
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1   |   macOS·Linux·Git Bash: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000                  # 메일 설정까지 읽으려면 --env-file .env 추가
```

- API 문서(자동 생성, 직접 호출 가능): http://localhost:8000/docs
- 상태 확인: http://localhost:8000/api/health → `"status":"ok"`, `modelVersion`, DB·모델 피드 상태, `handoff.matchesFeed`
- CORS는 프론트 개발 포트 `8443`, `5173`(localhost, 127.0.0.1)만 허용합니다.
- Docker로 실행할 때는 저장소 루트에서 `docker compose up --build -d`. 백엔드 포트는 밖에 열지 않고, 화면(5173)의 `/api`를 거쳐 접근합니다.

## 무엇을 읽고 쓰나

| 대상 | 경로 | 비고 |
| --- | --- | --- |
| 화면 결과 파일 (모델 판정·건강 지수·RUL·P-F) | `ml/models/uci-lda-health.json` | 재학습 파이프라인이 만듦. 파일이 바뀌면 자동으로 다시 읽음 |
| 인계 모델 8개 + manifest | `ml/models/handoff/` | `/api/health`에서 결과 파일과 같은 버전인지 확인 |
| 사이클 데이터 | `data/processed/hyd_cycles.csv`, `hyd_cycles_v2.csv`(특징 415개) | 시작할 때 검증 후 SQLite에 적재 |
| 정비 기록·진단 이력·리포트 이력 | `backend/data/gorosteel.db` (SQLite) | Docker에서는 `sqlite_data` 볼륨에 보관 |

## API 요약

모든 경로는 `/api`로 시작합니다. 요청·응답 형식은 [docs/api-interface.md](../docs/api-interface.md)와 `/docs`에 있습니다.

| 메서드 | 경로 | 용도 |
| --- | --- | --- |
| GET | `/api/health` | 서버·DB·모델 피드 상태, 모델 버전 |
| GET | `/api/models` | 모델 정보 |
| GET | `/api/components` | 4개 부품 정의 |
| GET | `/api/rigs/{rig_id}/model-feed` | 화면용 모델 판정 결과 (2,205 사이클) |
| GET | `/api/rigs/{rig_id}/pf-curves` | 부품별 P-F 곡선 |
| GET | `/api/scenarios`, `/api/scenarios/{id}/rul` | 열화 시나리오와 남은 수명 |
| GET | `/api/diagnoses` | 진단 결과 이력 |
| GET | `/api/cycles`, `/api/cycles/{cycle}/diagnosis` | 사이클 목록, 한 사이클의 4부품 진단 (예시 API, CHANGELOG의 Deprecated 참고) |
| POST·GET·PUT·DELETE | `/api/maintenance-runs`, `/api/maintenance-runs/{id}` | 가상 운전(정비 실행) 기록 |
| POST | `/api/maintenance-runs/{id}/notes` | 점검 메모 |
| GET·POST | `/api/reports/preview` | 2주 점검 리포트 미리보기 |
| POST | `/api/reports/send` | 리포트 메일 발송 (메일 설정이 없으면 502와 안내 문구) |
| GET | `/api/reports` | 리포트 발송 이력 |
| GET | `/metrics` | Prometheus 지표 (`/api` 밖) |

## 설정

`backend/env.example`을 `backend/.env`로 복사해 채웁니다. 변수 설명은 [루트 README 3절](../README.md#3-환경-설정)에 있습니다. `.env`는 Git에 올라가지 않으며, 비밀번호는 이 파일에만 씁니다.

## 폴더

```
backend/
├─ app/
│  ├─ main.py          앱 생성, 라우터 연결, /api/health, /metrics, 요청 로그
│  ├─ config.py        경로·CORS·환경 변수
│  ├─ metrics.py       Prometheus 지표 (D18)
│  ├─ routers/         API 경로 (위 표)
│  ├─ schemas/         요청·응답 형식 (Pydantic)
│  └─ services/        모델 결과 읽기(model_feed), 사이클 적재(cycle_store), 시나리오·RUL, 리포트·메일(report)
├─ tests/              unittest 66개
├─ scripts/            measure_response.py (응답 시간 측정)
├─ Dockerfile          개발용 이미지 (Python 3.10)
├─ requirements.txt    고정 버전
└─ env.example         .env 예시
```

## 시험

```bash
cd backend
python -m unittest discover -s tests          # 66개
```

CI가 PR마다 Python 3.10에서 같은 시험을 돌립니다. 응답 시간 측정(목표 2초 이내): `python scripts/measure_response.py --base http://127.0.0.1:8000`.
