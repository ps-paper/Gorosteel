// 시뮬레이션 통계 (헤드리스): 실제 화면 엔진 + 실제 모델 피드로 N회 90일 운전을 돌려 경보·위험·부품 대기 통계를 낸다.
// 사용: node scripts/simulation-stats.mjs <frontend 폴더 절대경로> <model-feed.json> <회수> <regular|manual>
//   model-feed.json = 백엔드 GET /api/rigs/HYD-01/model-feed 응답 저장본
//   regular = 작업자가 수동 정비 안 함(정기점검만), manual = 화면 흐름대로 점검 보고서 작성·발주·정비
//   불변 조건(부품 대기 중 정비 금지, 재고 음수 금지, 관찰 단계 정기점검 복구 금지)을 어기면 violations에 적는다.
import fs from "node:fs";
import { createRequire } from "node:module";

const [dir, feedPath, runsArg, policy = "regular"] = process.argv.slice(2);
const require = createRequire(dir + "/package.json");
const { createJiti } = require("jiti");
const jiti = createJiti(dir + "/scripts/x.mjs");
const src = dir + "/src/";
const sim = await jiti.import(src + "maintenance-simulation.ts");
const report = await jiti.import(src + "inspection-report.ts");
const { sourceRow, maintenanceExperimentStatus } = await jiti.import(src + "maintenance-dataset.ts");
const { equipment } = await jiti.import(src + "monitoring.ts");
const { spareParts, partInScenario, sparePart } = await jiti.import(src + "spare-parts.ts");
const { parseSimulationModelFeed, frameForRun } = await jiti.import(src + "simulation-model-feed.ts");
const feed = parseSimulationModelFeed(JSON.parse(fs.readFileSync(feedPath, "utf8")));
const runs = Number(runsArg);
const isNew = typeof sim.partStock === "function";

const stats = { completed: 0, notCompleted: [], errors: [], alertsPerRun: [], zeroAlert: 0,
  risk: { cooler: 0, valve: 0, pump: 0, accumulator: 0 }, caution: { cooler: 0, valve: 0, pump: 0, accumulator: 0 },
  runsWithRisk: 0, waits: 0, waitDays: 0, waitRisk: 0, waitRiskDays: 0, keptObserve: 0, inspectionFailedEvents: 0,
  manualRepairs: 0, manualOrders: 0, retries: 0, byScenario: {}, violations: [] };
stats.alertTotal = 0;
stats.heldAccObservations = 0;
stats.runsWithHeldAcc = 0;
stats.pumpPhysicalRiskObservations = 0;
stats.runsWithPumpPhysicalRisk = 0;
stats.pumpWaits = 0;
stats.pumpWaitRisk = 0;
const retries = {};
const violation = (seed, message) => stats.violations.length < 30 && stats.violations.push(`seed ${seed}: ${message}`);

function manualStep(run, at) {
  // Operator mirrors the UI: open the report, confirm evidence, order missing parts, repair when possible.
  const ranked = sim.rankMaintenance(run).map(entry => entry.event)
    .filter(event => (event.level === "risk" || sim.requiresMaintenance(event)) && sim.canRequestRepair(run, event));
  for (const alert of ranked) {
    let saved = run.inspectionReports?.find(item => item.alertId === alert.id);
    const fresh = report.newInspectionReport(run, alert, 1, at);
    const evidence = report.reportEvidence(run, alert);
    saved = { ...(saved ?? fresh), evidence, draft: { ...(saved ?? fresh).draft, ...report.automaticInspection(run, alert),
      reviewedCycle: evidence.cycle, reviewedLevel: evidence.level, step: 3 } };
    run = report.storeInspectionReport(run, saved);
    const block = report.inspectionBlock(run, alert, saved);
    if (!block) {
      const next = report.submitInspection(run, saved.id, at, false);
      if (next !== run && next.status === "MAINTENANCE_VERIFYING") { stats.manualRepairs++; return sim.verifyRepair(next, at + 1, lookupFor(next)); }
    } else if (/재고로 부품을 확보할 수 없습니다/.test(block)) {
      const ordered = report.orderInspectionParts(run, saved.id, at);
      if (ordered !== run) { stats.manualOrders++; run = ordered; }
    }
  }
  return run;
}
let lookupFor;

for (let seed = 1; seed <= runs; seed++) {
  try {
    let run = { ...sim.createMaintenanceRun(`s${seed}`, seed, 1000, feed.version), referenceVersion: feed.referenceVersion };
    lookupFor = r => source => frameForRun(feed, source, r.modelVersion, r.referenceVersion);
    let at = 1000;
    for (let guard = 0; guard < 5000; guard++) {
      at += 100;
      const lookup = lookupFor(run);
      if (run.status === "COMPLETED" || run.status === "STOPPED") break;
      if (run.status === "RUNNING") {
        const before = run.observations.length;
        run = sim.advanceMaintenanceBatch(run, 1, at, lookup);
        if (run.status === "RUNNING" && run.observations.length === before) throw new Error("no progress while RUNNING");
      } else if (run.status === "MAINTENANCE_VERIFYING") run = sim.verifyRepair(run, at, lookup);
      else if (run.status === "AUTO_INSPECTING") {
        const before = run.automaticInspection.before;
        const next = sim.completeAutomaticInspection(run, at, lookup);
        if (isNew && next.automaticInspection?.after) {
          for (const [index, item] of equipment.entries()) {
            const physical = maintenanceExperimentStatus(item, sourceRow(before.source).labels[index]);
            const flagged = run.alerts.some(alert => alert.part === item.id && alert.resolvedAt === undefined) ||
              ["caution", "risk"].includes(before.models[item.id]?.predicted) || before.models[item.id]?.safetyStop;
            if (physical === "observe" && !flagged && next.automaticInspection.restored.includes(item.id)) violation(seed, `observe ${item.id} restored`);
            if (physical === "observe" && !flagged) stats.keptObserve++;
          }
        }
        run = next;
      } else if (run.status === "INSPECTION_FAILED") { stats.inspectionFailedEvents++; run = sim.retryAutomaticInspection(run, at); }
      else if (run.status === "PAUSED" || run.status === "MAINTENANCE_REQUIRED") {
        const before = run;
        if (policy === "manual") run = manualStep(run, at);
        if (run.status === "MAINTENANCE_VERIFYING") continue;
        if (run.status === "PAUSED") run = sim.setMaintenancePaused(run, false, at);
        else if (run.status === "MAINTENANCE_REQUIRED") {
          if (run.issue && policy === "manual") {
            // The UI offers "복구 확인 다시 실행" after a failed verification.
            const reportWithRetry = run.inspectionReports?.find(item => item.submissions.length &&
              run.alerts.find(alert => alert.id === item.alertId)?.resolvedAt === undefined);
            retries[seed] = (retries[seed] ?? 0) + 1;
            if (reportWithRetry && retries[seed] <= 3) {
              const next = report.submitInspection(run, reportWithRetry.id, at, true);
              if (next !== run) { stats.retries++; run = next; continue; }
            }
          }
          if (run.issue) throw new Error("stuck with issue: " + run.issue);
          run = sim.setMaintenancePaused(run, false, at);
          if (run === before) throw new Error("stuck in MAINTENANCE_REQUIRED");
        }
      } else throw new Error("unknown status " + run.status);
      // Invariants.
      if (isNew) {
        for (const alert of run.alerts) if (alert.waitingParts && alert.resolvedAt !== undefined) violation(seed, "resolved alert still waiting");
        for (const repair of run.repairs) {
          const alert = run.alerts.find(item => item.id === repair.alertId);
          if (alert?.waitingParts && repair.at > 0 && alert.resolvedAt === undefined && repair.result === "confirmed") violation(seed, "repaired while waiting");
        }
        for (const part of spareParts.parts) {
          const used = (run.inspectionReports ?? []).flatMap(r => r.submissions).flatMap(s => s.parts).filter(e => e.part.partId === part.partId).reduce((n, e) => n + e.qty, 0)
            + (run.regularPartUses ?? []).filter(e => e.partId === part.partId).reduce((n, e) => n + e.qty, 0);
          const received = [...(run.inspectionReports ?? []).flatMap(r => r.orders ?? []), ...run.regularOrders ?? []]
            .filter(o => o.partId === part.partId && o.arrivalCycle <= run.observations.length).reduce((n, o) => n + o.qty, 0);
          const initial = partInScenario(sparePart(part.partId), run.inspectionStockScenario, 0, 0).stock.available;
          if (used > initial + received) violation(seed, `${part.partId} used ${used} > stock ${initial}+${received}`);
        }
      }
    }
    if (run.status === "COMPLETED") stats.completed++; else stats.notCompleted.push(`${seed}:${run.status}:${run.observations.length}`);
    const alertCount = run.alerts.length;
    stats.alertTotal += alertCount;
    stats.alertsPerRun.push(alertCount);
    const heldAcc = run.observations.filter(o => o.models?.accumulator?.held).length;
    stats.heldAccObservations += heldAcc;
    if (heldAcc) stats.runsWithHeldAcc++;
    const pumpRisk = run.observations.filter(o => sourceRow(o.source)?.labels[2] === 2).length;
    stats.pumpPhysicalRiskObservations += pumpRisk;
    if (pumpRisk) stats.runsWithPumpPhysicalRisk++;
    const pumpWaits = run.partWaits?.filter(w => w.part === "pump") ?? [];
    stats.pumpWaits += pumpWaits.length;
    stats.pumpWaitRisk += pumpWaits.filter(w => w.riskAt !== undefined).length;
    if (!alertCount) stats.zeroAlert++;
    let anyRisk = false;
    for (const event of run.events) {
      if (event.kind === "risk" && event.part) { stats.risk[event.part]++; anyRisk = true; }
      if (event.kind === "caution" && event.part) stats.caution[event.part]++;
    }
    if (anyRisk) stats.runsWithRisk++;
    if (isNew) {
      const w = sim.partsWaitSummary(run);
      stats.waits += w.count; stats.waitDays += w.days; stats.waitRisk += w.risk; stats.waitRiskDays += w.riskDays;
      const s = stats.byScenario[run.inspectionStockScenario] ??= { runs: 0, waits: 0, waitDays: 0, waitRisk: 0, waitRiskDays: 0, valveRisk: 0 };
      s.runs++; s.waits += w.count; s.waitDays += w.days; s.waitRisk += w.risk; s.waitRiskDays += w.riskDays;
      s.valveRisk += run.events.filter(event => event.kind === "risk" && event.part === "valve").length;
      for (const alert of run.alerts) if (alert.waitingParts && alert.resolvedAt === undefined && run.observations.length >= alert.waitingParts.arrivalCycle)
        violation(seed, "arrival passed but still waiting");
    }
  } catch (error) {
    stats.errors.push(`seed ${seed}: ${error.message}`);
  }
}
const dist = { 0: 0, 1: 0, 2: 0, "3+": 0 };
for (const n of stats.alertsPerRun) dist[n >= 3 ? "3+" : n]++;
console.log(JSON.stringify({ engine: isNew ? "new" : "base(#46)", policy, runs, completed: stats.completed,
  notCompleted: stats.notCompleted.slice(0, 10), notCompletedCount: stats.notCompleted.length, errors: stats.errors.slice(0, 10), errorCount: stats.errors.length,
  alertsPerRun: dist, zeroAlertPct: +(100 * stats.zeroAlert / runs).toFixed(1), runsWithRiskPct: +(100 * stats.runsWithRisk / runs).toFixed(1),
  cautionEvents: stats.caution, riskEvents: stats.risk, inspectionFailedEvents: stats.inspectionFailedEvents,
  keptObserve: stats.keptObserve, waits: stats.waits, waitDays: stats.waitDays, waitRisk: stats.waitRisk, waitRiskDays: stats.waitRiskDays,
  manualRepairs: stats.manualRepairs, manualOrders: stats.manualOrders, retries: stats.retries, byScenario: stats.byScenario,
  alertTotal: stats.alertTotal, heldAccObservations: stats.heldAccObservations, runsWithHeldAcc: stats.runsWithHeldAcc,
  pumpPhysicalRiskObservations: stats.pumpPhysicalRiskObservations,
  runsWithPumpPhysicalRisk: stats.runsWithPumpPhysicalRisk, pumpWaits: stats.pumpWaits,
  pumpWaitRisk: stats.pumpWaitRisk, violations: stats.violations }, null, 1));
