import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  acknowledge,
  averageSeries,
  createRun,
  endRun,
  recordInspection,
  respond,
  startInspection,
  tick,
  training,
  visibleEvents,
} = await jiti.import("../src/simulation.ts");
const { rigId, totalCycles, sourceCycleId, localCycleOf, getRigCycle } =
  await jiti.import("../src/uci-mapping.ts");
const { createUciRun, seekUci, toggleUci } = await jiti.import("../src/rig-playback.ts");
const { cycles, loadRigData, getComponents, activeRiskIncidents, riskIncidents } = await jiti.import("../src/monitoring.ts");
const replay = JSON.parse(readFileSync(new URL("../src/uci-replay.json", import.meta.url)));
const { componentCohorts, pearson, recentRange, summarize } =
  await jiti.import("../src/sensor-statistics.ts");

test("dashboard windows end at the selected cycle and single degradation uses only eligible profiles", () => {
  assert.deepEqual(recentRange(1), { start: 1, end: 1 });
  assert.deepEqual(recentRange(61), { start: 2, end: 61 });
  assert.deepEqual(recentRange(2205), { start: 2146, end: 2205 });
  const normal = [100, 100, 0, 130];
  for (const [index, id] of ["cooler", "valve", "pump", "accumulator"].entries()) {
    const cohorts = componentCohorts(id);
    const expected = replay.filter(row =>
      row.labels[4] === 0 && normal.every((label, i) => i === index || row.labels[i] === label));
    assert.deepEqual(cohorts.isolated, expected);
    assert.equal(cohorts.stages.reduce((sum, stage) => sum + stage.isolated.length, 0), expected.length);
    for (const stage of cohorts.stages) {
      assert.ok(stage.isolated.every(row => row.labels[index] === stage.value));
      assert.ok(stage.combined.every(row => row.labels[4] === 0 && row.labels[index] === stage.value &&
        normal.some((label, i) => i !== index && row.labels[i] !== label)));
    }
  }
});

test("descriptive statistics keep extremes, omit missing values, and handle unavailable comparisons", () => {
  assert.deepEqual(summarize([4, 2, 3, 1, NaN]), {
    count: 4, mean: 2.5, std: Math.sqrt(1.25), min: 1, max: 4, q1: 1.75, median: 2.5, q3: 3.25,
  });
  assert.equal(summarize([]), undefined);
  const sample = [1, 2, 10].map(value => ({ features: { PS1_mean: value, PS2_mean: -value } }));
  assert.equal(pearson(sample, "PS1_mean", "PS2_mean"), -1);
  assert.equal(pearson(sample.slice(0, 1), "PS1_mean", "PS2_mean"), undefined);
});
const start = (scenario) =>
  tick({
    ...createRun({ scenario, mode: "training", rig: "HYD-01", load: "standard" }, "test"),
    status: "running",
  });

for (const scenario of Object.keys(training)) {
  test(`${scenario} normal operation, sustained alert and unaddressed escalation`, () => {
    let run = start(scenario);
    assert.equal(run.frames.at(-1).level, "normal");
    assert.equal(run.frames.at(-1).cycle, 1);
    while (run.status !== "ended") run = tick(run);
    const sign = run.events.find((e) => e.kind === "sign");
    const caution = run.events.find((e) => e.kind === "caution");
    const risk = run.events.find((e) => e.kind === "risk");
    assert.ok(sign.cycle < caution.cycle && caution.cycle < risk.cycle);
    assert.ok(risk.reason.includes("이동평균"));
    assert.equal(run.events.find((e) => e.kind === "missed").cycle, risk.cycle);
    assert.equal(run.events.at(-1).result, "이상 상태 지속");
  });

  test(`${scenario} acknowledgment, checklist, repair and sensor-based recovery`, () => {
    let run = start(scenario);
    while (!run.alert && run.status !== "ended") run = tick(run);
    assert.equal(startInspection(run), run);
    const history = run.frames;
    run = startInspection(acknowledge(run));
    assert.equal(run.frames, history);
    assert.equal(run.frames.at(-1).level, "caution");
    assert.equal(recordInspection(run), run);
    run = recordInspection({
      ...run,
      finding: "정비 필요",
      items: run.items.map((item) => ({ ...item, done: true })),
    });
    const untreated = tick(respond(run, "defer"));
    run = respond(run, "repair");
    assert.equal(run.frames, history);
    run = tick(run);
    assert.ok(run.frames.at(-1).progress < untreated.frames.at(-1).progress);
    assert.equal(run.frames.at(-1).level, "caution");
    while (run.frames.at(-1).level !== "normal" && run.status !== "ended") run = tick(run);
    assert.equal(run.frames.at(-1).level, "normal");
    assert.equal(endRun(run).events.at(-1).result, "정상 복귀 확인");
  });
}

test("official UCI replay preserves order, all labels and dashboard aggregate values", () => {
  assert.equal(replay.length, 2205);
  for (const [i, row] of replay.entries()) {
    assert.equal(row.id, i);
    assert.equal(row.labels.length, 5);
    assert.equal(Object.values(row.values).length, 6);
    assert.ok(Object.values(row.values).every(Number.isFinite));
    assert.deepEqual(Object.keys(row.features).sort(), [
      "CE_mean", "CP_mean", "EPS1_mean", "FS1_mean", "FS2_mean", "PS1_mean", "PS1_std",
      "PS2_mean", "PS2_std", "SE_mean", "TS1_mean", "TS2_mean", "VS1_mean",
    ]);
    assert.ok(Object.values(row.features).every(Number.isFinite));
  }
  for (const cycle of cycles) {
    const row = replay[cycle.id - 1];
    assert.deepEqual(row.labels.slice(0, 4), cycle.labels);
    for (const [id, value] of Object.entries(averageSeries(cycle.series))) {
      assert.ok(Math.abs(row.values[id] - value) < 0.00000001);
    }
  }
  const seen = [];
  assert.equal(rigId, "HYD-01");
  const [first, last, length] = [0, 2204, 2205];
  for (const rig of [rigId]) {
    assert.equal(totalCycles(rig), length);
    assert.equal(sourceCycleId(rig, 1), first);
    assert.equal(sourceCycleId(rig, length), last);
    assert.equal(sourceCycleId(rig, 0), undefined);
    assert.equal(sourceCycleId(rig, length + 1), undefined);
    assert.equal(localCycleOf(rig, first - 1), undefined);
    assert.equal(localCycleOf(rig, last + 1), undefined);
    let run = toggleUci(createUciRun(rig), rig);
    assert.equal(run.frames[0].source.id, first);
    assert.ok(run.frames[0].evidence.every((item) => item.previousDelta === 0));
    assert.deepEqual(run.frames[0].source.labels, replay[first].labels);
    assert.deepEqual(loadRigData().components, getComponents(replay[first].labels));
    while (run.status !== "ended") run = tick(run);
    assert.equal(run.frames.length, length);
    assert.equal(run.frames.at(-1).source.id, last);
    assert.equal(tick(run), run);
    assert.equal(toggleUci(run, "new"), run);
    assert.equal(run.events.at(-1).result, "실험 데이터 재생 종료");
    for (const frame of run.frames) {
      assert.equal(frame.source.id, first + frame.cycle - 1);
      assert.equal(localCycleOf(rig, frame.source.id), frame.cycle);
      assert.deepEqual(frame.source, replay[frame.source.id]);
      assert.equal(getRigCycle(rig, frame.cycle), frame.source);
      const current = loadRigData(frame.cycle);
      assert.deepEqual(current.values, frame.values);
      assert.equal(current.components.length, 4);
      assert.equal(current.overallSeverity, frame.level);
      seen.push(frame.source.id);
    }
    assert.ok(run.events.every((e) => e.rig === rig && e.sourceCycleId === first + e.cycle - 1));
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 2205 }, (_, i) => i),
  );
});

test("seek uses the shared position and preserves recorded grades without emitting alerts", () => {
  const full = seekUci(createUciRun(rigId), 2205);
  assert.equal(full.frames.at(-1).source.id, 2204);
  const levels = new Set();
  for (const frame of full.frames) {
    const current = loadRigData(frame.cycle);
    levels.add(frame.level);
    const expected = current.components.filter(item => item.severity === "risk").map(item => item.id);
    assert.deepEqual(activeRiskIncidents(frame.cycle).map(item => item.component).sort(), expected.sort());
    assert.equal(current.activeAlerts, 0);
    assert.equal(Boolean(frame.level === "risk"), expected.length > 0);
  }
  // Decision D15: four grades, so valve 90% and accumulator 115 bar replay as observe.
  assert.deepEqual([...levels].sort(), ["caution", "normal", "observe", "risk"]);
  assert.ok(full.frames.some(frame => activeRiskIncidents(frame.cycle).length > 1));
  const events = visibleEvents(full);
  assert.deepEqual(events, []);
  for (const event of riskIncidents) {
    assert.ok(!activeRiskIncidents(event.start - 1).some(item => item.component === event.component));
    assert.ok(!activeRiskIncidents(event.end + 1).some(item => item.component === event.component));
  }
  const rewind = seekUci(full, 1);
  assert.equal(rewind.frames.at(-1).source.id, 0);
  assert.deepEqual(visibleEvents(seekUci(rewind, 2205)), events);
  assert.equal(seekUci(rewind, 2206), rewind);
  assert.equal(seekUci(rewind, 1.1), rewind);
});

test("original playback after rewind preserves readings without creating alarms", () => {
  let run = toggleUci(createUciRun(rigId), "test");
  while (run.frames.length < 50) run = tick(run);
  const frames = run.frames;
  const rewound = seekUci(run, 1);
  let continued = toggleUci(rewound, "new");
  while (continued.frames.length < frames.length) continued = tick(continued);
  assert.deepEqual(continued.frames, frames);
  assert.equal(continued.alert, undefined);
  assert.ok(visibleEvents(continued).every(event => event.kind === "start"));
});
