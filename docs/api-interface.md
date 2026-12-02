# Gorosteel API 인터페이스 명세 초안

담당: 임재홍. React 화면과 FastAPI가 유압 실험 데이터를 주고받는 형식을 정의한다. 시연은 발표 노트북에서 실행하며, UCI 사이클을 원본 순서대로 재생한다. SQLite는 데이터 연동 단계에서 사용한다.

## API 목록

| 메서드와 경로 | 화면에서 사용하는 데이터 | 범위 |
| --- | --- | --- |
| `GET /api/health` | API 서버 상태 | 기존 |
| `GET /api/components` | 냉각기·밸브·펌프·축압기의 이름, 단위, 등급 설명 | 기존 |
| `GET /api/cycles` | 선택 가능한 사이클 번호 | 후속 초안 |
| `GET /api/cycles/{cycle}/diagnosis` | 부품별 상태와 점검 순서 | 1차 연동 |
| `GET /api/cycles/{cycle}/sensors` | 센서 코드, 단위, 사이클 내 시간별 값 | 후속 초안 |
| `GET /api/cycles/{cycle}/rul` | 부품별 잔여 수명 추정 | 후속 초안 |
| `GET /api/cycles/{cycle}/pf` | 이상 감지(P)와 기능 고장(F) 시점 | 후속 초안 |
| `GET /api/reports/fortnightly` | 2주 집계 기간, 이상 건수, 점검 우선 항목 | 후속 초안 |

## 1차 연동 — 사이클 진단

프론트는 사용자가 선택한 사이클 번호를 경로의 `{cycle}`에 넣어 요청한다. 요청 본문은 비워 둔다. 화면 번호는 1부터 시작하며, 아래 예시의 1500번은 `data/processed/hyd_cycles.csv`의 `cycle=1499`와 같다.

```http
GET /api/cycles/1500/diagnosis
```

응답 `200 OK`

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

| 필드 | 자료형 | 의미 |
| --- | --- | --- |
| `rig_id` | 문자열 | 시연용 가상 설비 ID |
| `cycle` | 정수 | 화면 사이클 번호 |
| `source` | 문자열 | 1차 연동에서는 `uci_label`로 실험 상태 등급을 표시한다. 모델 응답에 사용할 `model_prediction`은 후속 초안이다. |
| `components` | 객체 배열 | 4개 부품의 진단 상태 |
| `components[].key` | 문자열 | 기존 부품 목록 API와 같은 부품 코드 |
| `components[].value` | 정수 | 실험 등급값. 단위와 등급 설명은 부품 목록 API에서 가져온다. |
| `components[].severity` | 문자열 | `normal`(정상), `caution`(주의), `risk`(위험) |
| `inspection_priority` | 문자열 배열 | 점검 후보의 부품 코드를 우선순위순으로 담는다. 후보가 없으면 `[]`다. |

| 응답 | 조건 | 예시 |
| --- | --- | --- |
| `404` | 유효한 번호에 해당하는 진단이 없을 때. 1차 연동은 1500번 예시만 제공한다. | `800` → `{"detail":"Cycle not found"}` |
| `422` | 번호가 정수로 해석되지 않거나 1 미만일 때 | `abc`, `0` → FastAPI 입력 검증 오류 |

## 후속 반환값 예시

| 기능 | 반환값 예시 | 합의할 기준 |
| --- | --- | --- |
| RUL | 부품별 항목 `{"key":"accumulator","status":"unavailable","value":null,"unit":null}` | 산출 가능한 조건과 단위 |
| P-F | 부품별 항목 `{"key":"accumulator","p_cycle":null,"f_cycle":null}` | 이상 감지 기준, 기능 고장 기준, 실험과 시뮬레이션의 구분 |
| 2주 리포트 | `{"status":"unavailable","period_start":null,"period_end":null,"anomaly_count":null,"inspection_priority":[]}` | 집계의 시작·종료 기준과 이상 건수 계산 방식 |

산출하거나 확인할 근거가 없는 값은 `null`로 표현한다. UCI 실험의 상태 라벨은 시험 당시의 등급이다. 잔여 수명과 P-F 시점은 분석 기준과 데이터 출처를 합의한 뒤 채운다.

## 팀 검토 항목

- 프론트 담당은 진단 카드와 점검 목록에 필요한 필드, 오류 표시, 건강지수 필요 여부를 확인한다.
- 분석 담당은 부품별 위험도, 동일 위험도에서의 점검 순서, RUL·P-F·리포트 산출 기준을 확인한다.
- 백엔드 담당은 합의한 첫 응답 형식과 오류 동작을 `feature/backend-api`에 반영한다.
