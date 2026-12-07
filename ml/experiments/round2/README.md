# 2차 모델 최적화 실험 (12/4)

정리 문서: `문서/03_모델/고로쇠_2차모델최적화전략_v0.1.pdf`

| 폴더 | 담당 | 특징 기준 | 내용 |
|---|---|---|---|
| `classification/` | 이호성 | D8 (415개, `soa/features.py`) | 축압기 분류 후보 비교, 내부/외부 블록 검증, D8 후 회귀·RUL 재실행. 자세한 내용 `classification/REPORT.md` |
| `rul/` | PM (12/7) | D8 (415개) | 프론트용 P-F 그래프 데이터(`results/pf_curves.json`, `.png`)와 사이클별 RUL(`ml/models/uci-lda-health.json`에 추가). 자세한 내용 `rul/README.md` |
| `regression/` | 김주형 | D8 이전 (413개, `soa/legacy_features.py`) | 회귀 1차 재현, 축압기 회귀 후보, α 내부 검증, 축압기 RUL. 자세한 내용 `regression/REPORT.md` |

## 실행

원본을 `data/raw/`에 받아 둔 뒤, 각 폴더에서 실행합니다. 결과는 그 폴더의 `results/`에 저장됩니다.

```bash
cd ml/experiments/round2/classification
python classification_study.py      # 부품별 D8 vs 기존 413개, 축압기 후보
cd ../regression
python acc_nested_cv.py             # 축압기 Ridge α 내부/외부 블록 검증
```

- 저장소에 올리면서 바꾼 것: 스크립트의 경로(`HERE/ml/experiments/soa` → `../soa`, `HERE/data/raw` → 저장소 루트 `data/raw`), 회귀 스크립트의 특징 모듈을 `legacy_features`로 고정(D8 병합 후에도 413개 기준 숫자가 그대로 나오도록). 숫자는 바뀌지 않습니다.
- PM PC 재실행 확인(12/4): `classification_study.py`와 `acc_nested_cv.py`의 결과 파일이 전달본과 같음. `features.py`로 다시 만든 `hyd_cycles_v2.csv`도 전달본과 바이트 단위로 같음.
- `04_rul_pf_d8.json`은 D8 특징, `04_rul_pf_legacy.json`은 413개 특징으로 돌린 `soa/04_rul_pf.py` 결과입니다.
