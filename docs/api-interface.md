# Gorosteel API 인터페이스 명세

담당: 임재홍 · 기준: `develop`의 백엔드 및 프론트엔드 코드(2026-12-07)

React가 발표 노트북의 FastAPI에 요청하는 주소와 JSON 형식을 정리한다. 시연 설비 ID는 `HYD-01`이다. Docker Compose에서는 브라우저가 `http://localhost:5173/api/...`로 요청하고 프론트 프록시가 내부 FastAPI `backend:8000`으로 전달한다. 정비 이력은 SQLite 파일 `backend/data/gorosteel.db`에 저장한다. **현재 모델 결과 조회는 학습 모델의 추론이 아니라 UCI 실험 라벨을 전달한다.**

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

Compose에서는 `VITE_API_BASE_URL=/api`, `VITE_SIMULATION_MODEL_ARTIFACT_URL=/api/rigs/HYD-01/model-feed`를 사용한다. 프론트 코드는 첫 값을 `/api/maintenance-runs` 요청의 기준으로, 둘째 값을 모델 결과 조회 주소로 사용한다. Docker 없이 각각 실행할 때만 `http://localhost:8000` 직접 호출 설정을 쓴다. 실제 화면 동작은 프론트·백엔드를 함께 실행해서 확인해야 한다.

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

## D8 다음 작업: 진단·우선순위·이력 API 합의 초안 (2026-12-07)

**상태: 팀 검토용 제안. 아래 새 경로는 아직 구현되지 않았고 박진규·김주형의 동의를 받지 않았다.** 기존 `model-feed`와 정비 이력 API는 위의 구현 상태를 따른다. 새 경로도 모두 `/api`로 시작한다. Docker Compose 화면 주소 `http://localhost:5173`에서 상대 경로 `/api/...`를 호출하면 Vite 프록시가 백엔드로 전달한다. 화면 코드의 실제 환경 변수 변경은 박진규와 합의한 뒤 진행한다.

| 화면에서 필요한 일 | 제안 요청 | 상태 |
| --- | --- | --- |
| 선택한 UCI 사이클의 네 부품 진단 보기 | `GET /api/rigs/{rig_id}/diagnoses/{source_cycle}` | 제안, 미구현 |
| 같은 사이클의 점검 순서와 이유 보기 | `GET /api/rigs/{rig_id}/priorities/{source_cycle}` | 제안, 우선순위 정책 대기 |
| 시뮬레이션 정비 실행 목록·상세 보기 | 기존 `GET /api/maintenance-runs`, `GET /api/maintenance-runs/{id}` | 구현됨 |

### 1. 사이클 진단: 화면 담당 검토용

```http
GET /api/rigs/HYD-01/diagnoses/1
```

아래 값은 현재 `model-feed`의 첫 사이클 UCI **실험 라벨**을 한 건으로 보여주는 응답 예시다. 모델 예측값으로 해석하지 않는다.

```json
{
  "rigId": "HYD-01",
  "sourceCycle": 1,
  "source": "uci_label",
  "version": "uci-label-v0",
  "components": {
    "cooler": {"predicted": "risk", "evidence": "UCI 실험 라벨 cooler_pct=3"},
    "valve": {"predicted": "normal", "evidence": "UCI 실험 라벨 valve_pct=100"},
    "pump": {"predicted": "normal", "evidence": "UCI 실험 라벨 pump_leak=0"},
    "accumulator": {"predicted": "normal", "evidence": "UCI 실험 라벨 accumulator_bar=130"}
  }
}
```

`sourceCycle`은 화면 기준 1~2205, v2 CSV의 `cycle`은 0~2204이므로 `sourceCycle = cycle + 1`이다. PR #28의 SQLite 적재도 같은 `cycle` 키를 사용한다. `components`의 키와 `predicted` 값은 기존 모델 피드와 같다. 실제 모델 산출물이 검증되면 `source`를 `model_prediction`으로 구분하고 모델 버전을 `version`에 넣는다. `score`, `health`, `confidence`, `rulCycles` 등은 **정의·검증된 값이 있을 때만** 각 부품에 추가한다. 이 예시에는 값이 없어 넣지 않았다.

제안 오류: 설비 ID가 없으면 `404 {"detail":"Rig not found"}`, 사이클이 범위 밖이면 `404 {"detail":"Cycle not found"}`, `abc`나 0처럼 형식·범위가 틀리면 `422`. 데이터 자체를 읽을 수 없으면 `503`. 박진규에게는 새 단건 조회가 필요한지, 기존 전체 `model-feed`에서 `sourceCycle`을 고르는 것으로 충분한지 먼저 확인한다.

### 2. 점검 우선순위: 모델 담당 검토용

```http
GET /api/rigs/HYD-01/priorities/1
```

우선순위는 현재 프론트의 `rankMaintenance()`가 정비 경보의 긴급도, 보수적 조치 시한, 임시 경제적 중요도, 지속 기간 등을 사용해 계산한다. 백엔드는 아직 이 정책을 구현하지 않았다. **김주형이 계산 기준과 버전을 확정하기 전에는 서버가 임의의 순위·RUL을 만들지 않는다.** 따라서 다음은 정책이 준비된 뒤 사용할 *형식 예시*이며, 수치나 순위가 실제 판정이라는 뜻은 아니다.

```json
{
  "rigId": "HYD-01",
  "sourceCycle": 1,
  "policyVersion": "<합의 후 확정>",
  "items": [
    {
      "rank": 1,
      "component": "cooler",
      "severity": "risk",
      "reason": "<합의된 우선순위 근거>",
      "action": "냉각 팬 및 열교환기 확인"
    }
  ]
}
```

`rank`는 1이 최우선이며, 동순위 허용 여부도 합의한다. 정책·필수 모델 결과가 없으면 `503 {"detail":"Priority policy unavailable"}`을 제안한다. 이때 화면은 기존 로컬 정렬을 쓰되 **서버 확정 순위로 표시하지 않는 방식**을 박진규와 맞춘다. `rulCycles`와 분 단위 RUL은 서로 다른 값이다. 현재 화면의 운전 유지 판단은 `rulValidated=true`, `rulUnit="virtual-minutes"`, `rulLimit="risk-entry"`, 보수적 하한 등 조건을 요구하므로, 이 조건을 충족하지 않은 RUL은 응답·정비 판단에 사용하지 않는다.

### 3. 이력: 이미 있는 API와 추가 범위

현재 서버가 저장하는 것은 **시뮬레이션 정비 실행 이력**이다. 예를 들어 `GET /api/maintenance-runs`는 실행 요약 배열을, `GET /api/maintenance-runs/demo-run-1`은 저장된 실행 전체와 `notes`를 준다. 위의 「정비 실행 기록」 절에 요청·응답과 오류가 적혀 있다. `GET /api/rigs/{rig_id}/diagnoses/{source_cycle}`는 한 사이클을 조회하는 제안으로, **진단 실행 이력을 저장·조회하는 기능은 아니다.** 실제 모델 추론 시각별 이력까지 요구한다면 실행 ID, 모델 버전, 저장 시점과 새 저장소·경로를 별도로 정해야 한다.

### 합의해야 확정할 항목

| 담당 | 확인할 질문 | 현재 제안 |
| --- | --- | --- |
| 박진규 (화면) | 단건 진단 API가 필요한가, 전체 `model-feed`만으로 충분한가? 우선순위 화면에 `rank`·`reason`·`action` 외 필요한 필드는? 서버 우선순위가 없을 때 화면 표시는? | 기존 `model-feed` 형식과 부품 키 유지, `/api` 상대 경로 사용 |
| 김주형 (우선순위·RUL) | 순위 산식·동순위·정상 부품 제외 기준·정책 버전은? RUL의 단위·목표 사건·검증 여부·하한은? 축압기 목표 미달 시 표시는? | 근거 없으면 순위·RUL 미제공 |
| PM·박진규 (이력 범위) | 「이력」이 기존 정비 실행 목록·상세를 뜻하는가, 모델 진단 실행 이력 저장도 필요한가? | 기존 정비 이력 API 재사용 |

합의가 끝나면 이 절의 제안 표기를 확정으로 바꾸고, 합의 날짜·담당자·결정된 JSON 예시를 기록한 뒤 FastAPI 구현에 착수한다.
