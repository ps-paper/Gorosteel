import type { ComponentId } from "./monitoring";
import type { ReplayCycle } from "./uci-mapping";

export const indicators = {
  CE_mean: { name: "냉각 효율", unit: "%", decimals: 2 },
  CP_mean: { name: "냉각 동력", unit: "kW", decimals: 3 },
  TS1_mean: { name: "온도 1", unit: "℃", decimals: 2 },
  TS2_mean: { name: "온도 2", unit: "℃", decimals: 2 },
  PS2_mean: { name: "평균 압력 2", unit: "bar", decimals: 2 },
  PS2_std: { name: "압력 표준편차 2", unit: "bar", decimals: 2 },
  FS1_mean: { name: "주 회로 유량", unit: "L/min", decimals: 2 },
  FS2_mean: { name: "냉각 회로 관련 유량", unit: "L/min", decimals: 2 },
  VS1_mean: { name: "진동", unit: "mm/s", decimals: 2 },
  SE_mean: { name: "시스템 효율", unit: "%", decimals: 2 },
  EPS1_mean: { name: "모터 소비전력", unit: "W", decimals: 1 },
  PS1_mean: { name: "평균 압력 1", unit: "bar", decimals: 2 },
  PS1_std: { name: "압력 표준편차 1", unit: "bar", decimals: 2 },
};

export type Indicator = keyof typeof indicators & keyof ReplayCycle["features"];
export const componentIndicators = {
  cooler: {
    primary: ["CE_mean", "CP_mean", "TS1_mean", "TS2_mean"],
    related: ["VS1_mean", "FS1_mean", "FS2_mean", "EPS1_mean", "PS1_std", "PS2_mean"],
  },
  valve: {
    primary: ["PS2_mean", "PS2_std", "FS1_mean"],
    related: ["EPS1_mean", "SE_mean", "PS1_std"],
  },
  pump: {
    primary: ["FS1_mean", "EPS1_mean", "SE_mean"],
    related: ["PS1_mean", "PS2_mean", "VS1_mean", "TS1_mean"],
  },
  accumulator: {
    primary: ["PS1_mean", "PS1_std", "PS2_std"],
    related: ["PS2_mean", "FS1_mean", "EPS1_mean", "SE_mean"],
  },
} satisfies Record<ComponentId, { primary: Indicator[]; related: Indicator[] }>;

export const representativeIndicators = {
  cooler: "CE_mean",
  valve: "PS2_std",
  pump: "SE_mean",
  accumulator: "PS1_std",
} satisfies Record<ComponentId, Indicator>;

export function formatIndicator(id: Indicator, value: number | undefined) {
  const { unit, decimals } = indicators[id];
  return Number.isFinite(value) && value !== undefined ? `${value.toFixed(decimals)} ${unit}` : "측정값 없음";
}

export function linePath(values: readonly number[], x: (index: number) => number, y: (value: number) => number) {
  let connected = false;
  return values.map((value, index) => {
    if (!Number.isFinite(value)) {
      connected = false;
      return "";
    }
    const command = connected ? "L" : "M";
    connected = true;
    return `${command}${x(index).toFixed(2)},${y(value).toFixed(2)}`;
  }).join(" ");
}
