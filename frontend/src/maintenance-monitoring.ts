import { maintenanceConfig, maintenanceExperimentStatus, sourceRow } from "./maintenance-dataset";
import { activeMaintenanceAlerts, currentObservation, maintenanceStatus, rankMaintenance } from "./maintenance-simulation";
import type { MaintenanceRun, RunStatus } from "./maintenance-simulation";
import { getComponents } from "./monitoring";
import type { RigData, Series } from "./monitoring";
import { rigId } from "./uci-mapping";

export const operatingStatus: Record<RunStatus, string> = {
  IDLE: "운전 대기",
  RUNNING: "운전 중",
  PAUSED: "일시정지",
  MAINTENANCE_REQUIRED: "운전 정지 · 예방점검 대기",
  MAINTENANCE_VERIFYING: "운전 정지 · 복구 검증",
  AUTO_INSPECTING: "자동 정기점검 중",
  INSPECTION_FAILED: "정기점검 실패 · 추가 확인 필요",
  COMPLETED: "운전 완료",
  STOPPED: "운전 종료",
};

export function virtualDuration(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440}일`;
  return `${Math.floor(minutes / 1440)}일 ${Math.floor(minutes % 1440 / 60)}시간 ${Math.floor(minutes % 60)}분`;
}

export function monitoringRig(run: MaintenanceRun | undefined): RigData | undefined {
  if (!run) return undefined;
  const observation = currentObservation(run);
  const row = sourceRow(observation?.source);
  if (!observation || !row) return undefined;
  const components = getComponents(row.labels).map((item, index) => ({
    ...item,
    severity: maintenanceStatus(run, index) ?? maintenanceExperimentStatus(item, item.value),
  }));
  const activeAlerts = activeMaintenanceAlerts(run);
  return {
    rigId, rigName: "유압 설비 1호기",
    localCycle: observation.cycle, sourceCycleId: row.id,
    totalCycles: run.timing?.totalCycles ?? maintenanceConfig.cycles,
    activeAlerts: activeAlerts.length,
    values: row.values, components,
    overallSeverity: activeAlerts.some(alert => alert.level === "risk") ? "risk"
      : activeAlerts.length ? "caution" : "normal",
    sourceMode: "maintenance",
    series: Object.fromEntries(Object.entries(row.values).map(([id, value]) => [id, [value]])) as Series,
    priority: rankMaintenance(run).flatMap(({ event }) => components.filter(item => item.id === event.part)),
  };
}
