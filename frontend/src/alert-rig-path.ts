import type { MaintenanceAlert, MaintenanceRun } from "./maintenance-simulation";
import { rigId } from "./uci-mapping";

export function alertSnapshot(run: MaintenanceRun, alert: MaintenanceAlert) {
  let source = alert.source;
  let cycle = alert.cycle;
  let at = alert.at;
  if (alert.level === "risk") {
    const riskFrame = run.deferrals?.find(entry => entry.alertId === alert.id)?.riskAt;
    const risk = run.events.find(event =>
      event.kind === "risk" && event.part === alert.part && event.at >= alert.at &&
      event.cycle >= alert.cycle && event.at <= (alert.resolvedAt ?? Infinity));
    if (riskFrame) {
      source = riskFrame.source;
      cycle = riskFrame.cycle;
      return { source, cycle, frame: riskFrame };
    } else if (risk && (risk.cycle > alert.cycle || risk.at > alert.at)) {
      const repair = run.repairs.find(entry => entry.at === risk.at && entry.before.cycle === risk.cycle);
      source = risk.source ?? repair?.after?.source ?? run.observations[risk.cycle - 1]?.source ?? alert.source;
      cycle = risk.cycle;
      at = risk.at;
    }
  }
  const matches = (frame: MaintenanceRun["observations"][number] | undefined) => frame?.cycle === cycle && frame.source === source;
  const recovery = run.repairs.find(repair => repair.at === at && matches(repair.after))?.after;
  const original = run.observations[cycle - 1];
  const frame = recovery ?? (matches(original) ? original : undefined);
  return { source, cycle, frame };
}

export function alertRigPath(run: MaintenanceRun, alert: MaintenanceAlert) {
  const { source, cycle } = alertSnapshot(run, alert);
  const query = new URLSearchParams({ sourceCycle: String(source + 1), cycle: String(cycle), level: alert.level,
    runId: run.id, alertId: alert.id });
  return `/rig/${rigId}/alerts/${alert.part}?${query}`;
}
