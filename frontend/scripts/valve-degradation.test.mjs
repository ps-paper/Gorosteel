import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { Box3 } from "three";

const jiti = createJiti(import.meta.url);
const {
  valveParameters, valveFrame, valveMeteringStart, valveStroke, valveSeverity,
  valveComparisonEmphasis, valveComparisonPlaybackRate,
} = await jiti.import("../src/valve-degradation.ts");
const { createValveAssembly } = await jiti.import("../src/valve-model.ts");
const { valveVisualFromChecks } = await jiti.import("../src/valve-inspection.ts");

test("both exterior solenoids meet the valve body through their mounting hardware", () => {
  const valve = createValveAssembly();
  const body = valve.casing.getObjectByName("주조 밸브 바디");
  const covers = valve.casing.children.filter(object => object.name === "솔레노이드 코일 하우징");
  assert.equal(covers.length, 2);
  for (const cover of covers) {
    const chain = [body, ...["바디 밀착 씰", "솔레노이드 나사 체결 플랜지", "습식 튜브 체결 목", "코일 안쪽 고정 링", "코일 외장"]
      .map(name => cover.getObjectByName(name))];
    for (let i = 1; i < chain.length; i++) {
      assert.ok(new Box3().setFromObject(chain[i - 1]).intersectsBox(new Box3().setFromObject(chain[i])));
    }
  }
});

test("both ports follow spool travel with a closed neutral and no pre-opening flow", () => {
  const normal = valveParameters(0, "combined");
  assert.deepEqual(new Set(Object.values(normal)), new Set([0]));
  for (const time of [0, .08, 3.5, 4, 4.08, 7.5, 8]) {
    const frame = valveFrame(time, normal);
    assert.equal(frame.opening, 0);
    assert.equal(frame.supply, 0);
  }
  assert.equal(valveFrame(1, normal).position, valveStroke);
  assert.equal(valveFrame(5, normal).position, -valveStroke);
  for (const severity of Object.values(valveSeverity)) for (let t = 0; t < 8; t += .01) {
    const frame = valveFrame(t, valveParameters(severity, "combined"));
    if (Math.abs(frame.position) <= valveMeteringStart) assert.equal(frame.supply, 0);
  }
});

test("a weak return spring does not slow the energized stroke and a plugged passage does not move the spool", () => {
  const normal = valveParameters(0, "combined");
  const spring = valveParameters(1, "spring");
  const plugged = valveParameters(1, "occlusion");
  assert.equal(valveFrame(.31, spring).position, valveFrame(.31, normal).position);
  assert.ok(Math.abs(valveFrame(2.51, spring).position) > Math.abs(valveFrame(2.51, normal).position));
  for (const time of [.3, .9, 2.6, 4.9, 7]) {
    assert.equal(valveFrame(time, plugged).position, valveFrame(time, normal).position);
  }
  assert.equal(valveFrame(1, plugged).supply, 0);
  assert.equal(valveFrame(5, plugged).supply, 1);
});

test("seizure and fracture are opt-in, with separate evidence from the operational grade", () => {
  const dangerous = valveParameters(1, "combined");
  assert.equal(dangerous.fracture, 0);
  assert.equal(dangerous.seized, 0);
  assert.equal(dangerous.occluded, 0);
  assert.ok(valveFrame(1.9, dangerous).opening > 0);
  assert.ok(valveFrame(1.9, valveParameters(1, "seizure")).opening < valveFrame(1.9, dangerous).opening);
  assert.ok(valveFrame(3.5, valveParameters(1, "fracture")).position > valveMeteringStart);
});

test("inspection evidence only renders the valve mechanism that was found", () => {
  const filter = { result: "abnormal", note: "필터 차압 상승과 엘리먼트 오염 확인" };
  const healthySpring = { result: "normal", note: "복귀 스프링에 파손·피로 징후 없음" };
  assert.equal(valveVisualFromChecks({ "check-1": filter, "check-3": healthySpring }, "risk").strength, 0);
  const contamination = valveVisualFromChecks({
    "check-0": { result: "abnormal", note: "스풀 주변 오염 징후와 응답 지연 확인" }, "check-1": filter,
  }, "caution");
  const contaminationParameters = valveParameters(contamination.strength, contamination.scenario);
  assert.ok(contaminationParameters.particles > 0 && contaminationParameters.friction > 0);
  assert.equal(contaminationParameters.groove, 0);
  assert.equal(contaminationParameters.restriction, 0);
  const sticking = valveVisualFromChecks({
    "check-0": { result: "abnormal", note: "오염 조치 후에도 전환 지연과 스풀 고착이 남음" },
    "check-3": healthySpring,
  }, "risk");
  const stickingParameters = valveParameters(sticking.strength, sticking.scenario);
  assert.ok(stickingParameters.friction > contaminationParameters.friction);
  assert.equal(stickingParameters.particles, 0);
  assert.equal(stickingParameters.returnForceLoss, 0);
  assert.equal(stickingParameters.seized, 0);
  const normal = valveParameters(0, "inspection-contamination");
  const firstFlow = parameters => Array.from({ length: 204 }, (_, step) => step / 100)
    .find(time => valveFrame(time, parameters).supply > .05);
  assert.ok(firstFlow(normal) < firstFlow(contaminationParameters));
  assert.ok(firstFlow(contaminationParameters) < firstFlow(stickingParameters));
  assert.ok(valveFrame(2, stickingParameters).position < valveFrame(2, normal).position);
});

test("comparison emphasis leaves normal motion intact and separates caution from risk", () => {
  const normal = valveParameters(0, "inspection-contamination");
  const caution = valveParameters(.5, "inspection-contamination");
  const risk = valveParameters(1, "inspection-stiction");
  assert.equal(valveComparisonPlaybackRate, 2);
  assert.deepEqual(valveFrame(.7, normal, valveComparisonEmphasis), valveFrame(.7, normal));
  assert.ok(valveFrame(.55, caution, valveComparisonEmphasis).position < valveFrame(.55, caution).position);
  const beforeRelease = valveFrame(2.04 - .00001, risk, valveComparisonEmphasis);
  const afterRelease = valveFrame(2.04, risk, valveComparisonEmphasis);
  assert.ok(Math.abs(beforeRelease.position - afterRelease.position) < .001);
  assert.ok(Math.abs(afterRelease.position) < valveFrame(2.04, caution, valveComparisonEmphasis).position);
  assert.equal(afterRelease.leak, 0);

  const valve = createValveAssembly();
  valve.animate(1, .5, "inspection-contamination");
  const debris = valve.cut.getObjectByName("보어 가장자리 오염").children[0];
  const films = valve.parts[0].getObjectByName("스풀 랜드 밀착 침전물").children;
  const originalCount = debris.count;
  const originalFilms = films.filter(film => film.visible).length;
  valve.animate(1, .5, "inspection-contamination", false, valveComparisonEmphasis);
  assert.ok(originalCount > 0);
  assert.ok(originalFilms > 0 && originalFilms < films.length);
  assert.equal(debris.count, originalCount * 5);
  assert.ok(films.filter(film => film.visible).length > originalFilms);
  valve.animate(1, 1, "inspection-stiction", false, valveComparisonEmphasis);
  assert.equal(debris.count, 0);
  assert.ok(films.every(film => !film.visible));
});

test("one assembly reuses geometry across section, transparent and exploded mode and clears wear at normal", () => {
  const valve = createValveAssembly();
  const land = valve.parts[0].getObjectByName("스풀 랜드와 계량 모서리");
  const wire = valve.parts[1].getObjectByName("코일 와이어");
  const firstGeometry = wire.geometry;
  valve.setView("section");
  valve.animate(1.1, 1, "combined");
  assert.ok(land.morphTargetInfluences[0] > .7);
  assert.equal(valve.parts[0].getObjectByName("축 방향 마모 흔적").visible, true);
  valve.setView("transparent", .7);
  assert.ok(valve.casing.visible);
  valve.setView("exploded", .78, 1);
  valve.animate(2, 1, "fracture", true);
  assert.equal(wire.geometry, firstGeometry);
  assert.ok(valve.parts[0].position.z > 0);
  valve.setView("section");
  valve.animate(3, 0, "combined");
  assert.equal(land.morphTargetInfluences[0], 0);
  assert.equal(valve.parts[0].getObjectByName("축 방향 마모 흔적").visible, false);
});
