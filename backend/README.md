# 백엔드 (FastAPI)

학습된 모델로 부품 상태를 예측하고, 그 결과를 프론트엔드 대시보드에 API로 전달하는 서버입니다.

## 실행

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

- API 문서(자동 생성): http://localhost:8000/docs
- `localhost`와 `127.0.0.1`의 프론트 개발 포트 `8443`, `5173`을 CORS로 허용합니다.

### Docker로 실행 (프론트·백엔드 함께)

저장소 루트에서 실행합니다. 구성은 루트의 `compose.yaml`, 규격은 `docs/backend-docker-handoff.md`입니다.

```powershell
docker compose up --build -d      # 화면: http://localhost:5173/
docker compose ps                 # backend (healthy), frontend Up 확인
docker compose stop               # 종료 (정비 기록은 sqlite_data 볼륨에 남음)
```

- 브라우저의 `/api/...` 요청은 Vite가 `backend:8000`으로 전달합니다. 백엔드 포트는 호스트에 열지 않습니다.
- `data/processed/`와 `ml/models/`는 읽기 전용으로 연결되어, CSV·모델 파일을 바꾸면 `docker compose restart backend`만 하면 됩니다.
- `docker compose down -v`는 정비 기록 볼륨까지 지우므로 쓰지 않습니다.
- Windows에서 빌드가 `additional privileges requested`로 멈추면 Compose v5(buildx) 경로 처리 문제입니다. PowerShell에서 `$env:BUILDX_BAKE_ENTITLEMENTS_FS=0`을 먼저 실행하세요(영구 설정: `setx BUILDX_BAKE_ENTITLEMENTS_FS 0`).

### 2주 점검 리포트 메일 (12/8, WBS 4.2.7)

- `backend/env.example`을 `backend/.env`로 복사해 SMTP 계정과 수신자(팀원 주소만)를 채웁니다. `.env`는 Git에 올라가지 않고, Compose가 자동으로 읽습니다. Docker 없이 실행할 때는 같은 이름의 환경 변수를 설정합니다.
- 설정이 없으면 `POST /api/reports/send`가 `502`와 안내 문구를 돌려주고, 미리보기(`GET /api/reports/preview`)는 그대로 동작합니다. 시연은 미리보기 화면이 우선입니다.
- 형식은 `docs/api-interface.md`의 「2주 점검 리포트」 절, 열화 시나리오 API는 「열화 시나리오와 RUL」 절을 봅니다.
- 테스트: `cd backend` 후 `python -m unittest discover -s tests` (19개).

### D8 특징 CSV 적재 (12/7 결정)

- 기존 화면용 `uci-label-v0` 피드는 `data/processed/hyd_cycles.csv`를 계속 읽습니다. 모델 학습·추론용 `data/processed/hyd_cycles_v2.csv`는 별도로 검증해 SQLite에 적재합니다. 모델 8개와 `manifest.json`의 입력 순서가 전달되는 12/9 이후에만 모델 피드의 출처를 바꿉니다.
- FastAPI 시작 시 v2의 2,205행·415개 특징·라벨 5개를 확인하고 `backend/data/gorosteel.db`의 `cycle_feature_datasets`, `cycle_features`에 적재합니다. `cycle`은 DB에서 0~2204이며 화면의 `sourceCycle`은 1~2205입니다. 특징은 `feature_columns_json`의 순서와 같은 순서의 `features_json` 배열로 저장합니다.
- 기존 라벨 피드 CSV와 다르거나 값이 유효하지 않으면 적재하지 않고 경고를 기록합니다. 기존 화면 피드와 정비 이력 API는 그대로 동작합니다. v2 파일이 바뀌면 `docker compose restart backend`로 다시 검증·적재합니다. 같은 파일이면 중복 적재하지 않습니다.
- 수동 확인: `cd backend` 후 `python -m app.services.cycle_store`를 실행하면 적재 행 수, 특징 수, SHA-256, 변경 여부를 출력합니다. SQLite는 Docker에서 `sqlite_data` 볼륨에 보관합니다.

## 중간발표 화면 연동

### 정비 실행 기록

시작할 때 `backend/data/gorosteel.db`에 테이블이 생성됩니다. `MaintenanceRun` 객체 전체를 JSON으로 보관하며, 목록에 필요한 필드를 따로 저장합니다. 실행과 메모는 1:N 관계입니다.

| 메서드 | 경로 | 요청과 응답 |
| --- | --- | --- |
| POST | `/api/maintenance-runs` | `MaintenanceRun` 전체를 보내면 `201`과 요약을 반환합니다. 같은 ID는 `409`입니다. |
| GET | `/api/maintenance-runs` | 최근에 저장한 순서대로 요약을 반환합니다. |
| GET | `/api/maintenance-runs/{id}` | 보관된 원본 JSON과 `notes` 배열을 반환합니다. |
| PUT | `/api/maintenance-runs/{id}` | 같은 ID의 `MaintenanceRun` 전체로 덮어쓰고 요약을 반환합니다. |
| DELETE | `/api/maintenance-runs/{id}` | 실행과 연결된 메모를 삭제하고 `204`를 반환합니다. |
| POST | `/api/maintenance-runs/{id}/notes` | `{ "alertId": "…", "result": "…" }`를 보내면 `201`과 저장된 메모를 반환합니다. |

없는 ID를 조회·수정하거나 메모를 추가하면 `404`를 반환합니다. 삭제는 해당 ID가 이미 없어도 `204`를 반환합니다. 실행을 저장할 때 `id`, `status`, `seed`, `startedAt`은 필수이며 `finishedAt`, `modelVersion`은 생략할 수 있습니다. 시간 필드는 Unix 밀리초입니다. 프론트는 실행 시작 시 POST, 진행 중 PUT, 이력 화면에서 GET을 호출하고 서버 연결 실패 시 브라우저 저장을 사용합니다.

### 모델 결과 조회

프론트 로컬 환경 설정에 다음 주소를 지정하면 현재 검사 함수가 받는 JSON을 불러옵니다.

```dotenv
VITE_SIMULATION_MODEL_ARTIFACT_URL=http://localhost:8000/api/rigs/HYD-01/model-feed
```

`uci-label-v0`는 화면 연동용 UCI 실험 라벨입니다. `sourceCycle`은 CSV `cycle`에 1을 더한 1~2205이며, 구성품의 `predicted`와 `evidence`를 반환합니다. 실제 모델 점수와 RUL은 모델팀 결과가 준비되면 추가합니다.

#### LDA 판정·건강지수 참고 자료

ML팀의 센서 기반 추론 결과를 `ml/models/uci-lda-health.json`에 UTF-8 JSON으로 저장합니다. 아래는 형식 확인용 예시입니다.

```json
{
  "rigId": "HYD-01",
  "version": "lda-hi-v1",
  "cycles": [
    {
      "sourceCycle": 812,
      "components": {
        "pump": { "predicted": "caution", "health": 0.62, "evidence": "판정에 기여한 센서 특징 설명" }
      }
    }
  ]
}
```

구성품 키는 `cooler`, `valve`, `pump`, `accumulator`입니다. `predicted`에는 지원되는 실험 등급에 대응하는 `normal`, `observe`, `caution`, `risk`를, `health`에는 0~1 사이의 모델 추정값을 사용합니다. `evidence`는 선택 항목이며 누락된 원본 Cycle과 구성품은 화면에서 미확보로 표시됩니다.

기존 모델 API는 해당 결과를 구성품의 `reference`와 응답의 `referenceVersion`에 추가합니다. 운전 및 복구 판정은 기존의 `predicted`를 사용합니다. 파일이 없거나 유효하지 않으면 기존 응답을 제공합니다. 모델 산출물을 교체할 때는 버전도 변경하고 프런트엔드를 새로고침한 뒤 새 운전을 시작합니다. 저장된 실행은 이미 기록한 관측값과 참고 모델 버전을 유지합니다.

원본 파형을 `data/raw/`에 내려받고 저장소 루트에서 `python ml/experiments/soa/export_lda_health.py`를 실행하면 특징 v2와 순서 블록 5겹 평가로 참고 결과 파일을 만들 수 있습니다. 각 원본 Cycle은 자신이 속한 블록을 제외하고 학습한 모델로 예측합니다. 참고 모델 버전이 없던 기존 기록은 같은 원본 Cycle의 결과를 **사후 산출**로 표시합니다.

선택 필드인 RUL 값(`rulCycles`, `rulLowerCycles`, `rulMinutes`, `rulLowerMinutes`, `rulUnit`, `rulLimit`, `rulValidated`, `continuedOperationAllowed`)이 있으면 `reference` 안이 아니라 구성품 바로 아래로 옮겨 응답합니다(프론트엔드가 읽는 위치). 값이 잘못되면 참고 파일 전체를 무시합니다. 만드는 방법은 `ml/experiments/round2/rul/README.md`를 봅니다.

선택 필드인 `explanation`은 알림 상세의 센서 기여도 그래프에 사용합니다. `lda`는 선택 등급과 차순위 등급의 점수 차이, `health`는 회귀 모델 출력의 변화를 나타냅니다. 각각 모델 기준값, 센서 반영 후 값, 주요 센서별 기여도와 기타 센서 합계를 포함합니다.

## 지금 만들어진 것

| 파일 | 내용 |
| --- | --- |
| `app/main.py` | 서버 진입점, CORS 설정, `GET /api/health` |
| `app/config.py` | 데이터·모델 경로 (`data/processed/`, `ml/models/`) |
| `app/routers/components.py` | `GET /api/components`: 4부품의 이름, 라벨 컬럼, 등급 정의 |
| `app/schemas/component.py` | 위 응답 형식 (Pydantic) |
| `app/routers/cycles.py` | `GET /api/cycles/{cycle}/diagnosis`: 1500번 진단 예시 |
| `app/services/model_store.py` | `load_model(key)`: `ml/models/{key}.joblib`을 읽음. 파일이 없으면 None |

## 할 일

1. **API 명세 확정**: 아래 초안을 프론트엔드·ML 담당과 맞춰서 확정합니다.
2. **진단 API**: 모델로 4부품 상태를 예측해 돌려줍니다.
3. **점검 우선순위 API**: 부품별 예측 결과로 점검 순서를 매깁니다. 계산 방식은 팀이 정해야 합니다 (예: 고장 직전 등급 확률 × 부품 중요도).
4. **데이터 제공 API** (필요하면): 대시보드에서 보여 줄 사이클 목록이나 센서 값을 제공합니다.
5. **오류 처리**: 모델 파일이 없을 때나 사이클 번호가 범위 밖일 때 알기 쉬운 메시지를 돌려줍니다.

## API 초안 (팀 합의 필요)

실제 현장처럼 실시간 센서가 들어오지 않습니다. 그래서 데모에서는 **데이터셋의 사이클 하나를 골라 "지금 들어온 측정값"으로 보고 진단하는 방식**을 제안합니다.

| 메서드 | 경로 | 내용 | 상태 |
| --- | --- | --- | --- |
| GET | `/api/health` | 서버 상태 | 완료 |
| GET | `/api/components` | 부품별 등급 정의 | 완료 |
| GET | `/api/cycles` | 고를 수 있는 사이클 번호 목록 (안정 구간만 등) | 초안 |
| GET | `/api/cycles/{cycle}/diagnosis` | 해당 사이클의 4부품 상태와 점검 순서 | 1500번 예시 응답 구현 |
| GET | `/api/cycles/{cycle}/priority` | 해당 사이클의 부품별 점검 우선순위 | 초안 |

프런트 연동용 요청은 `GET /api/cycles/1500/diagnosis`다. `uci_label`은 UCI 실험에 기록된 등급을 뜻한다. 화면의 1500번은 CSV의 `cycle=1499`에 해당한다. 다른 양의 정수는 `404`, 정수가 아니거나 1 미만이면 `422`를 반환한다. SQLite 조회와 모델 추론은 후속 작업이다.

```json
{
  "rig_id": "HYD-01",
  "cycle": 1500,
  "source": "uci_label",
  "components": [
    {"key": "cooler", "value": 100, "severity": "normal"},
    {"key": "valve", "value": 100, "severity": "normal"},
    {"key": "pump", "value": 0, "severity": "normal"},
    {"key": "accumulator", "value": 90, "severity": "risk"}
  ],
  "inspection_priority": ["accumulator"]
}
```

## ML 담당과의 약속

- 모델 파일: `ml/models/{key}.joblib` (`key` = `cooler`, `valve`, `pump`, `accumulator`)
- 입력: `data/processed/hyd_cycles.csv`에서 라벨 5개 컬럼을 뺀 특징 컬럼입니다. ML 담당이 학습에 쓴 컬럼 목록을 모델과 함께 저장하기로 맞추면 안전합니다 (예: scikit-learn Pipeline으로 저장).
- 데이터 함정(PS4 결측, FS1 포화 등)은 루트 [README](../README.md) 4절을 참고합니다.
