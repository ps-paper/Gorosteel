import { detailSpecs } from "./component-detail";
import { indicators } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { referenceRange, summarize } from "./sensor-statistics";
import { equipment, classify } from "./monitoring";
import type { ComponentId } from "./monitoring";
import { replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";

// Time assumption (decision D13, 12/7): one virtual Cycle = one day, i.e. one representative 60-second
// measurement per day. The original UCI cycle is still 60 seconds; screens label day values as virtual.
export const maintenanceConfig = {
  cycles: 90,
  cyclesPerDay: 1,
  minutesPerCycle: 1_440,
  inspectionInterval: 14,
  speeds: [
    { rate: 1, label: "X1" },
    { rate: 2, label: "X2" },
    { rate: 3, label: "X3" },
    { rate: 4, label: "X4" },
  ],
  defaultPlaybackRate: 4,
  basePlaybackIntervalMs: 1000,
  observationCycles: 5,
  // Safety margin unit for deferring to the next regular inspection (decision 12/8, option C): 1 day,
  // doubled when evidence is weak or health is below the P-F midpoint. It used to be the 5-cycle
  // observation window, which meant 1 hour under the old 12-minute cycle but 5 days after D13 (1 Cycle =
  // 1 day); the RUL lower bound already subtracts the detection delay, so a 5~10 day margin double-counted.
  safetyMarginCycles: 1,
  economicImportance: { cooler: 1, valve: 3, pump: 4, accumulator: 2 },
  policyVersion: "v9.0",
  baselineVersion: "all-normal-stable-min-max-v1",
  weights: [0, 15, 35, 35, 15],
  simultaneousChance: 0.3,
  datasetVersion: "uci-447-replay-v1",
  // Stage lengths of the UCI experiment, which are also the P-F intervals in the RUL results:
  // pump leakage 1 lasts 41 cycles; valve 90% and 80% last 10 cycles each.
  progression: { pumpCautionToRisk: 41, valveObserveToCaution: 10, valveCautionToRisk: 10 },
} as const;

export const operatingMinutes = (cycles: number) => cycles * maintenanceConfig.minutesPerCycle;
export const cycleIntervalMs = (speed: number) => maintenanceConfig.basePlaybackIntervalMs / speed;

export const normalLabels = equipment.map(item => item.baseline);
export function maintenanceExperimentStatus(item: (typeof equipment)[number], label: number) {
  return classify(item, label);
}

const groupKey = (labels: readonly number[]) => labels.slice(0, equipment.length).join("/");
export const conditionCounts: Record<string, [number, number]> = {};
const groups = new Map<string, ReplayCycle[]>();
const exactKeys = ["PS1_mean", "PS2_mean", "FS1_mean", "TS1_mean", "VS1_mean", "EPS1_mean"] as const;
for (const row of replayCycles) {
  const counts = conditionCounts[groupKey(row.labels)] ??= [0, 0];
  if (row.labels[4] === 0 || row.labels[4] === 1) counts[row.labels[4]]++;
  if (row.labels[4] !== 0 || !equipment.every((item, i) => detailSpecs[item.id].levels.includes(row.labels[i])) ||
      !exactKeys.every(key => Number.isFinite(row.features[key]))) continue;
  const key = groupKey(row.labels);
  const group = groups.get(key);
  if (group) group.push(row);
  else groups.set(key, [row]);
}
export const stableConditionCounts = Object.fromEntries([...groups].map(([key, rows]) => [key, rows.length]));
export const normalRows = groups.get(groupKey(normalLabels)) ?? [];
export const sensorBaselines = Object.fromEntries((Object.keys(indicators) as Indicator[]).map(metric =>
  [metric, summarize(normalRows.map(row => row.features[metric]))])) as Record<Indicator, ReturnType<typeof summarize>>;
// Per-part normal reference for inspection: stable cycles where that part is at its normal level (other parts in
// any state), 5~95% interval. The all-four-normal group above has only 10 consecutive stable cycles; its min~max
// was so narrow that 62~97% of truly normal cycles fell outside it (frontend evaluation 12/8).
const stableRows = [...groups.values()].flat();
export const partSensorBaselines = Object.fromEntries(equipment.map((item, index) => {
  const rows = stableRows.filter(row => row.labels[index] === item.baseline);
  return [item.id, Object.fromEntries((Object.keys(indicators) as Indicator[]).map(metric =>
    [metric, referenceRange(rows.map(row => row.features[metric]))]))];
})) as Record<ComponentId, Record<Indicator, ReturnType<typeof referenceRange>>>;
const baseline = normalRows;
export function randomFrom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function sourceRow(id: number | undefined) {
  if (id === undefined || !Number.isInteger(id) || replayCycles[id]?.id !== id) return undefined;
  return replayCycles[id];
}

export function selectStableRow(labels: readonly number[], seed: number, previous?: ReplayCycle, continueBlock = true) {
  const key = groupKey(labels);
  const group = groups.get(key);
  if (!group?.length) return undefined;
  const random = randomFrom(seed);
  // Symmetric adjacent moves preserve the uniform distribution within each condition.
  if (continueBlock && previous && group.includes(previous)) {
    const draw = random();
    if (draw < 0.8) {
      const adjacent = sourceRow(previous.id + (draw < 0.4 ? -1 : 1));
      return adjacent && group.includes(adjacent) ? adjacent : previous;
    }
  }
  return group[Math.floor(random() * group.length)];
}

export type Episode = { id: string; part: ComponentId; observation?: number; caution: number; risk?: number };

export function conditionAt(episodes: readonly Episode[], cycle: number, cleared: readonly string[] = []) {
  return equipment.map(item => {
    const episode = activeEpisode(episodes, item.id, cycle);
    if (!episode || cleared.includes(episode.id)) return item.baseline;
    const severity = episode.risk !== undefined && cycle >= episode.risk ? "risk" : cycle >= episode.caution ? "caution" : "observe";
    return detailSpecs[item.id].levels.find(value => maintenanceExperimentStatus(item, value) === severity) ?? item.baseline;
  });
}

export function activeEpisode(episodes: readonly Episode[], part: ComponentId, cycle: number) {
  for (let i = episodes.length - 1; i >= 0; i--) {
    const event = episodes[i];
    if (event.part === part && cycle >= (event.observation ?? event.caution)) return event;
  }
  return undefined;
}

// Validate every combination of allowed stages and prior repairs before assigning dates.
const candidatesByCount: ComponentId[][][] = Array.from({ length: equipment.length + 1 }, () => []);
for (let mask = 1; mask < 1 << equipment.length; mask++) {
  const selected = equipment.filter((_, index) => mask & (1 << index));
  const supported = (index: number, labels: number[]): boolean => {
    if (index === equipment.length) return groups.has(groupKey(labels));
    const item = equipment[index];
    const levels = selected.includes(item) ? detailSpecs[item.id].levels : [item.baseline];
    return levels.every(value => supported(index + 1, [...labels, value]));
  };
  if (supported(0, [])) candidatesByCount[selected.length].push(selected.map(item => item.id));
}
export const supportedFaultCounts = candidatesByCount.flatMap((sets, count) => sets.length ? [count] : []);
const repairsFor = (labels: readonly number[]) => equipment.flatMap((item, index) => {
  if (labels[index] === normalLabels[index]) return [];
  const target = normalLabels.map((normal, i) => i === index ? normal : labels[i]);
  const rows = groups.get(groupKey(target));
  return rows ? [{ part: item.id, from: groupKey(labels), to: groupKey(target), sources: rows.map(row => row.id) }] : [];
});
export const conditionGraph = new Map([...groups].map(([key, rows]) => {
  const labels = rows[0].labels;
  const recovery = repairsFor(labels);
  const deterioration = equipment.flatMap((item, index) => {
    const stages = detailSpecs[item.id].levels;
    const next = stages[stages.indexOf(labels[index]) + 1];
    if (next === undefined) return [];
    const target = labels.slice(0, equipment.length);
    target[index] = next;
    const to = groupKey(target);
    const sources = groups.get(to)?.map(row => row.id);
    return sources ? [{ part: item.id, from: key, to, sources, recoverable: repairsFor(target).some(edge => edge.part === item.id) }] : [];
  });
  return [key, { sources: rows.map(row => row.id), counts: conditionCounts[key], deterioration, recovery }];
}));
export const hasStableCondition = (labels: readonly number[]) => conditionGraph.has(groupKey(labels));
export const recoveryOptions = (labels: readonly number[]) => conditionGraph.get(groupKey(labels))?.recovery ?? [];

export function supportsDeferredPath(episodes: readonly Episode[], cycle: number, cleared: readonly string[]) {
  const checkpoints = new Set([cycle, ...episodes.flatMap(event =>
    [event.observation, event.caution, event.risk].filter((point): point is number =>
      point !== undefined && point > cycle && point <= maintenanceConfig.cycles))]);
  // Check the held condition and every combination of intervening individual repairs.
  return [...checkpoints].every(point => {
    const labels = conditionAt(episodes, point, cleared);
    for (let mask = 0; mask < 1 << equipment.length; mask++) {
      const condition = labels.map((label, index) => mask & (1 << index) ? normalLabels[index] : label);
      if (!conditionGraph.has(groupKey(condition))) return false;
    }
    return true;
  });
}

export function buildMaintenancePlan(seed: number) {
  const weights = maintenanceConfig.weights.map((weight, count) => candidatesByCount[count].length ? weight : 0);
  const total = weights.reduce<number>((sum, weight) => sum + weight, 0);
  if (!baseline.length || !total) throw new Error("열화 및 정상 복구를 지원하는 안정 표본이 없습니다.");
  const random = randomFrom(seed);
  const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  let draw = random() * total;
  const sets = candidatesByCount[weights.findIndex(weight => (draw -= weight) < 0)];
  const parts = [...sets[between(0, sets.length - 1)]];
  const episodes: Episode[] = [];
  while (parts.length) {
    const [part] = parts.splice(between(0, parts.length - 1), 1);
    const shared = episodes.length > 0 && random() < maintenanceConfig.simultaneousChance;
    const observes = part === "valve" || part === "accumulator";
    const observationWindow = maintenanceConfig.observationCycles;
    const { pumpCautionToRisk, valveObserveToCaution, valveCautionToRisk } = maintenanceConfig.progression;
    const caution = shared ? episodes[between(0, episodes.length - 1)].caution
      : between(Math.max(observationWindow * 2, valveObserveToCaution) + 1, maintenanceConfig.cycles - observationWindow);
    const latestRisk = maintenanceConfig.cycles - 1;
    // Pump and valve follow the experiment's stage lengths so the RUL countdown matches the run.
    // Cooler and accumulator have no validated RUL and keep the earlier random progression.
    const planned = part === "pump" ? caution + pumpCautionToRisk : part === "valve" ? caution + valveCautionToRisk
      : caution + observationWindow <= latestRisk && random() < 0.35 ? between(caution + observationWindow, latestRisk) : undefined;
    const risk = planned !== undefined && planned <= latestRisk ? planned : undefined;
    const observation = part === "valve" ? caution - valveObserveToCaution
      : observes ? between(Math.max(1, caution - observationWindow * 2), caution - observationWindow) : undefined;
    episodes.push({ id: `${part}-1`, part, caution, risk, observation });
  }
  return episodes;
}
