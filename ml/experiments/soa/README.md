# SOA 사전 실험 코드

모델검토보고서(SOA) v0.3의 숫자를 만든 실험 코드입니다. PM이 11/25~26에 돌린 스크립트를 경로만 정리해 옮겼습니다. 데이터 파트는 이 코드를 노트북으로 재현해 SOA 초안(WBS 3.8)과 특징 v2(WBS 4.1.1)에 씁니다.

## 준비

- 원본 데이터: 루트 README 3절대로 `data/raw/`에 내려받습니다.
- 패키지: `ml/requirements.txt`
- 실행 위치: 이 폴더 (`cd ml/experiments/soa`)

## 파일과 실행 순서

| 파일 | 내용 | SOA·기획안 어디 | 시간 (참고) |
|---|---|---|---|
| `features.py` | 원본 → 특징 v1(61개)·v2(413개). PS4 제외(D1), SE 앞 8초 제거. `cache/features.pkl`에 저장 | 3절 특징 | 약 1분 |
| `01_model_compare_random.py` | **참고용.** 무작위 5겹으로 LDA·LogReg·RF·HGB 분류 비교 | 3절 첫 비교표 | 20~30분 |
| `02_block_cv_and_regression.py` | **주 평가.** 블록 5겹 분류(RF vs LDA), 축압기 지름길 점검, 건강 지수 회귀 | 4~5절, 기획안 9절 "부품별로 나눈 이유" 표 | 30~40분 |
| `03_block_diagnostics.py` | 블록 평가에서 RF가 무너지는 이유 (블록별 등급 구성, 유온 이동) | 4절 해설 | 5~10분 |
| `04_rul_pf.py` | 잔여 수명·P-F 검증 (궤적 단위). 채택 모델(밸브·펌프 RF, 축압기 Ridge) | 6절 | 약 6분 |

`features.py`는 다른 스크립트가 처음 실행될 때 자동으로 불립니다. 결과는 `outputs/`에 저장됩니다. `cache/`와 `outputs/`는 Git에 올리지 않습니다.

## 재현 확인용 숫자 (SOA v0.3)

**02 [a] 블록 5겹 분류 macro F1**

| 특징 | 모델 | 냉각기 | 밸브 | 펌프 | 축압기 |
|---|---|---|---|---|---|
| v1 | RF | 0.843 | 0.703 | 0.854 | 0.144 |
| v1 | LDA | 0.989 | 0.997 | 0.982 | 0.396 |
| v2 | RF | 0.845 | 0.982 | 0.963 | 0.252 |
| v2 | LDA | 0.982 | 1.000 | 0.995 | 0.741 |

**02 [c] 건강 지수 회귀, 블록 5겹 R²** (채택 모델 굵게)

| 부품 | RF | Ridge |
|---|---|---|
| 밸브 | **0.994** | 0.959 |
| 펌프 | **0.957** | 0.954 |
| 냉각기 | 0.972 | **0.983** |
| 축압기 | 0.312 | **0.681** |

**04 잔여 수명** (11/29 재실행 결과가 SOA v0.3과 같음을 확인)

| 부품 | 궤적 | P-F 간격 | 오경보 | P 탐지 지연 | RUL 평균 절대 오차 |
|---|---|---|---|---|---|
| 펌프 | 12 | 41 | 0 | 6 | 6 |
| 밸브 | 36 | 20 | 0 | 6 | 6 |
| 축압기 (보정 없음) | 3 | 266 | 3 | — | 113~129 |
| 축압기 (기준선 보정) | 3 | 266 | 1 (궤적 0, 냉각기 3% 구간) | 6, 19 | 6, 19 |

단위는 사이클입니다. 숫자가 다르게 나오면 원본 데이터 파일과 패키지 버전(scikit-learn)을 먼저 확인하세요.

## 주의

- 이 코드는 실험용이라 결과를 화면 출력과 CSV·JSON으로만 남깁니다. 팀 산출물은 노트북으로 옮겨 정리합니다 (`ml/notebooks/02_features.ipynb`, `03_model_baseline.ipynb` 예정).
- 특징 v2는 아직 `data/processed/hyd_cycles.csv`(v1)에 반영되지 않았습니다. WBS 4.1.1에서 반영합니다.
- 성능 수치는 블록 5겹 값을 씁니다 (결정 D3). 01번의 무작위 5겹 결과는 부풀려진 정도를 보여 주는 참고용입니다.

## 축압기 공통 특징과 판정 재현 (D8 415개)

루트 README의 UCI 원본을 `data/raw/`에 준비하고 `ml/requirements.txt`를 설치한 뒤 저장소 루트에서 실행합니다.

```bash
python ml/experiments/soa/accumulator_study.py --mode features
python ml/experiments/soa/accumulator_study.py --mode threshold
python ml/experiments/soa/accumulator_trajectory_baseline.py
```

- 분류와 회귀는 `accumulator_features.candidate_frames(X2)`를 공통 사용합니다. `X2`는 `features.load()`의 415열 DataFrame이고 인덱스는 원본 사이클 번호입니다. 반환 키는 `v2`, `rates`, `relative`, `rates_relative`입니다. 기존 온도 특징은 모두 포함합니다.
- 판정선은 외부 5개 순서 블록별 학습 부분의 내부 4개 블록에서 선택합니다. 결과는 `outputs/accumulator_threshold/`에 저장됩니다. `summary.json`의 목표는 4등급 macro F1 0.85입니다. `threshold_sensitivity.csv`의 고정 판정선별 외부 결과는 민감도 분석 값입니다. 비용은 오경보 1에 대한 상대 비용입니다.
- 실제 정비 기록이 있으면 `--service-windows`에 `cycle,maintenance_id` CSV를 주어 확인된 안정·정상 구간과의 차이를 후보로 추가할 수 있습니다.
- 궤적 기준선 확인 스크립트는 RUL이 사용한 세 궤적에서 시작 50사이클을 관측한 뒤 이후 행만 점수화합니다. 동일한 행과 분할로 원본 특징과 중심화 특징을 비교하고, 스케일러는 학습 궤적에서만 적합합니다. 궤적 경계가 회고적으로 정해져 있으므로 이 결과는 공식 5겹 분류 판정과 별도로 봅니다. 현재 데이터에서 정비 이벤트 자체는 확인되지 않았습니다.
