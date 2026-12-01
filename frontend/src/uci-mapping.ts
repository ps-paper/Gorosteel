import rows from "./uci-replay.json";

export const rigId = "HYD-01";
export type RigId = typeof rigId;
export type ReplayCycle = (typeof rows)[number];
export const replayCycles: readonly ReplayCycle[] = rows;

export function totalCycles(rig: RigId) {
  return rig === rigId ? rows.length : 0;
}

export function sourceCycleId(rig: RigId, localCycle: number) {
  if (!Number.isInteger(localCycle) || localCycle < 1 || localCycle > totalCycles(rig))
    return undefined;
  return localCycle - 1;
}

export function localCycleOf(rig: RigId, sourceId: number) {
  const local = sourceId + 1;
  return sourceCycleId(rig, local) === sourceId ? local : undefined;
}

export function getRigCycle(rig: RigId, localCycle: number) {
  const id = sourceCycleId(rig, localCycle);
  return id === undefined ? undefined : rows[id];
}
