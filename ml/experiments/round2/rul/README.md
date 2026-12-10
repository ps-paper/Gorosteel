# P-F 그래프 데이터 · 사이클별 RUL (12/7, 프론트 요청) — 12/8 확정 (M4)

> **12/8 확정 (WBS 4.1.7·4.1.8)**: 화면이 실제로 쓰는 이력 기반 RUL(D14, 분류 판정이 처음 정상을 벗어난 날부터)을 궤적 단위로 검증했고, 설정은 바꾸지 않고 확정했습니다. 펌프·밸브는 탐지 지연 0, 하한 포함 100%입니다. 축압기는 하한 포함 48.6%라 미검증을 유지합니다. 자세한 내용은 [REPORT_1210.md](REPORT_1210.md)에 있습니다. 아래는 12/7 잠정판 설명이며 숫자는 그대로입니다.
>
> **(12/7 당시) 잠정판입니다.** 기존 사전 검증(`soa/04_rul_pf.py`)을 화면용 형식으로 바꾼 것이며 새 분석이 아닙니다. RUL·P-F 확정은 WBS M4(12/10, 김주형)이고, 12/9 최종 모델이 오면 숫자가 바뀔 수 있습니다. 확정 때는 이 스크립트를 고치거나 결과 파일만 교체하고 **필드 형식은 유지**해 화면 작업이 그대로 쓰이게 합니다.

```bash
python ml/experiments/round2/rul/export_rul.py     # 저장소 루트에서, 약 5분 (data/raw 또는 soa/cache 필요)
```

특징은 D8(415개, `soa/features.py`)이고, P-F 계산은 `soa/04_rul_pf.py`의 함수를 그대로 씁니다(그 파일은 import할 수 있도록 실행부만 `if __name__ == "__main__":` 안으로 옮겼고, 단독 실행 결과는 같습니다).

## 결과물

| 파일 | 용도 |
|---|---|
| `results/pf_curves.json` | **P-F 그래프용.** 부품(`pump`, `valve`, `accumulator`)마다 P·F 경계, 평균 P-F 간격, 검증 여부, 궤적별 `sourceCycles`, `healthTrue`, `healthPred`, `P`, `F`, `detected`(경고 시점), `rulTrue`, `rulPred`. 단위는 UCI 사이클 |
| `results/pf_curves.png` | 부품별 대표 궤적의 P-F 곡선(위)과 RUL(아래) |
| `results/rul_static_validation.json` | 아래 두 RUL의 검증 숫자 |
| `ml/models/uci-lda-health.json` | **화면용 사이클별 RUL.** 기존 `predicted`·`health`·`explanation`은 그대로 두고 RUL 필드를 추가, `version`을 `lda-hi-v2-block5-rul-v1`로 변경 |

## RUL 두 가지

1. **이력 기반 RUL (그래프)** — 건강 지수 예측을 따라가다가 P 경계 아래로 5사이클 연속 내려가면 경고, 그 뒤 RUL = 평균 P-F 간격 − 경고 후 지난 사이클. 이전 사이클 이력이 필요합니다.
2. **정적 RUL (화면 파일)** — 화면용 파일은 사이클마다 독립된 값이어야 해서, 그 사이클의 건강 지수만으로 계산합니다.
   - 건강 지수가 P와 F 경계 사이: RUL = 평균 P-F × (건강 지수 − F 경계) / (P 경계 − F 경계)
   - P 경계 이상(아직 열화 전): 점추정 없이 하한만 = 평균 P-F − 경고 지연
   - 하한 = 점추정 − 검증 오차 90% 분위수 (0 미만은 0)

| 부품 | 평균 P-F | 이력 기반 RUL 오차 | 정적 RUL 오차 (90% 분위) | 하한이 실제보다 짧은 비율 | 화면 사용 |
|---|---|---|---|---|---|
| 펌프 | 41사이클 | ±6 | ±12.1 (19.5) | 99.9% | `rulValidated: true` |
| 밸브 | 20사이클 | ±6 | ±2.7 (5.4) | 98.8% | `rulValidated: true` |
| 축압기 | 266사이클 | ±92 (오경보 1/3) | ±103 (276) | — | `false`, 값 없음 |
| 냉각기 | — | 궤적 1개라 검증 불가 | — | — | `false`, 값 없음 |

- 펌프·밸브 궤적은 실험 데이터를 시간 역순으로 이은 의사 궤적이고, 축압기는 실제 시간 순서 + 정비 직후 기준선 보정입니다(SOA 6절).
- 정적 RUL의 건강 지수는 화면에 이미 표시되는 `health`(5겹 블록 평가, 특징 v2 413개)를 그대로 썼습니다. 화면에 보이는 건강 지수와 RUL이 서로 어긋나지 않게 하기 위해서입니다.

## 화면 필드 (구성품마다)

| 필드 | 값 |
|---|---|
| `rulCycles`, `rulMinutes` | 정적 RUL 점추정 (P 경계 이상이면 없음) |
| `rulLowerCycles`, `rulLowerMinutes` | 보수적 하한 |
| `rulUnit` / `rulLimit` | `virtual-minutes` / `risk-entry` (F 경계 = 마지막 주의와 위험 등급의 중간) |
| `rulValidated` | 펌프·밸브 `true`, 냉각기·축압기 `false` |
| `continuedOperationAllowed` | 펌프·밸브에서 참고 판정이 `risk`가 아니면 `true` |

- **가정, 프론트 확인 필요:** 분 환산은 1사이클 = 12분(`frontend/src/maintenance-dataset.ts`의 `minutesPerCycle`). 이 기준이면 RUL 하한(최대 펌프 35사이클 = 7시간)이 정기점검 잔여 + 안전 여유 2일보다 짧아서, 화면 판정은 "정기점검까지 보수적 정비 여유 부족"(조기점검)으로 나옵니다. 실험 데이터의 P-F 간격이 짧아서 생기는 결과이며 숫자를 부풀리지 않았습니다.
- 백엔드(`backend/app/services/model_feed.py`)는 이 RUL 필드를 `reference` 밖, 구성품 바로 아래로 옮겨 `/api/rigs/HYD-01/model-feed`에 내보냅니다.
