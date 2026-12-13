# 프론트엔드 (React 대시보드)

가상 유압 설비를 운전하며 4개 부품의 모델 판정, 점검 순위, 남은 수명, 정기점검·예비품을 보여 주는 화면입니다. 전체 실행 방법과 환경 설정은 [루트 README](../README.md) 1~3절을 먼저 봅니다.

기술: Node.js 22, React 19, TypeScript 5, Vite 8, three.js, React Router. 패키지 버전은 `package-lock.json`으로 고정합니다(`npm ci`).

## 실행

가장 쉬운 방법은 저장소 루트에서 `docker compose up --build -d` 후 http://localhost:5173 을 여는 것입니다(백엔드 포함).

Docker 없이 개발할 때는 백엔드를 먼저 8000번 포트로 띄운 뒤(루트 README 2절):

```bash
cd frontend
npm ci                          # 처음 한 번 (package-lock.json 그대로 설치)
cp .env.example .env.local      # 처음 한 번 (PowerShell: Copy-Item .env.example .env.local)
npm run dev                     # http://localhost:8443
```

- 개발 서버는 `/api` 요청을 `API_PROXY_TARGET`(기본 `http://127.0.0.1:8000`)으로 넘깁니다. 포트는 `PORT` 환경 변수로 바꿉니다(기본 8443).
- `.env.local`의 `VITE_API_BASE_URL=/api`, `VITE_SIMULATION_MODEL_ARTIFACT_URL=/api/rigs/HYD-01/model-feed`가 기본값입니다. 백엔드 없이 띄우면 내장 UCI 라벨로 운전하고 기록은 브라우저에만 저장합니다.
- 배포용 빌드: `npm run build` → `dist/` (Render 배포판은 이 결과를 백엔드가 함께 제공, `deploy/Dockerfile`)
- 알림 분석 화면이 저장소 루트의 `가설검증/results/`를 읽으므로, Docker 빌드 컨텍스트는 저장소 루트입니다.
- 3D 질감 이미지(`public/assets/`)는 Git LFS 파일입니다. 바닥이 검게 보이면 `git lfs pull`.

## 시험

```bash
node --test scripts/*.test.mjs  # 113개 (시뮬레이션·정기점검·예비품·리포트·화면 순서 등)
npx tsc -b                      # 타입 검사
npm run build                   # 빌드 확인
```

## 화면과 주요 파일

| 경로 | 화면 | 주요 파일 |
| --- | --- | --- |
| `/` | 대시보드: 3D 설비, 운전 시작·배속, 부품 카드, 점검 순위 | `App.tsx`, `DashboardOverview.tsx`, `MaintenanceConsole.tsx`, `FactoryViewport.tsx` |
| `/equipment/:componentId` | 부품 상세: 판정 근거, P-F 곡선·남은 수명, 정비 기록 | `ComponentDetail.tsx`, `PfEvidence.tsx`, `MaintenanceReport.tsx` |
| `/sensors` | 센서 시계열, 정비 전후 비교 | `SensorChart.tsx` |
| `/alerts` | 알림 센터: 점검 요청, 현장 점검, 부품 대기 | `App.tsx`, `AlertRigAnalysis.tsx` |
| `/report` | 2주 리포트·예비품 재고·발주 | `InspectionReportPage.tsx`, `inspection-report.ts`, `spare-summary.ts` |
| `/rig`, `/rig/:rigId` | HYD-01 전체 3D 보기 | `RigMonitor.tsx`, `RigViewport.tsx`, `rig-model.ts` |
| `/source` | UCI 원본 사이클 탐색 | `App.tsx` |

| 파일 | 역할 |
| --- | --- |
| `maintenance-simulation.ts`, `maintenance-dataset.ts` | 가상 운전 엔진: 고장 계획, 사이클별 원본 선택, 정기점검 |
| `use-maintenance.ts`, `maintenance-monitoring.ts` | 화면 전체가 공유하는 운전 컨트롤러 하나 |
| `api-client.ts`, `maintenance-api.ts`, `maintenance-sync.ts`, `report-api.ts` | 백엔드 호출, 서버 저장·재연결 |
| `model-feed-service.ts`, `simulation-model-feed.ts` | 모델 결과(피드) 불러오기·검증 |
| `spare-parts.ts`, `spare-parts-virtual.json` | 예비품 규칙·가상 재고 |

3D 설비의 내부 형상과 구성품 ID는 설명을 위한 개념 모델이며 제조사 CAD가 아닙니다.

## 데이터와 모델

**실험 데이터**는 Helwig, Pignanelli, Schütze의 [Condition Monitoring of Hydraulic Systems](https://doi.org/10.24432/C5CW21) (UCI Machine Learning Repository, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))에서 가져왔습니다. UCI 원본 분석에서는 전체 2,205개 Cycle을 원본 순서로 재생합니다. 이 화면에서 원본 Cycle을 바꿔도 가상 운전은 이어집니다. 상세 파형은 기존 4개 원본 Cycle에서 볼 수 있습니다.

**경보 이력**은 예방정비 실행별로 기록합니다. 일반 원본 재생에서는 상태 분포를 확인할 수 있습니다. 운전 중 알림센터를 열어도 현재 실행을 유지하며, 새로고침 후에는 기존 실행을 일시정지 지점에서 확인할 수 있습니다.

**구성품별 센서 변화 추이**는 원본 Cycle별 60초 샘플에서 계산한 평균과 압력의 모집단 표준편차를 사용합니다. 재생과 60초 표본 파형에 사용하던 집계값은 유지하며, 진단 지표를 재생 파일의 `features`에 저장합니다.

**운전 판정 출처**는 실행을 시작할 때 고정합니다. 기본은 백엔드 모델 피드(`lda-hi-v2-block5-rul-v2`: LDA 판정 + 건강 지수 + RUL)이고, 피드를 불러오지 못하면 내장 UCI 실험 라벨로 운전합니다.

팀 모델 출력을 연결할 때는 현재 원본 Cycle의 센서 기반 결과만 전달합니다. 모델 점수와 임계값은 값이 클수록 이상도가 높도록 같은 방향과 스케일을 사용합니다.

**가상 운전 시간**: 1 Cycle = 가상 1일(하루 1회 측정 가정, D13)이고 한 운전은 90일입니다. UCI 원본 측정 구간은 60초입니다. 재생 속도는 X1~X4(기본 X4)입니다.

UCI 안정 표본 1,449개와 상태 조합 144개를 사용합니다. 한 Cycle의 센서값은 같은 원본 행에서 가져옵니다. 검증 가능한 정비 경로 안에서 1~4개 구성품을 선택하는 시연용 확률은 각각 15%, 35%, 35%, 15%입니다. 구성품별 독립 열화는 실행당 최대 한 번입니다.

14일(14 Cycle, 1 Cycle = 가상 1일)마다 자동 정기점검을 하고 전후 표본을 같은 가상 시각의 별도 스냅샷으로 저장합니다. 정기점검은 실제(실험) 상태를 기준으로 구성품마다 다르게 처리합니다(12/8 결정).

- 주의·위험: `spare-parts-virtual.json` 규칙의 예비품이 재고에 있으면 사용해 정상으로 복구합니다. 없으면 고치지 않고 발주(필요 수량 + 보충 1개, 납기 = 품목 리드타임)를 등록한 뒤 해당 경보를 **부품 대기**로 둡니다. 부품 대기 중에는 열화와 이력 RUL(D14)이 계속 진행되고, 입고 전에는 수동 정비를 시작할 수 없습니다. 입고되면 수동 정비나 다음 정기점검으로 정비합니다.
- 관찰: 경보나 모델 주의·위험 판정이 없으면 고치지 않고 그대로 둡니다(감시 강화).
- 정상: 고칠 것이 없으므로 남아 있던 경보나 모델 판정은 오경보로 해소합니다.

재고는 운전 시작 시 시나리오(짝수 시드 사전 확보 1세트, 홀수 시드 0개)에서 수동 정비·정기점검 사용량을 빼고 입고된 발주를 더해 계산합니다. 운전 중에는 "설비 이상 알림" 패널 맨 위에 이 실행의 재고 조건(사전 확보 1세트 / 초기 재고 0), 지금 부품을 기다리는 구성품과 입고까지 남은 일수, 누적 대기 건수·일수를 항상 표시하고, 알림 행에도 "부품 대기 (N일 후 입고)"를 붙입니다. 운전 기록의 "부품 대기"에는 건수·누적 일수·대기 중 위험 진입을 표시합니다. 즉시 예방점검은 작업자가 알림센터에서 처리합니다.

복구 확인은 복구한 구성품이 실험상 정상인 표본을 쓰고, 모델이 정상으로 판정하는 표본을 우선 고릅니다. 다른 구성품에 남은 이상 때문에 모델 판정이 흔들릴 수 있어(센서 간 영향), 모델이 관찰로 판정하면 추적 관찰 메모와 함께, 판정 보류(D12)이면 실험 상태 기준으로 복구를 인정합니다. 그 밖의 이상 판정이면 해당 Cycle을 유지하며 추가 확인과 재시도를 안내합니다.

실행의 시간 기준, 시드, 관측 및 복구 원본 ID, 모델 출력, 경보와 정비 기록은 브라우저에 저장합니다. 과거 기록은 실행 당시의 Cycle당 가상 시간으로 조회할 수 있습니다.

상세 파형 표본을 다시 만들려면 [UCI 원본 ZIP](https://archive.ics.uci.edu/static/public/447/condition+monitoring+of+hydraulic+systems.zip)을 받은 뒤 `python scripts/prepare_uci.py <원본 ZIP 경로>`를 실행하세요.

전체 재생 파일은 같은 ZIP으로 `python scripts/prepare_uci_replay.py <원본 ZIP 경로>`를 실행해 생성할 수 있습니다. 프런트엔드는 번들에 포함된 이 파일로 재생하며 cycles API 호출이 필요하지 않습니다.

### 예방정비 시뮬레이션 팀 모델 연동

팀이 검증한 Cycle별 모델 출력 JSON을 정적 자산으로 제공할 수 있습니다. 배포 시 `VITE_SIMULATION_MODEL_ARTIFACT_URL`에 해당 URL을 지정합니다. 서로 다른 출력 파일에는 서로 다른 `version`을 사용합니다. 실행 중 조회는 현재 원본 Cycle에 해당하는 레코드 하나로 제한합니다.

| 필드 | 형식 |
| --- | --- |
| `rigId`, `version` | `HYD-01`, 팀 모델과 출력 파일을 식별하는 버전 문자열 |
| `scoreDirection` | `higher-is-more-anomalous` |
| `cycles[]` | `sourceCycle`(1~2205 정수) 및 `components` |
| `components` | `cooler`, `valve`, `pump`, `accumulator`별 출력 |
| 구성품 출력 | `score`, `threshold`, `normalBaseline`(같은 방향과 단위), `health`, `confidence`, `normalizedScore`(0~1), `rulCycles`(0 이상), `predicted`(`normal` / `observe` / `caution` / `risk`), `evidence`(문자열). 미확보 필드는 생략 또는 `null` |
| 정기점검 연계 | `rulUnit: "virtual-minutes"`, `rulLowerMinutes`, 선택 값 `rulMinutes`, `rulLimit: "risk-entry"`, `rulValidated: true`, `continuedOperationAllowed: true`, 선택 값 `safetyStop` |

모델이 연동되면 모델의 주의·위험 판정이 경보를 결정하고, 복구 확인도 모델 판정을 따릅니다(위 복구 확인 참고). 모델 미연동 실행은 UCI 실험 조건으로 경보와 가상 복구를 처리합니다. 정기점검 연계는 검증된 위험 진입 RUL 하한이 점검 잔여 시간과 안전 여유의 합을 초과하고 모델이 운전을 허용할 때 적용합니다. 안전 여유는 1일이며(12/8 결정 C안), 건강지수가 P-F 중간값보다 낮거나 건강지수·경계를 확인할 수 없으면 2일을 사용합니다. 상세 진단이 위험을 나타내거나 건강지수가 F 경계 이하이면 연계하지 않습니다. 정기점검 연계 대상은 즉시점검 대상보다 뒤에 배치합니다. 원본 Cycle 단위 RUL은 참고용으로 보관합니다.

정적 모델 파일은 원본 Cycle별 독립 결과에 사용합니다. 시계열 이력을 사용하는 모델은 순차 또는 배치 추론 API가 필요합니다. 모든 원본 Cycle의 60초 파형을 조회하려면 원본 ID와 센서 태그로 샘플링 주기 및 배열을 반환하는 API 또는 원본 파형 자산이 필요합니다. 현재 상세 파형은 기존 재생 자료에 포함된 표본을 사용합니다.

회귀 테스트는 `node --test scripts/*.test.mjs`로 실행합니다. UCI 경로, 경보 및 점검 상태 검증용 모델 픽스처는 팀 모델의 성능 평가에 사용하지 않습니다.

## 백엔드 저장과 재연결

`.env.local`의 `VITE_API_BASE_URL`을 비워 두면 브라우저에만 저장합니다. 기본값(`/api`)이면 아래처럼 서버에 저장합니다.

- **저장**은 새 실행 생성 POST, 5초 주기 체크포인트 및 상태·이력 변경 시 PUT으로 처리합니다. 같은 실행의 요청은 직렬화하고 대기 중인 스냅샷은 최신 것으로 합칩니다. 로컬 스냅샷은 IndexedDB에, 브라우저 체크포인트와 IndexedDB 실패 시 대체 스냅샷은 localStorage에 저장합니다.
- **서버 장애와 재연결** 시 가상 운전과 로컬 기록 저장을 계속합니다. 응답 유실 또는 충돌을 겪은 실행은 이번 세션에서 다시 쓰지 않습니다. 서버가 돌아와도 기존 로컬 기록을 일괄 전송하지 않습니다. 목록은 ID로 합치고 같은 ID의 상세는 로컬 실행을 우선 표시합니다. 서버에서 읽은 메모는 중복을 제거한 뒤 함께 표시합니다.
- **기록 관리**는 실행 화면에서 서버 요약을 읽고 선택 시 상세를 조회합니다. 종료하면 현재 Cycle을 저장하고 새 운전 대기 화면으로 이동합니다. 완료 전 기록은 선택 후 **이어서 실행**으로 복원할 수 있습니다. **초기화**는 현재 실행의 시드와 열화 계획을 유지한 채 0 Cycle로 되돌립니다. 서버 기록 삭제는 확인 후 DELETE 204를 받은 뒤 반영합니다. 메모 POST 서비스는 구현되어 있으며 별도 메모 입력 UI는 제공하지 않습니다.
- **출처**: 예방정비 시뮬레이션은 모델 응답을 한 번 불러와 캐시하고, 실제로 선택된 UCI 원본 행으로 결과를 조회합니다. 모델 주소가 비어 있거나 새 실행 전 불러오기에 실패하면 내장 UCI로 운전합니다. 복원된 모델 기반 실행의 버전이 맞지 않으면 같은 버전이 다시 제공될 때 재개할 수 있습니다.

현재 검증용 응답 형식은 목록 배열, 상세의 MaintenanceRun 또는 `{ payload, notes }`입니다. 상세 메모의 시각은 기존 `operatorNotes.at`과 같은 epoch ms를 예상합니다. 전체 형식은 [docs/api-interface.md](../docs/api-interface.md)의 「정비 실행 기록」 절에 있습니다.

시연에서는 실행 시작 → 저장 상태 확인 → 알림센터에서 보류 또는 가상 정비 → 실행 종료 → 기록 조회 순으로 확인합니다. 서버 장애 구간에도 내장 UCI 운전이 이어지며, 서버와 브라우저에 저장된 상태는 구분해 표시합니다.
