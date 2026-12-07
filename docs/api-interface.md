# Gorosteel API 인터페이스 명세

담당: 임재홍 · 기준: `develop`의 백엔드 및 프론트엔드 코드(2026-12-02)

React가 발표 노트북의 FastAPI에 요청하는 주소와 JSON 형식을 정리한다. 시연 설비 ID는 `HYD-01`, 서버 기본 주소는 `http://localhost:8000`이다. 정비 이력은 SQLite 파일 `backend/data/gorosteel.db`에 저장한다. **현재 모델 결과 조회는 학습 모델의 추론이 아니라 UCI 실험 라벨을 전달한다.**

## 구현 상태

| 메서드와 경로 | 용도 | 상태 |
| --- | --- | --- |
| `GET /api/health` | 서버 연결 확인 | 구현됨 |
| `GET /api/components` | 네 부품의 등급 설명 | 구현됨 |
| `GET /api/cycles/{cycle}/diagnosis` | 1500번 사이클 진단 | 고정 예시만 구현됨 |
| `GET /api/rigs/{rig_id}/model-feed` | 2205개 UCI 사이클의 부품 상태 | 구현됨: 실험 라벨 기반 |
| `POST /api/maintenance-runs` | 정비 실행 기록 생성 | 구현됨 |
| `GET /api/maintenance-runs` | 정비 실행 기록 요약 목록 | 구현됨 |
| `GET /api/maintenance-runs/{id}` | 정비 실행 기록 상세와 메모 | 구현됨 |
| `PUT /api/maintenance-runs/{id}` | 정비 실행 기록 전체 갱신 | 구현됨 |
| `DELETE /api/maintenance-runs/{id}` | 정비 실행 기록과 메모 삭제 | 구현됨 |
| `POST /api/maintenance-runs/{id}/notes` | 정비 메모 추가 | 구현됨 |

프론트의 `VITE_API_BASE_URL=http://localhost:8000`은 정비 기록 API에, `VITE_SIMULATION_MODEL_ARTIFACT_URL=http://localhost:8000/api/rigs/HYD-01/model-feed`는 모델 결과 조회에 사용한다. 현재 프론트 코드에는 두 API의 호출부가 있다. 실제 화면 동작은 프론트·백엔드를 함께 실행해서 확인해야 한다. 서버는 `localhost`와 `127.0.0.1`의 `8443`, `5173` 포트에서 오는 요청을 허용한다.

## 공통 조회

- `GET /api/health` → `200`, `{"status":"ok"}`
- `GET /api/components` → `200`, 네 부품의 배열. 각 항목은 `key`, `name`, `label_column`, `unit`, `grades`를 가진다. `grades`의 각 항목은 `value`, `meaning`을 가진다. 예를 들어 `cooler`의 등급값은 `100`, `20`, `3`이다.

## 모델 결과 조회

```http
GET /api/rigs/HYD-01/model-feed
```

`200 OK` 응답 구조다. 아래 `cycles` 배열에는 실제 2205개 중 첫 사이클만 발췌했다.

```json
{
  "rigId": "HYD-01",
  "version": "uci-label-v0",
  "scoreDirection": "higher-is-more-anomalous",
  "cycles": [
    {
      "sourceCycle": 1,
      "components": {
        "cooler": {"predicted": "risk", "evidence": "UCI 실험 라벨 cooler_pct=3"},
        "valve": {"predicted": "normal", "evidence": "UCI 실험 라벨 valve_pct=100"},
        "pump": {"predicted": "normal", "evidence": "UCI 실험 라벨 pump_leak=0"},
        "accumulator": {"predicted": "normal", "evidence": "UCI 실험 라벨 accumulator_bar=130"}
      }
    }
  ]
}
```

`sourceCycle`은 화면의 1~2205번이며 CSV의 `cycle` 값 0~2204에 1을 더한 것이다. `predicted`는 `normal`(정상), `observe`(관찰), `caution`(주의), `risk`(위험) 중 하나다. `version=uci-label-v0`와 `evidence`는 실험 라벨 기반임을 표시한다. 현재 응답에는 예측 확률이 없다. `ml/models/uci-lda-health.json`이 있으면 건강 점수는 `reference.health`에, RUL은 구성품 바로 아래 `rulCycles`·`rulLowerCycles`·`rulMinutes`·`rulLowerMinutes`·`rulUnit`·`rulLimit`·`rulValidated`·`continuedOperationAllowed`에 들어간다(펌프·밸브만 `rulValidated: true`, 냉각기·축압기는 `false`이고 값 없음). 산출 방법은 `ml/experiments/round2/rul/README.md`.

| 오류 | 조건 | 응답 |
| --- | --- | --- |
| `404` | `HYD-01`이 아닌 설비 ID | `{"detail":"Rig not found"}` |
| `503` | UCI CSV를 읽을 수 없거나 데이터가 유효하지 않음 | `{"detail":"UCI model feed unavailable"}` |

## 정비 실행 기록

프론트는 `MaintenanceRun` 전체 객체를 JSON으로 보낸다. 서버는 전체 객체를 보관하고 목록용 필드를 따로 저장한다. 다음은 **서버가 받는 최소 예시**다. 실제 프론트 객체에는 `episodes`, `observations`, `alerts`, `repairs` 등 화면 복원에 필요한 데이터도 들어간다.

```http
POST /api/maintenance-runs
Content-Type: application/json
```

```json
{
  "id": "demo-run-1",
  "status": "RUNNING",
  "seed": 42,
  "startedAt": 1796200000000,
  "modelVersion": "uci-label-v0",
  "datasetVersion": "uci-hydraulic",
  "episodes": [],
  "observations": [],
  "events": [],
  "alerts": [],
  "repairs": [],
  "cleared": [],
  "inspectionResults": [],
  "nextInspection": 1
}
```

`id`, `status`는 비어 있지 않은 문자열, `seed`는 정수, `startedAt`은 0 이상의 Unix 밀리초 정수다. `finishedAt`, `modelVersion`은 생략하거나 `null`로 보낼 수 있다. 서버는 추가 필드의 내용을 개별 검증하지 않고 JSON 그대로 저장한다. 프론트 화면을 복원할 때는 프론트의 전체 `MaintenanceRun` 형식이 필요하다.

| 요청 | 성공 응답 | 주요 오류 |
| --- | --- | --- |
| `POST /api/maintenance-runs` + 전체 객체 | `201` + 요약 객체 | 중복 `id`는 `409`; 입력 오류는 `422` |
| `GET /api/maintenance-runs` | `200` + 요약 객체 배열, 최근 갱신순 | — |
| `GET /api/maintenance-runs/{id}` | `200` + 저장한 전체 객체와 `notes` 배열 | 없는 `id`는 `404` |
| `PUT /api/maintenance-runs/{id}` + 전체 객체 | `200` + 요약 객체 | 없는 `id`는 `404`; 경로·본문의 `id` 불일치는 `422` |
| `DELETE /api/maintenance-runs/{id}` | `204`, 본문 없음 | 없는 `id`도 `204` |

생성·수정 응답과 목록 항목의 요약 형식은 아래와 같다. 시간 필드는 Unix 밀리초다.

```json
{
  "id": "demo-run-1",
  "status": "RUNNING",
  "startedAt": 1796200000000,
  "finishedAt": null,
  "modelVersion": "uci-label-v0",
  "updatedAt": 1796200000123
}
```

상세 응답은 저장한 JSON의 최상위 필드를 돌려주고 `notes` 배열을 덧붙인다. `PUT`은 전체 객체를 덮어쓰지만 별도 테이블의 메모는 유지한다. `DELETE`는 연결된 메모도 삭제한다.

### 정비 메모

```http
POST /api/maintenance-runs/demo-run-1/notes
Content-Type: application/json
```

```json
{"alertId":"alert-1","result":"축압기 압력 점검"}
```

`alertId`, `result`는 비어 있지 않은 문자열이어야 한다. 성공 시 `201`과 다음 형식의 메모를 반환한다. 없는 실행 ID는 `404`, 입력 오류는 `422`다.

```json
{"alertId":"alert-1","result":"축압기 압력 점검","id":1,"runId":"demo-run-1","createdAt":1796200000456}
```

**프론트 확인 사항:** 백엔드의 별도 메모는 `notes[].createdAt`으로 반환된다. 현재 프론트의 화면용 메모는 `operatorNotes[].at` 형식을 사용한다. 별도 메모를 화면에 함께 보이려면 변환 규칙을 맞춰야 한다. 이 문서는 현재 응답 형식을 기록하며 해당 화면 동작이 완성됐다고 가정하지 않는다.

## 기존 1500번 진단 예시

`GET /api/cycles/1500/diagnosis`만 고정 응답을 준다. 1500번은 특별한 사이클이 아니라 예시이며 CSV의 `cycle=1499`에 해당한다. 2205개 사이클을 반환하는 모델 결과 조회 API와 별개의 기존 데모 경로다.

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

다른 양의 정수는 `404` (`{"detail":"Cycle not found"}`), 정수가 아니거나 1 미만이면 `422`다. 이 예시의 `severity`는 세 단계이며, 모델 결과 조회의 네 단계 `predicted`와 필드 구조도 다르다.

## 아직 구현하지 않은 초안

`GET /api/cycles`(사이클 목록), `GET /api/cycles/{cycle}/sensors`(센서 시계열), `GET /api/cycles/{cycle}/rul`(잔여 수명, 현재는 model-feed에 포함), `GET /api/cycles/{cycle}/pf`(P-F 시점, 현재는 정적 파일 `ml/experiments/round2/rul/results/pf_curves.json`), `GET /api/reports/fortnightly`(2주 리포트)는 현재 FastAPI에 없다. 모델 기반 점수·RUL·P-F는 분석팀의 산출 기준과 결과물이 정해진 뒤 명세하고 구현해야 한다.
