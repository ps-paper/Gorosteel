import { useEffect, useMemo, useState } from "react";
import { maintenanceConfig } from "./maintenance-dataset";
import type { Observation } from "./maintenance-simulation";
import { equipment, getComponents } from "./monitoring";
import type { RigData, Series } from "./monitoring";
import { replayCycles, rigId } from "./uci-mapping";

/**
 * 가상 운전을 시작하기 전의 '정상 운전' 피드.
 * UCI 원본 중 네 부품이 모두 기준 상태(정상)이고 안정 플래그가 0인 실제 Cycle만 순환한다.
 * 화면 값은 실측 원본이며, 열화·경보·정비 기록은 만들지 않는다.
 */
export const normalRows = replayCycles.filter(row =>
  row.labels[4] === 0 && equipment.every((item, index) => row.labels[index] === item.baseline));

const historyLimit = 600;

/** tick번째 정상 Cycle까지의 관측 이력. history[cycle - 1]이 해당 Cycle이다. */
export function normalFeedHistory(tick: number): Observation[] {
  const count = (tick % historyLimit) + 1;
  return Array.from({ length: count }, (_, index) => ({
    cycle: index + 1,
    source: normalRows[(index * 37) % normalRows.length].id,
    models: {},
  }));
}

export function normalRig(observation: Observation): RigData | undefined {
  const row = replayCycles[observation.source];
  if (!row) return undefined;
  const components = getComponents(row.labels).map(item => ({ ...item, severity: "normal" as const }));
  return {
    rigId, rigName: "유압 설비 1호기",
    localCycle: observation.cycle, sourceCycleId: row.id,
    totalCycles: maintenanceConfig.cycles,
    activeAlerts: 0,
    values: row.values, components,
    overallSeverity: "normal",
    sourceMode: "maintenance",
    series: Object.fromEntries(Object.entries(row.values).map(([id, value]) => [id, [value]])) as Series,
    priority: [],
  };
}

/** active일 때 intervalMs마다 정상 Cycle을 하나씩 진행한다. */
export function useNormalFeed(active: boolean, intervalMs = 2000) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active || !normalRows.length) return;
    const timer = window.setInterval(() => setTick(value => value + 1), intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
  return useMemo(() => {
    if (!active || !normalRows.length) return undefined;
    const history = normalFeedHistory(tick);
    const observation = history[history.length - 1];
    const rig = normalRig(observation);
    return rig && { history, observation, rig };
  }, [active, tick]);
}

export type NormalFeed = NonNullable<ReturnType<typeof useNormalFeed>>;
