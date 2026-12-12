import samples from "./uci-samples.json";
import { getRigCycle, replayCycles, rigId, totalCycles } from "./uci-mapping";
import type { RigId } from "./uci-mapping";
export type { RigId } from "./uci-mapping";

export const sourceUrl =
  "https://archive.ics.uci.edu/dataset/447/condition+monitoring+of+hydraulic+systems";

export const equipment = [
  {
    id: "cooler",
    name: "냉각기",
    english: "Cooler",
    metric: "냉각 효율 등급",
    unit: "%",
    sensor: "TS1",
    baseline: 100,
    caution: 20,
    action: "냉각 팬 및 열교환기 확인",
    tone: "blue",
    order: 2,
  },
  {
    id: "valve",
    name: "제어 밸브",
    english: "Valve",
    metric: "전환 성능 등급",
    unit: "%",
    sensor: "PS2",
    baseline: 100,
    caution: 90,
    action: "밸브 전환 응답 점검",
    tone: "purple",
    order: 1,
  },
  {
    id: "pump",
    name: "유압 펌프",
    english: "Pump",
    metric: "내부 누설 등급",
    unit: "단계",
    sensor: "PS1",
    baseline: 0,
    caution: 1,
    action: "내부 누설 및 씰 상태 확인",
    tone: "amber",
    order: 0,
  },
  {
    id: "accumulator",
    name: "축압기",
    english: "Accumulator",
    metric: "충전 압력 등급",
    unit: "bar",
    sensor: "PS1",
    baseline: 130,
    caution: 115,
    action: "충전 압력 확인",
    tone: "green",
    order: 3,
  },
] as const;

export const sensors = {
  PS1: { name: "시스템 압력", unit: "bar", decimals: 1 },
  PS2: { name: "라인 압력", unit: "bar", decimals: 1 },
  FS1: { name: "유량", unit: "L/min", decimals: 2 },
  TS1: { name: "오일 온도", unit: "°C", decimals: 2 },
  VS1: { name: "진동", unit: "mm/s", decimals: 2 },
  CE: { name: "냉각 효율", unit: "%", decimals: 1 },
} as const;

export type SensorId = keyof typeof sensors;
export type ComponentId = (typeof equipment)[number]["id"];
export type Severity = "normal" | "observe" | "caution" | "risk";
export type Mode = "measured" | "simulation";
export type Series = Record<SensorId, number[]>;

export const cycles = samples;
export const statusText: Record<Severity, string> = {
  normal: "정상",
  observe: "관찰",
  caution: "주의",
  risk: "위험",
};

const statusRank: Record<Severity, number> = { risk: 0, caution: 1, observe: 2, normal: 3 };
const conditionText: Record<ComponentId, Record<number, string>> = {
  cooler: { 100: "정상 냉각 효율", 20: "냉각 효율 저하", 3: "냉각 기능 심각 저하" },
  valve: {
    100: "정상 전환 응답",
    90: "전환 응답 지연",
    80: "전환 응답 심각 지연",
    73: "전환 기능 심각 저하",
  },
  pump: { 0: "내부 누설 없음", 1: "경미한 내부 누설", 2: "심각한 내부 누설" },
  accumulator: {
    130: "정상 충전 압력",
    115: "충전 압력 저하",
    100: "충전 압력 심각 저하",
    90: "축압 기능 심각 저하",
  },
};

// Four screen levels (decision D15): valve 90% and accumulator 115 bar are "observe" everywhere,
// matching the backend feed, the API document and the model results file.
export function classify(item: (typeof equipment)[number], value: number): Severity {
  if (value === item.baseline) return "normal";
  const observes = item.id === "valve" || item.id === "accumulator";
  if (observes && value === item.caution) return "observe";
  const caution = item.id === "valve" ? 80 : item.id === "accumulator" ? 100 : item.caution;
  return value === caution ? "caution" : "risk";
}

export function getComponents(values: number[]) {
  return equipment.map((item, index) => ({
    ...item,
    value: values[index],
    severity: classify(item, values[index]),
    description: conditionText[item.id][values[index]],
  }));
}

export type ComponentState = ReturnType<typeof getComponents>[number];

const pumpLeakLabel: Record<number, string> = { 0: "누설 없음", 1: "경미한 누설", 2: "심한 누설" };
/**
 * 구성품 대표 지표를 화면에 보이는 형태로 바꾼다.
 * 펌프 누설 등급은 숫자(0·1·2 단계)만으로는 좋은지 나쁜지 알기 어려워서(사용자 피드백) 뜻을 앞에 쓰고 등급은 "0/2단계"로 보조 표기한다.
 */
export function metricDisplay(item: { id: string; value: number | string; unit: string }) {
  if (item.id === "pump") {
    const level = Number(item.value);
    const label = pumpLeakLabel[level];
    if (label) return { value: label, unit: `${level}/2단계` };
  }
  return { value: String(item.value), unit: item.unit };
}

export function prioritize(components: ComponentState[]) {
  return [...components].sort(
    (a, b) => statusRank[a.severity] - statusRank[b.severity] || a.order - b.order,
  );
}

export const riskIncidents = equipment.flatMap((item, index) => {
  const incidents: { component: ComponentId; start: number; end: number }[] = [];
  let start: number | undefined;
  for (const row of replayCycles) {
    if (classify(item, row.labels[index]) === "risk") start ??= row.id + 1;
    else if (start !== undefined) {
      incidents.push({ component: item.id, start, end: row.id });
      start = undefined;
    }
  }
  if (start !== undefined) incidents.push({ component: item.id, start, end: replayCycles.length });
  return incidents;
}).sort((a, b) => a.start - b.start);

export function activeRiskIncidents(cycle: number) {
  return riskIncidents.filter(({ start, end }) => start <= cycle && cycle <= end);
}

export type RigData = {
  rigId: RigId;
  rigName: string;
  localCycle: number;
  sourceCycleId: number;
  totalCycles: number;
  activeAlerts: number;
  values: Record<SensorId, number>;
  components: ComponentState[];
  overallSeverity: Severity;
  sourceMode: "uci-demo" | "maintenance";
  series: Series;
  priority: ComponentState[];
};

export function loadRigData(localCycle = 1): RigData {
  const cycle = getRigCycle(rigId, localCycle);
  if (!cycle) throw new RangeError(`Invalid cycle for ${rigId}: ${localCycle}`);
  const components = getComponents(cycle.labels);
  const priority = prioritize(components);
  return {
    rigId,
    rigName: "유압 설비 1호기",
    localCycle,
    sourceCycleId: cycle.id,
    totalCycles: totalCycles(rigId),
    activeAlerts: 0,
    values: cycle.values,
    components,
    overallSeverity: priority[0].severity,
    sourceMode: "uci-demo",
    series: Object.fromEntries(Object.entries(cycle.values).map(([id, value]) => [id, [value]])) as Series,
    priority,
  };
}

export function sampleSeries(sourceId: number) {
  return samples.find(item => item.id - 1 === sourceId)?.series;
}

export const scenarios = [
  {
    id: "leak",
    name: "펌프 내부 누설",
    subtitle: "압력 하락과 유량 저하로 누설이 진행되는 가상 상황입니다.",
    primary: "pump",
    sensor: "PS1",
    onset: 30,
    warning: 40,
    risk: 51,
    labels: [100, 100, 2, 115],
    deltas: { PS1: -31, PS2: -24, FS1: -2.2, TS1: 0.6, VS1: 0.28, CE: -1.3 },
  },
  {
    id: "heat",
    name: "냉각 효율 저하",
    subtitle: "냉각 성능이 떨어지면서 오일 온도가 상승하는 가상 상황입니다.",
    primary: "cooler",
    sensor: "TS1",
    onset: 24,
    warning: 36,
    risk: 48,
    labels: [3, 100, 0, 115],
    deltas: { PS1: -5, PS2: -3, FS1: -0.3, TS1: 8, VS1: 0.06, CE: -14 },
  },
  {
    id: "charge",
    name: "축압기 압력 손실",
    subtitle: "충전 압력 손실로 압력 변동이 커지는 가상 상황입니다.",
    primary: "accumulator",
    sensor: "PS1",
    onset: 22,
    warning: 34,
    risk: 46,
    labels: [100, 80, 0, 90],
    deltas: { PS1: -21, PS2: -16, FS1: -1.4, TS1: 0.3, VS1: 0.17, CE: -0.4 },
  },
] as const;

export type Scenario = (typeof scenarios)[number];

export function simulate(scenario: Scenario): Series {
  const baseline = cycles[2].series;
  return Object.fromEntries(
    (Object.keys(sensors) as SensorId[]).map((sensor) => [
      sensor,
      baseline[sensor].map((value, t) => {
        const progress = Math.max(0, (t - scenario.onset) / (59 - scenario.onset));
        return Math.max(0, value + scenario.deltas[sensor] * progress ** 1.3);
      }),
    ]),
  ) as Series;
}
