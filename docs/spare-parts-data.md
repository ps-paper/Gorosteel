# 예비품 가상 데이터 (D10, WBS 4.4.5)

화면: 알림 상세의 예비품 준비 영역(WBS 4.3.7, 박진규, 12/9~10). 데이터: `frontend/src/spare-parts-virtual.json`. 백엔드·DB 변경 없음.

## 쓰는 법

1. 경보의 `component`(`cooler`·`valve`·`pump`·`accumulator`)와 `severity`(`observe`·`caution`·`risk`)로 `rules`에서 규칙을 찾습니다.
2. `candidates`의 `partId`로 `parts`를 찾아 아래를 계산합니다. 점검까지 남은 일수는 시뮬레이션의 다음 정기점검 값을 쓰고, 없으면 `scenario.inspectionInDays`(8일)를 씁니다.
   - 부족 수량 = max(0, 필요 − (가용 − 예약) − 점검 전 도착 입고분) — 점검 뒤 도착분은 빼지 않음
   - 준비 마감일 = 점검일 − 납기, 발주 여유 = 점검까지 일수 − 납기
   - 확보 방법: 부족 0 → 예약 / 부족 > 0, 여유 ≥ 0 → 발주 / 부족 > 0, 여유 < 0 → 검토
   - 예상 부품비 = 필요 수량 × `unitPriceKrw`
3. 표시 규칙
   - `virtual.*`이 `true`인 값 옆에 "가상", `price.assumed`가 `true`인 단가 옆에 "가정" (NFR-12)
   - 모든 후보에 `messages.confirm`, 축압기(`lowConfidence`)에는 `messages.lowConfidence`
   - 냉각기가 위험이면 축압기 후보 대신 `messages.heldByCoolerRisk` (`heldWhen`)
   - `alternatives`(펌프 위험 → 교체용 펌프)는 "대체 검토"로 따로 표시
   - `work`는 부품과 함께 보여 줄 정비 작업 (냉각기 주의처럼 부품 없이 작업만 있는 경우도 있음)
4. 검증: `checks`는 손 계산 정답입니다. `node --test scripts/spare-parts.test.mjs`가 계산식으로 다시 계산해 비교합니다. 화면 계산 함수도 같은 `checks`로 테스트하세요.

## 값의 근거

| 값 | 근거 |
|---|---|
| 재고·예약·입고·납기·품번 | 전부 가상. 예약·발주·검토, 점검 전/후 입고가 모두 한 번씩 나오도록 짬 |
| 단가 | 유사 부품의 미국 공개 판매가(출처 URL, 2026-12-07 확인) × 가정 환율 1,400원. 출처를 못 찾은 교체용 펌프·오일 쿨러는 "가정". UCI 실험 장치의 실제 품번이 아님 (TBD-13) |
| 교체 후보 규칙 | 정비 지식 기반 참고, 제조사·정비 자료로 정비 순서 확인. 현업 확인 전 (TBD-14, 김주형 검토) |

정비 순서 확인에 쓴 자료: 축압기는 예압 저하 시 질소 재충전, 가스 쪽에 오일이 있으면 블래더 교체([Parker](https://parker.com/Literature/Accumulator%20&%20Cooler%20Division%20-%20Americas/Catalogs%20&%20Bulletins/HY10-1632-M2_2%20BA%20Precharge.pdf), [Machinery Lubrication](https://machinerylubrication.com/Articles/Print/31732?id=31732)). 비례 밸브 응답 저하는 오일 오염이 흔한 원인([Moog](https://www.moog.com/content/dam/moog/literature/ICD/Technical_Papers/contaminationtechnicalarticle.pdf)). 쿨러 효율 저하는 코어 막힘·팬 이상, 청소가 먼저([Fecon](https://fecon.com/hydraulic-oil-coolers-essential-maintenance-for-equipment-performance/)). 펌프 내부 누설은 하우징·축이 정상이면 수리 키트, 마모가 크면 교체([GES Repair](https://gesrepair.com/hydraulic-pump-failure)).
