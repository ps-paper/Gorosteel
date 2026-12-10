import type { Indicator } from "./component-sensors";
import { classify, equipment } from "./monitoring";
import type { ComponentId } from "./monitoring";
import { replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";

export type CycleRange = { start: number; end: number };
export const fullRange = { start: 1, end: replayCycles.length };
export const recentCycleCount = 60;

export function recentRange(cycle: number): CycleRange {
  return { start: Math.max(1, cycle - recentCycleCount + 1), end: cycle };
}

export function quantile(sorted: readonly number[], fraction: number) {
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

export function summarize(values: readonly number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const count = sorted.length;
  if (!count) return undefined;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / count;
  return {
    count, mean,
    std: Math.sqrt(sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count),
    min: sorted[0], max: sorted[count - 1],
    q1: quantile(sorted, .25), median: quantile(sorted, .5), q3: quantile(sorted, .75),
  };
}

// Normal reference range: the 5~95% interval of the given normal cycles (min/max carry the interval ends).
export function referenceRange(values: readonly number[]) {
  const stats = summarize(values);
  if (!stats) return undefined;
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { ...stats, min: quantile(sorted, .05), max: quantile(sorted, .95) };
}

export function pearson(rows: readonly ReplayCycle[], x: Indicator, y: Indicator) {
  const pairs = rows.map(row => [row.features[x], row.features[y]])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  if (pairs.length < 2) return undefined;
  const meanX = pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length;
  const meanY = pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length;
  let cross = 0;
  let xSquared = 0;
  let ySquared = 0;
  for (const [a, b] of pairs) {
    const dx = a - meanX;
    const dy = b - meanY;
    cross += dx * dy;
    xSquared += dx ** 2;
    ySquared += dy ** 2;
  }
  const denominator = Math.sqrt(xSquared * ySquared);
  return denominator > 0 ? Math.max(-1, Math.min(1, cross / denominator)) : undefined;
}

export function componentCohorts(component: ComponentId) {
  const index = equipment.findIndex(item => item.id === component);
  const item = equipment[index];
  const stable = replayCycles.filter(row => row.labels[equipment.length] === 0);
  const otherNormal = (row: ReplayCycle) =>
    equipment.every((other, i) => i === index || row.labels[i] === other.baseline);
  const isolated = stable.filter(otherNormal);
  const combined = stable.filter(row => !otherNormal(row));
  const stages = [...new Set(replayCycles.map(row => row.labels[index]))]
    .sort((a, b) => item.baseline === 0 ? a - b : b - a)
    .map(value => ({
      value,
      severity: classify(item, value),
      isolated: isolated.filter(row => row.labels[index] === value),
      combined: combined.filter(row => row.labels[index] === value),
    }));
  return { item, index, isolated, stages };
}

export function stageText(stage: number, unit: string) {
  return unit === "%" ? `${stage}%` : `${stage} ${unit}`;
}
