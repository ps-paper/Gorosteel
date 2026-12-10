# 재학습 파이프라인 (결정 D9, WBS 4.5)

UCI 2,205 사이클을 시간 순서대로 441 사이클씩 5개 블록으로 나눠 "새 데이터가 블록 단위로 도착한다"고 보고,
블록이 도착할 때마다 재학습 → 평가 → 게이트 → 배포를 자동으로 돈다.

| 단계 | 하는 일 | 결과 파일 (`runs/<실행 ID>/`) |
|---|---|---|
| ingest | 도착한 블록까지 꺼냄. `corrupt`로 데이터 오류 시나리오 생성 | `ingest.json`, `arrived.pkl` |
| quality | 특징 415개, 결측·무한값, 등급 값, PS4 제외(D1) 점검 | `quality.json` |
| train_evaluate | 블록 1..k-1로 학습, 새 블록 k로 평가 (LDA 분류 + 건강 지수 RF/Ridge) | `evaluation.json` |
| gate | 냉각기·밸브·펌프 새 블록 F1 ≥ 0.85, 학습에 없던 등급 없음. 축압기는 표시만(D12) | `gate.json` |
| export | 5개 블록이 다 모이고 게이트 통과 시 화면용 결과 파일 재생성 (블록 5-fold + RUL·P-F) | `staging/` |
| deploy | 결과 파일 검증 후 `ml/models`에 원자적 교체, `manifest.json` 기록 | `deploy.json` |
| check_backend | 백엔드 `/api/health`의 `modelVersion`이 배포 버전과 같은지 확인 | `backend.json` |

배포는 전체 블록이 모였을 때만 한다. 화면 결과 파일은 2,205 사이클 모두에 대해 "그 사이클의 블록을 학습에서 뺀 모델"의
예측이어야 하기 때문이다(12/9 함정 방지: 전체 학습 모델로 같은 사이클을 예측하면 이미 본 문제를 푸는 착시).

## 실행

Airflow 없이 (빠른 확인):

```bash
python -m ml.pipeline --blocks 3                    # 평가만, 배포 안 함
python -m ml.pipeline --blocks 5                    # 결과 파일 재생성 + 배포 (약 6분)
python -m ml.pipeline --blocks 5 --corrupt labels   # 게이트 실패 시험: 배포 안 함
python -m unittest ml.pipeline.test_gate            # 게이트 규칙 시험
```

Airflow (Docker):

```bash
docker compose --profile pipeline up --build -d airflow
docker compose exec airflow cat /opt/airflow/standalone_admin_password.txt   # 사용자 admin
```

호스트 포트는 18080입니다(컨테이너 안은 8080). Windows는 1024~15000 안의 포트를 Hyper-V/WSL용으로 예약할 수 있어서 8080이 `bind: An attempt was made to access a socket in a way forbidden by its access permissions`로 막힐 수 있습니다. 18080도 막히면 `$env:AIRFLOW_PORT=18081` 처럼 바꿔 실행합니다. 막힌 범위 확인: `netsh interface ipv4 show excludedportrange protocol=tcp`.

http://localhost:18080/ 에서 DAG `gorosteel_retrain` → Trigger DAG w/ config → `{"blocks": 5, "corrupt": null}`.

## 블록 도착 시연 결과 (12/7 PM 실행)

| 도착 블록 | 결과 | 이유 |
|---|---|---|
| 2 | 차단 | 냉각기 20% 상태가 학습 데이터에 없음, 새 블록 F1 0.398 |
| 3 | 통과 · 평가만 | 냉각기·밸브 1.000, 펌프 0.992 (축압기 0.544, 참고) |
| 3 + 센서 결측 | 차단 | 품질 점검: 결측 15,876개 |
| 5 + 라벨 오류 | 차단 | 밸브 0.246, 펌프 0.327 |
| 5 | 통과 · 배포 | 블록 5-fold F1: 냉각기 0.981, 밸브 1.000, 펌프 0.995, 축압기 0.742 (참고) |

**Airflow(Docker) 블록 5 배포 실행 (12/8, WBS 4.5.2)**: `{"blocks": 5, "corrupt": null}`로 DAG를 실행해
7단계(ingest → quality → train_evaluate → gate → export → deploy → check_backend)가 모두 성공했다(약 1시간 30분, SequentialExecutor).
새로 만든 결과 파일을 커밋된 파일과 비교하면 2,205 사이클 × 4부품 = 8,820개 판정이 하나도 바뀌지 않았고,
건강 지수·RUL·P-F 곡선 파일도 같다. 차이는 판단 근거 기여도 숫자의 소수점과 등급 확률 최대 0.0009뿐이라
(Docker 리눅스와 로컬 Windows의 부동소수점 차이) 커밋된 결과 파일을 그대로 둔다.

블록 2와 4에서 학습에 없던 냉각기 상태가 나타나 막히는 것은 의도한 동작이다. 실제 현장이라면 "처음 보는 상태가
들어왔으니 그 상태의 데이터가 쌓일 때까지 기존 모델을 유지한다"는 판단에 해당한다.
