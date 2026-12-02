# Gorosteel

유압 시험장치의 구성품 상태를 비교하는 React 대시보드입니다.

- `src/App.tsx`: 대시보드(`/`), 구성품 상태(`/equipment`), 센서 시계열(`/sensors`), 알림 센터(`/alerts`), 3D 모니터링(`/rig`) 및 예방정비(`/simulation`) 라우트. 시뮬레이션과 알림 센터에서 재구성 조기경보 화면으로 전환할 수 있습니다.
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

## 데이터와 모델

**실험 데이터**는 Helwig, Pignanelli, Schütze의 [Condition Monitoring of Hydraulic Systems](https://doi.org/10.24432/C5CW21) (UCI Machine Learning Repository, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))에서 가져왔습니다. HYD-01은 전체 2,205개 Cycle을 원본 순서로 재생하며 기존 센서 사이클 평균과 원본 상태 라벨을 사용합니다. 상세 파형과 탐색용 모델 표본은 기존 4개 Cycle에서 확인할 수 있습니다.

**경보 이력**은 예방정비와 재구성 조기경보 실행별로 기록합니다. 일반 원본 재생에서는 상태 분포를 확인할 수 있습니다. 운전 중 알림센터를 열어도 현재 실행을 유지하며, 새로고침 후에는 기존 실행을 일시정지 지점에서 확인할 수 있습니다.

**구성품별 센서 변화 추이**는 원본 Cycle별 60초 샘플에서 계산한 평균과 압력의 모집단 표준편차를 사용합니다. 재생과 60초 표본 파형에 사용하던 집계값은 유지하며, 진단 지표를 재생 파일의 `features`에 저장합니다.

**AI 분류**는 실험 조건 조합이 겹치지 않도록 표시 사이클을 훈련에서 제외한 7-최근접 이웃 모델의 결과입니다. 구성품별로 온도, 냉각 효율, 압력, 유량 또는 모터 전력에서 특징을 추출합니다. 단일 사이클의 일치 개수는 모델 정확도를 나타내지 않습니다.

**조기경보 시뮬레이션**은 안정 상태의 UCI 원본 Cycle을 실험 조건별로 재구성합니다. 단일 열화는 다른 세 구성품을 정상 조건으로 제한하며, 냉각기·펌프 복합 열화는 밸브와 축압기를 정상 조건으로 제한합니다. 원본 측정값을 보존하고 같은 조건에서는 원본 순서를 유지합니다. 재구성 순서는 자연 열화 속도나 고장 전파를 보여주지 않습니다.

팀 모델 출력을 연결할 때는 현재 원본 Cycle의 센서 기반 결과만 전달합니다. 모델 점수와 임계값은 값이 클수록 이상도가 높도록 같은 방향과 스케일을 사용합니다. 실험용 조기경보 조건은 정상 점수의 95번째 백분위 임계값, 5 Cycle 연속 초과, 최근 10 Cycle 모델 건강 지수 하락입니다. 출력 확보 전에는 모델 진단, 경보와 성능을 미연동 또는 미평가로 표시합니다.

**V7 압축 예방정비 시뮬레이션**은 120 Cycle을 가상 운전 1일로 계산해 21일간 총 2,520 Cycle을 처리합니다. 가상 Cycle은 12분에 해당하며 UCI 원본 측정 구간은 60초입니다. 재생 배속 1×는 초당 1 Cycle이며, 최대 30×의 예상 순수 재생 시간은 점검을 제외하고 약 84초입니다.

UCI 안정 표본 1,449개와 상태 조합 144개를 사용합니다. 한 Cycle의 센서값은 같은 원본 행에서 가져옵니다. 검증 가능한 정비 경로 안에서 1~4개 구성품을 선택하는 시연용 확률은 각각 15%, 35%, 35%, 15%입니다. 구성품별 독립 열화는 실행당 최대 한 번입니다.

1,680 Cycle에서 자동 정기점검을 시작하고 전후 표본을 같은 가상 시각의 별도 스냅샷으로 저장합니다. 전체 정상 조합에서 네 구성품의 복구가 확인되면 자동으로 운전을 재개하고 다음 점검을 3,360 Cycle로 갱신합니다. 즉시 예방점검은 작업자가 알림센터에서 처리합니다. 복구 실패 시 해당 Cycle을 유지하며 추가 확인과 재시도를 안내합니다.

실행의 시간 기준, 시드, 관측 및 복구 원본 ID, 모델 출력, 경보와 정비 기록은 브라우저에 저장합니다. 과거 기록은 실행 당시의 Cycle당 가상 시간으로 조회할 수 있습니다.

샘플과 AI 예측을 다시 만들려면 [UCI 원본 ZIP](https://archive.ics.uci.edu/static/public/447/condition+monitoring+of+hydraulic+systems.zip)을 받은 뒤 `python scripts/prepare_uci.py <원본 ZIP 경로>`를 실행하세요.

전체 재생 파일은 같은 ZIP으로 `python scripts/prepare_uci_replay.py <원본 ZIP 경로>`를 실행해 생성할 수 있습니다. 프런트엔드는 번들에 포함된 이 파일로 재생하며 cycles API 호출이 필요하지 않습니다.

### 조기경보 시뮬레이션 팀 모델 연동

팀이 검증한 Cycle별 모델 출력 JSON을 정적 자산으로 제공할 수 있습니다. 배포 시 `VITE_SIMULATION_MODEL_ARTIFACT_URL`에 해당 URL을 지정합니다. 서로 다른 출력 파일에는 서로 다른 `version`을 사용합니다. 실행 중 조회는 현재 원본 Cycle에 해당하는 레코드 하나로 제한합니다.

| 필드 | 형식 |
| --- | --- |
| `rigId`, `version` | `HYD-01`, 팀 모델과 출력 파일을 식별하는 버전 문자열 |
| `scoreDirection` | `higher-is-more-anomalous` |
| `cycles[]` | `sourceCycle`(1~2205 정수) 및 `components` |
| `components` | `cooler`, `valve`, `pump`, `accumulator`별 출력 |
| 구성품 출력 | `score`, `threshold`, `normalBaseline`(같은 방향과 단위), `health`, `confidence`, `normalizedScore`(0~1), `rulCycles`(0 이상), `predicted`(`normal` / `observe` / `caution` / `risk`), `evidence`(문자열). 미확보 필드는 생략 또는 `null` |
| 정기점검 연계 | `rulUnit: "virtual-minutes"`, `rulLowerMinutes`, 선택 값 `rulMinutes`, `rulLimit: "risk-entry"`, `rulValidated: true`, `continuedOperationAllowed: true`, 선택 값 `safetyStop` |

모델이 연동되면 모델의 주의·위험 판정이 경보를 결정하고, 복구 표본도 모델이 정상으로 판정해야 합니다. 모델 미연동 실행은 UCI 실험 조건으로 경보와 가상 복구를 처리합니다. 정기점검 연계는 검증된 위험 진입 RUL 하한이 가상 점검 잔여 시간에 안전 여유 2일을 더한 값보다 길고 모델이 운전을 허용할 때 적용합니다. 원본 Cycle 단위 RUL은 참고용으로 보관합니다. 점검 우선순위는 긴급도, 비교 가능한 보수적 조치 시한, 임시 경제적 중요도, 이상 지속 기간 및 최초 발생 시점을 사용합니다.

정적 모델 파일은 원본 Cycle별 독립 결과에 사용합니다. 시계열 이력을 사용하는 모델은 순차 또는 배치 추론 API가 필요합니다. 모든 원본 Cycle의 60초 파형을 조회하려면 원본 ID와 센서 태그로 샘플링 주기 및 배열을 반환하는 API 또는 원본 파형 자산이 필요합니다. 현재 상세 파형은 기존 재생 자료에 포함된 표본을 사용합니다.

회귀 테스트는 `node --test scripts/*test.mjs`로 실행합니다. UCI 경로, 경보 및 점검 상태 검증용 모델 픽스처는 팀 모델의 성능 평가에 사용하지 않습니다.
