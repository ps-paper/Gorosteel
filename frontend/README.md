# Gorosteel

유압 시험장치의 구성품 상태를 비교하는 React 대시보드입니다.

- `src/App.tsx`: 대시보드(`/`), 구성품 상태(`/equipment`), 센서 시계열(`/sensors`), 알림 센터(`/alerts`) 및 3D 모니터링(`/rig`)을 공통 예방정비 운전에 연결합니다. `/simulation`에서 운전을 제어하고, `/source`에서 UCI 원본을 탐색합니다.
- `src/use-maintenance.ts`, `src/maintenance-monitoring.ts`: 공통 라우터가 예방정비 컨트롤러 하나를 유지합니다. 모니터링 화면은 동일한 현재 관측값과 UCI 원본 행을 공유하며, 정비 복구가 확인되면 같은 가상 Cycle에서 검증된 복구 표본을 표시합니다. 센서 이력에는 정비 전후 표본이 각각 남습니다.
- `src/SensorChart.tsx`: 센서·구간 선택과 키보드 탐색을 지원하는 시계열 차트
- `src/monitoring.ts`: 구성품·센서 정의, 상태 매핑과 가상 시나리오
- `src/RigMonitor.tsx`, `src/RigViewport.tsx`, `src/rig-model.ts`: 조작 가능한 3D 리그, 개별 구성품 단면과 상태 표시. 내부 형상과 구성품 ID는 설명을 위한 개념 모델이며 제조사 CAD가 아닙니다.

## 대시보드 실행 방법

### Figma Make에서 열기

Figma Make에서 이 프로젝트를 열었다면 **미리보기(Preview)** 패널을 누르세요. 개발 서버가 자동으로 실행되므로 바로 대시보드를 볼 수 있습니다.

### 내 컴퓨터에서 열기 (Windows)

**Node.js 22 설치하기 (처음 한 번만)**

1. [Node.js 22 공식 다운로드 목록](https://nodejs.org/download/release/latest-v22.x/)에서 `-x64.msi`로 끝나는 파일을 받으세요. ARM 기반 Windows PC라면 `-arm64.msi` 파일을 받으세요.
2. 받은 파일을 더블클릭하고 설치 화면에서 기본 설정 그대로 **Next → Install → Finish**를 누르세요. 중간에 사용 약관 동의 화면이 나오면 약관을 읽고 동의한 뒤 계속 진행하세요.
3. 열려 있던 VS Code나 명령 창을 닫았다가 다시 열고 `node -v`를 입력하세요. `v22.`로 시작하는 숫자가 나오면 설치가 끝난 것입니다.

**대시보드 열기**

`README.md`와 `package.json`이 들어 있는 `frontend` 폴더에서 아래 방법 중 하나로 명령 창을 여세요.

- **VS Code 터미널** — **파일 → 폴더 열기**에서 `frontend` 폴더를 선택한 뒤 **터미널 → 새 터미널**을 누르세요.
- **CMD(명령 프롬프트)** — 파일 탐색기에서 `frontend` 폴더를 열고 위쪽 주소 표시줄에 `cmd`를 입력한 뒤 Enter를 누르세요.
- **PowerShell** — 같은 주소 표시줄에 `powershell`을 입력하고 Enter를 누르세요.

1. **필요한 파일을 설치합니다.** 처음 한 번만 명령 창에서 `npm.cmd install`을 실행하세요.
2. **대시보드를 켭니다.** `npm.cmd run dev`를 입력하고 Enter를 누르세요.
3. **브라우저에서 엽니다.** 크롬이나 엣지에서 [http://localhost:8443/](http://localhost:8443/)을 여세요. 보는 동안 명령 창을 열어 두고, 다 봤으면 `Ctrl+C`를 누르세요.

8443 포트가 이미 사용 중이면 `npm.cmd run dev -- --port 8444`로 실행하고 [http://localhost:8444/](http://localhost:8444/)를 여세요.

### 프로덕션 빌드 미리보기

의존성을 설치한 상태에서 다음 명령을 실행한 뒤 터미널에 표시된 주소를 엽니다.

```cmd
npm.cmd run build
npm.cmd run preview
```

### Docker 개발 환경

Docker Desktop을 켠 뒤, `compose.yaml`이 있는 **저장소 루트**에서 실행합니다.

```powershell
docker compose -f compose.yaml up --build -d
docker compose -f compose.yaml ps
```

대시보드는 `http://localhost:5173/`에서 열고, 같은 주소의 `/api/health`에서 백엔드 연결을 확인합니다. 종료할 때는 `docker compose -f compose.yaml stop`을 사용합니다. 정비 기록은 Compose의 `sqlite_data` 볼륨에 저장됩니다.

Compose의 `frontend` 서비스는 **저장소 루트**를 빌드 컨텍스트로 사용합니다. 알림 분석 화면이 `가설검증/results/`의 데이터를 읽습니다.

기본 설정에서 브라우저는 프런트와 같은 출처의 `/api`로 요청합니다. Vite 개발 서버가 정비 기록과 모델 피드 요청을 Compose의 `http://backend:8000`으로 전달합니다. 서비스 이름이나 포트를 변경했다면 프런트 서비스의 `API_PROXY_TARGET`을 맞추세요.

## 데이터와 모델

**실험 데이터**는 Helwig, Pignanelli, Schütze의 [Condition Monitoring of Hydraulic Systems](https://doi.org/10.24432/C5CW21) (UCI Machine Learning Repository, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))에서 가져왔습니다. UCI 원본 분석에서는 전체 2,205개 Cycle을 원본 순서로 재생합니다. 이 화면에서 원본 Cycle을 바꿔도 가상 운전은 이어집니다. 상세 파형은 기존 4개 원본 Cycle에서 볼 수 있습니다.

**경보 이력**은 예방정비 실행별로 기록합니다. 일반 원본 재생에서는 상태 분포를 확인할 수 있습니다. 운전 중 알림센터를 열어도 현재 실행을 유지하며, 새로고침 후에는 기존 실행을 일시정지 지점에서 확인할 수 있습니다.

**구성품별 센서 변화 추이**는 원본 Cycle별 60초 샘플에서 계산한 평균과 압력의 모집단 표준편차를 사용합니다. 재생과 60초 표본 파형에 사용하던 집계값은 유지하며, 진단 지표를 재생 파일의 `features`에 저장합니다.

**운전 판정 출처**는 실행을 시작할 때 고정합니다. `uci-label-v0`은 UCI 실험 라벨을 전달합니다. 실제 모델의 점수나 건강 지수는 해당 피드에 값이 있는 경우에 표시합니다.

팀 모델 출력을 연결할 때는 현재 원본 Cycle의 센서 기반 결과만 전달합니다. 모델 점수와 임계값은 값이 클수록 이상도가 높도록 같은 방향과 스케일을 사용합니다.

**V7 압축 예방정비 시뮬레이션**은 120 Cycle을 가상 운전 1일로 계산해 21일간 총 2,520 Cycle을 처리합니다. 가상 Cycle은 12분에 해당하며 UCI 원본 측정 구간은 60초입니다. 재생 메뉴의 기본, 2배속, 3배속은 각각 초당 1, 30, 60 Cycle을 처리합니다. 3배속의 예상 순수 재생 시간은 점검을 제외하고 약 42초입니다.

UCI 안정 표본 1,449개와 상태 조합 144개를 사용합니다. 한 Cycle의 센서값은 같은 원본 행에서 가져옵니다. 검증 가능한 정비 경로 안에서 1~4개 구성품을 선택하는 시연용 확률은 각각 15%, 35%, 35%, 15%입니다. 구성품별 독립 열화는 실행당 최대 한 번입니다.

14일(14 Cycle, 1 Cycle = 가상 1일)마다 자동 정기점검을 하고 전후 표본을 같은 가상 시각의 별도 스냅샷으로 저장합니다. 정기점검은 실제(실험) 상태를 기준으로 구성품마다 다르게 처리합니다(12/8 결정).

- 주의·위험: `spare-parts-virtual.json` 규칙의 예비품이 재고에 있으면 사용해 정상으로 복구합니다. 없으면 고치지 않고 발주(필요 수량 + 보충 1개, 납기 = 품목 리드타임)를 등록한 뒤 해당 경보를 **부품 대기**로 둡니다. 부품 대기 중에는 열화와 이력 RUL(D14)이 계속 진행되고, 입고 전에는 수동 정비를 시작할 수 없습니다. 입고되면 수동 정비나 다음 정기점검으로 정비합니다.
- 관찰: 경보나 모델 주의·위험 판정이 없으면 고치지 않고 그대로 둡니다(감시 강화).
- 정상: 고칠 것이 없으므로 남아 있던 경보나 모델 판정은 오경보로 해소합니다.

재고는 운전 시작 시 시나리오(짝수 시드 사전 확보 1세트, 홀수 시드 0개)에서 수동 정비·정기점검 사용량을 빼고 입고된 발주를 더해 계산합니다. 운전 기록의 "부품 대기"에 건수·누적 일수·대기 중 위험 진입을 표시합니다. 즉시 예방점검은 작업자가 알림센터에서 처리합니다.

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

회귀 테스트는 `node --test scripts/*test.mjs`로 실행합니다. UCI 경로, 경보 및 점검 상태 검증용 모델 픽스처는 팀 모델의 성능 평가에 사용하지 않습니다.

## 발표용 백엔드 연결

프런트엔드는 기존처럼 `npm run dev`로 실행하고 8443 포트를 사용합니다.
`.env.example`을 참고해 `.env.local`에 아래 값을 설정한 뒤 Vite를 재시작합니다.

```dotenv
VITE_API_BASE_URL=http://localhost:8000
VITE_SIMULATION_MODEL_ARTIFACT_URL=http://localhost:8000/api/rigs/HYD-01/model-feed
```

`VITE_API_BASE_URL`을 비워 두면 브라우저에만 저장합니다. 두 변수는 독립적으로 설정할 수 있습니다. 백엔드는 `http://localhost:8443`과 `http://127.0.0.1:8443`을 CORS에서 허용해야 합니다.

- **저장**은 새 실행 생성 POST, 5초 주기 체크포인트 및 상태·이력 변경 시 PUT으로 처리합니다. 같은 실행의 요청은 직렬화하고 대기 중인 스냅샷은 최신 것으로 합칩니다. 로컬 스냅샷은 IndexedDB에, 브라우저 체크포인트와 IndexedDB 실패 시 대체 스냅샷은 localStorage에 저장합니다.
- **서버 장애와 재연결** 시 가상 운전과 로컬 기록 저장을 계속합니다. 응답 유실 또는 충돌을 겪은 실행은 이번 세션에서 다시 쓰지 않습니다. 서버가 돌아와도 기존 로컬 기록을 일괄 전송하지 않습니다. 목록은 ID로 합치고 같은 ID의 상세는 로컬 실행을 우선 표시합니다. 서버에서 읽은 메모는 중복을 제거한 뒤 함께 표시합니다.
- **기록 관리**는 실행 화면에서 서버 요약을 읽고 선택 시 상세를 조회합니다. 종료하면 현재 Cycle을 저장하고 새 운전 대기 화면으로 이동합니다. 완료 전 기록은 선택 후 **이어서 실행**으로 복원할 수 있습니다. **초기화**는 현재 실행의 시드와 열화 계획을 유지한 채 0 Cycle로 되돌립니다. 서버 기록 삭제는 확인 후 DELETE 204를 받은 뒤 반영합니다. 메모 POST 서비스는 구현되어 있으며 별도 메모 입력 UI는 제공하지 않습니다.
- **출처**는 `uci-label-v0`를 UCI 실험 라벨로 표시합니다. 예방정비 시뮬레이션은 모델 응답을 한 번 불러와 캐시하고, 실제로 선택된 UCI 원본 행으로 결과를 조회합니다. 모델 주소가 비어 있거나 새 실행 전 불러오기에 실패하면 내장 UCI로 운전합니다. 복원된 모델 기반 실행의 버전이 맞지 않으면 같은 버전이 다시 제공될 때 재개할 수 있습니다.

현재 검증용 응답 형식은 목록 배열, 상세의 MaintenanceRun 또는 `{ payload, notes }`입니다. 상세 메모의 시각은 기존 `operatorNotes.at`과 같은 epoch ms를 예상합니다. 배포 전 목록 래퍼, 메모 구조, `updatedAt` 형식, 갱신 충돌 기준 및 CORS를 팀 계약과 대조해야 합니다.

시연에서는 실행 시작 → 저장 상태 확인 → 알림센터에서 보류 또는 가상 정비 → 실행 종료 → 기록 조회 순으로 확인합니다. 서버 장애 구간에도 내장 UCI 운전이 이어지며, 서버와 브라우저에 저장된 상태는 구분해 표시합니다.
