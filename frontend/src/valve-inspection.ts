import { automaticInspection } from "./inspection-report";
import type { InspectionDraft } from "./inspection-report";
import type { MaintenanceAlert, MaintenanceRun } from "./maintenance-simulation";
import { cleanValve, valveSeverity } from "./valve-degradation";
import type { ValveInspectionVisual } from "./valve-degradation";

export function valveVisualFromChecks(checks: InspectionDraft["checks"], level: MaintenanceAlert["level"]): ValveInspectionVisual {
  const spool = checks["check-0"];
  if (spool?.result === "abnormal" && typeof spool.note === "string") {
    if (spool.note.includes("고착")) return { strength: valveSeverity[level], scenario: "inspection-stiction", note: spool.note };
    if (spool.note.includes("오염")) return { strength: valveSeverity[level], scenario: "inspection-contamination", note: spool.note };
  }
  const spring = checks["check-3"];
  if (spring?.result === "abnormal") return { strength: valveSeverity[level], scenario: "inspection-spring", note: spring.note };
  return cleanValve;
}

export function valveInspectionVisual(run?: MaintenanceRun): ValveInspectionVisual {
  const alert = run?.alerts.filter(item => item.part === "valve" && item.resolvedAt === undefined).at(-1);
  return run && alert ? valveAlertVisual(run, alert) : cleanValve;
}

export function valveAlertVisual(run: MaintenanceRun, alert: MaintenanceAlert): ValveInspectionVisual {
  const report = run.inspectionReports?.find(item => item.alertId === alert.id);
  const checks = report && (report.draft.reviewedLevel ?? report.evidence.level) === alert.level && Object.keys(report.draft.checks).length
    ? report.draft.checks
    : automaticInspection(run, alert).checks;
  return valveVisualFromChecks(checks, alert.level);
}
