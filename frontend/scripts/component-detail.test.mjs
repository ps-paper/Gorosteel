// 부품 상세의 잔여 수명·점검 간격 안내가 요구사항(FR-24·25·29)과 메일(report.py _rul)과 같은 규칙인지 확인한다.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { rulGuide } = jiti("../src/component-detail.ts");

test("P 탐지 전 펌프: 'P-F 간격(41일) 이상 남음', 점검 간격 제안 20.5일 (14일 주기보다 길어 단축 권장 없음)", () => {
  const guide = rulGuide("pump", { rulPfCycles: 41 }, 14);
  assert.equal(guide.text, "P-F 간격(41일) 이상 남음");
  assert.equal(guide.intervalText, "P-F 간격 41일 ÷ 2 = 20.5일");
  assert.equal(guide.shorten, false);
});

test("밸브: P-F 20일 ÷ 2 = 10일 < 14일이라 점검 주기 단축 권장, 탐지 후에는 남은 일수와 하한", () => {
  const guide = rulGuide("valve", { rulPfCycles: 20, rulCycles: 8, rulLowerCycles: 2 }, 14);
  assert.deepEqual([guide.text, guide.lower, guide.shorten], ["8일", 2, true]);
});

test("냉각기는 검증 불가, 축압기는 신뢰도 낮음, 판정 보류는 보류 사유", () => {
  assert.equal(rulGuide("cooler", { rulPfCycles: 30 }, 14).text, "검증 불가 (열화 궤적 1개라 잔여 수명·P-F 곡선 없음)");
  assert.equal(rulGuide("cooler", { rulPfCycles: 30 }, 14).intervalText, undefined);
  assert.equal(rulGuide("accumulator", {}, 14).text, "검증 불가 (신뢰도 낮음·참고)");
  assert.equal(rulGuide("accumulator", { held: true }, 14).text, "보류 (냉각기 위험 예측, 냉각기 먼저 점검)");
});

test("모델 기여도: LDA 기여 크기 상위 3개를 비중(%)으로, 판정 반대쪽 센서도 표시, 데이터가 없으면 빈 목록", () => {
  const { ldaTop } = jiti("../src/component-detail.ts");
  const reading = { reference: { explanation: { lda: { contributions: [
    { sensor: "PS1_std", value: 3 }, { sensor: "TS1_mean", value: -1 }, { sensor: "other", value: 0.5 }, { sensor: "FS1_mean", value: 0.5 }] } } } };
  // 'other'는 순위에서 빠지고(메일과 같은 규칙) 비중 분모에는 남는다. 이름은 한글 + 코드 (12/13).
  assert.deepEqual(ldaTop(reading), [
    { sensor: "PS1_std", label: "시스템 압력 (PS1_std)", share: 60, toward: true },
    { sensor: "TS1_mean", label: "오일 온도 (TS1_mean)", share: 20, toward: false },
    { sensor: "FS1_mean", label: "유량 (FS1_mean)", share: 10, toward: true }]);
  assert.deepEqual(ldaTop({ reference: { version: "v" } }), []);
  assert.deepEqual(ldaTop(undefined), []);
});

test("센서 이름: 메일·화면 판단 근거에 코드 대신 한글 이름 + 코드", () => {
  const { sensorLabel } = jiti("../src/component-detail.ts");
  assert.equal(sensorLabel("TS4"), "온도 4 (TS4)");
  assert.equal(sensorLabel("EPS1"), "모터 전력 (EPS1)");
  assert.equal(sensorLabel("other"), "기타 센서");
  assert.equal(sensorLabel("XYZ"), "XYZ");
});
