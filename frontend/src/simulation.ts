import { cycles, equipment, getComponents, prioritize, sensors } from "./monitoring";
import type { ComponentId, RigId, SensorId } from "./monitoring";
import { getRigCycle, totalCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";

/*
 * 리그 화면 재생 엔진 (rig-playback.ts가 사용).
 * - mode "uci": UCI 원본 사이클을 순서대로 재생하고, 라벨로 정한 부품 상태를 그대로 보인다.
 * - mode "training": 초기 교육용 가상 시나리오. 정상 기준값에 고장 유형별 변화량(deltas)을 진행도만큼 더해 센서값을 만든다.
 * 경보·점검·정비 기록(log)과 단계 판정(limits)은 두 모드가 같이 쓴다. 대시보드의 정비 운전은 maintenance-simulation.ts가 따로 맡는다.
 */
export const sensorIds = Object.keys(sensors) as SensorId[];
export type Readings = Record<SensorId, number>;
export type Level = "normal" | "sign" | "observe" | "caution" | "risk";
// 단계 판정 기준(교육용 모드): 최근 window 사이클 이동평균으로 만든 '동시 변화 점수'가
// caution 이상이 escalate 사이클 이어지면 주의, risk 이상이면 위험, clear 미만이 recover 사이클 이어지면 정상 복귀.
export const limits = {
  window: 3,
  caution: 0.28,
  risk: 0.65,
  clear: 0.16,
  escalate: 3,
  recover: 4,
};
export const levelText = { normal: "정상", sign: "이상 징후", observe: "관찰", caution: "주의", risk: "위험" };
export const duration = 100;

type Scenario = {
  name: string;
  component: ComponentId;
  onset: number;
  primary: SensorId;
  secondary: SensorId;
  deltas: Readings;
  mechanism: string;
  checks: string[];
  recovery: number;
};
/** 교육용 고장 시나리오 4가지: 부품, 시작 사이클(onset), 대표 센서 2개, 센서별 최대 변화량, 정비 후 회복률. */
export const training = {
  leak: {
    name: "펌프 내부 누설",
    component: "pump",
    onset: 16,
    primary: "PS1",
    secondary: "FS1",
    deltas: { PS1: -29, PS2: -20, FS1: -1.8, TS1: 0.9, VS1: 0.25, CE: -2 },
    mechanism:
      "내부 유로로 유체가 새는 가상 상황에서 압력 유지 성능과 공급 유량이 함께 저하됩니다.",
    checks: [
      "PS1·PS2 압력 하락 비교",
      "FS1 유량과 경보 시점 대조",
      "펌프 내부 유로와 씰 위치 확인",
    ],
    recovery: 0.77,
  },
  heat: {
    name: "냉각 효율 저하",
    component: "cooler",
    onset: 18,
    primary: "TS1",
    secondary: "CE",
    deltas: { PS1: -4, PS2: -2, FS1: -0.3, TS1: 9, VS1: 0.08, CE: -17 },
    mechanism: "가상 열교환 성능 저하로 냉각 효율이 낮아지고 오일 온도가 상승합니다.",
    checks: [
      "TS1 온도 상승 추세 확인",
      "CE 효율 하락과 경보 시점 대조",
      "냉각기 열교환부 위치 확인",
    ],
    recovery: 0.82,
  },
  valve: {
    name: "밸브 응답 이상",
    component: "valve",
    onset: 20,
    primary: "PS2",
    secondary: "FS1",
    deltas: { PS1: 5, PS2: 16, FS1: -1.3, TS1: 1, VS1: 0.18, CE: -2 },
    mechanism: "가상 전환 성능 저하로 라인 압력과 유량 조합이 달라집니다.",
    checks: ["PS2 라인 압력 변화 확인", "FS1 유량과 경보 시점 대조", "밸브 전환부 위치 확인"],
    recovery: 0.75,
  },
  charge: {
    name: "축압기 압력 저하",
    component: "accumulator",
    onset: 14,
    primary: "PS1",
    secondary: "VS1",
    deltas: { PS1: -18, PS2: -10, FS1: -0.7, TS1: 0.4, VS1: 0.26, CE: -1 },
    mechanism: "가상 충전 압력 저하로 시스템 압력이 떨어지고 압력 변동과 진동이 커집니다.",
    checks: [
      "PS1 압력 및 사이클 간 변동 확인",
      "VS1 진동과 경보 시점 대조",
      "축압기 가스실 위치 확인",
    ],
    recovery: 0.79,
  },
} satisfies Record<string, Scenario>;
export type ScenarioId = keyof typeof training;
export type Config = {
  rig: RigId;
  mode: "training" | "uci";
  scenario: ScenarioId;
  load: "standard" | "high";
};

/** 한 사이클 안의 센서 시계열을 센서별 평균 한 값으로 줄인다. */
export function averageSeries(series: Record<SensorId, number[]>): Readings {
  return Object.fromEntries(
    sensorIds.map((id) => [id, series[id].reduce((sum, n) => sum + n, 0) / series[id].length]),
  ) as Readings;
}

// 정상 기준값: 4부품이 모두 정상인 UCI 사이클(냉각 100·밸브 100·누설 0·축압 130)의 평균.
const normalBaseline = averageSeries(
  cycles.find((c) => c.labels.join() === "100,100,0,130")!.series,
);

/** 교육용 모드에서 '고부하'를 고르면 압력·온도·유량 기준을 조금 올린다. */
export function baseline(config: Config): Readings {
  if (config.mode === "training" && config.load === "high") {
    return {
      ...normalBaseline,
      PS1: normalBaseline.PS1 + 7,
      PS2: normalBaseline.PS2 + 4,
      TS1: normalBaseline.TS1 + 2,
      FS1: normalBaseline.FS1 + 0.4,
    };
  }
  return normalBaseline;
}

export type Frame = {
  cycle: number;
  values: Readings;
  level: Level;
  score: number;
  progress: number;
  source?: ReplayCycle;
  action?: Response;
  component: ComponentId;
  evidence: Evidence[];
};
export type Evidence = {
  id: SensorId;
  mean: number;
  previousDelta: number;
  ratio: number;
  direction: number;
  delta: number;
};
type EventKind =
  | "start"
  | Level
  | "ack"
  | "inspect"
  | "record"
  | "sensor"
  | "model"
  | "action"
  | "missed"
  | "end"
  | "label";
export type Entry = {
  session: string;
  cycle: number;
  rig: RigId;
  sourceCycleId?: number;
  alertCycle?: number;
  acknowledged: boolean;
  inspectionStatus: Run["inspection"];
  component: ComponentId;
  kind: EventKind;
  level: Level;
  reason: string;
  action?: Response;
  result?: string;
};
type Response = "observe" | "diagnose" | "repair" | "defer";
export const responses = {
  observe: "계속 관찰",
  diagnose: "추가 진단",
  repair: "가상 정비 실시",
  defer: "정비 보류",
};
export const findings = ["이상 미확인", "추가 관찰 필요", "이상 의심", "정비 필요"];
export type Run = {
  id: string;
  config: Config;
  status: "idle" | "running" | "paused" | "ended";
  browsing?: boolean;
  frames: Frame[];
  events: Entry[];
  above: number;
  severe: number;
  below: number;
  alert?: {
    id: string;
    cycle: number;
    acknowledged: boolean;
    component: ComponentId;
    reason: string;
  };
  inspection: "idle" | "active" | "recorded";
  inspectedComponent?: ComponentId;
  items: { done: boolean; note: string }[];
  finding: string;
  repair?: number;
  action?: Response;
};

/** 빈 재생 세션(아직 사이클 없음). */
export function createRun(config: Config, id = ""): Run {
  return {
    id,
    config,
    status: "idle",
    frames: [],
    events: [],
    above: 0,
    severe: 0,
    below: 0,
    inspection: "idle",
    items: Array.from({ length: 5 }, () => ({ done: false, note: "" })),
    finding: "",
  };
}

/** 이벤트 기록 한 줄 추가. 자동 이벤트(시작·단계 변화 등)는 같은 사이클·부품에 한 번만 남긴다.
 * 지난 사이클을 둘러보는 중(browsing)에는 기록하지 않는다. */
export function log(
  run: Run,
  kind: EventKind,
  reason: string,
  result?: string,
  component?: ComponentId,
): Run {
  const frame = run.frames.at(-1);
  if (!frame || run.browsing) return run;
  const automatic =
    kind === "start" ||
    kind === "end" ||
    kind === "label" ||
    kind === "missed" ||
    kind === "normal" ||
    kind === "sign" ||
    kind === "caution" ||
    kind === "risk";
  if (
    automatic &&
    run.events.some(
      (event) =>
        event.kind === kind &&
        (kind === "start" ||
          (event.cycle === frame.cycle && event.component === (component ?? frame.component))),
    )
  )
    return run;
  return {
    ...run,
    events: [
      ...run.events,
      {
        session: run.id,
        cycle: frame.cycle,
        rig: run.config.rig,
        sourceCycleId: frame.source?.id,
        alertCycle: run.alert?.cycle,
        acknowledged: run.alert?.acknowledged ?? false,
        inspectionStatus: run.inspection,
        component: component ?? frame.component,
        kind,
        level: frame.level,
        reason,
        action: kind === "action" ? run.action : undefined,
        result,
      },
    ],
  };
}

export function visibleEvents(run: Run) {
  const cycle = run.frames.at(-1)?.cycle ?? 0;
  return run.events.filter(event => event.cycle <= cycle).sort((a, b) => a.cycle - b.cycle);
}

/** 교육용 센서값 생성: 기준값 + 작은 흔들림 + 진행도 × 변화량. 정비 후에는 진행도가 회복률만큼 줄어든다. */
function generated(run: Run, cycle: number, reference: Readings) {
  const scenario = training[run.config.scenario];
  const previous = run.frames.at(-1);
  const progress = run.repair
    ? (previous?.progress ?? 0) * scenario.recovery
    : Math.min(1.15, Math.max(0, cycle - scenario.onset) / 47);
  const values = Object.fromEntries(
    sensorIds.map((id, i) => {
      const variation = Math.sin(cycle * (1.3 + 0.13 * i)) * Math.abs(scenario.deltas[id]) * 0.035;
      const oscillation =
        run.config.scenario === "charge" && id === "PS1" ? progress * Math.sin(cycle * 2) * 3 : 0;
      return [
        id,
        Math.max(0, reference[id] + variation + progress * scenario.deltas[id] + oscillation),
      ];
    }),
  ) as Readings;
  return { values, progress };
}

/** 재생 종료와 결과 문구(정상 복귀·이상 지속 등). */
export function endRun(run: Run): Run {
  if (run.status === "idle" || run.status === "ended") return run;
  const last = run.frames.at(-1);
  if (!last) return { ...run, status: "ended" };
  const result =
    run.config.mode === "uci"
      ? "실험 데이터 재생 종료"
      : run.events.some((e) => e.kind === "normal") && last.level === "normal"
        ? "정상 복귀 확인"
        : last.level !== "normal"
          ? "이상 상태 지속"
          : "정상 운전 중 종료";
  return log({ ...run, status: "ended" }, "end", "세션 종료", result);
}

/** UCI 모드 한 사이클: 원본 값을 그대로 쓰고, 라벨로 가장 급한 부품을 고른다. */
function tickMeasured(run: Run, cycle: number): Run {
  const source = getRigCycle(run.config.rig, cycle);
  if (!source) return endRun(run);
  const priority = prioritize(getComponents(source.labels));
  const { severity: level, id: component } = priority[0];
  let next: Run = {
    ...run,
    alert: undefined,
    frames: [...run.frames, { cycle, values: source.values, score: 0, level, progress: 0, source, component, evidence: [], action: run.action }],
  };
  if (cycle === 1) next = log(next, "start", "UCI 원본 순서 재생 시작");
  return cycle === totalCycles(run.config.rig) ? endRun(next) : next;
}

/** 한 사이클 진행. 교육용 모드는 대표 센서 2개의 이동평균이 변화량 대비 얼마나 왔는지(ratio)의 작은 쪽을
 * 점수로 삼아, 연속 사이클 수 기준으로 단계를 올리거나 내린다. 주의·위험이 되면 경보를 띄운다. */
export function tick(run: Run): Run {
  if (run.status === "ended" || run.status === "idle") return run;
  const cycle = run.frames.length + 1;
  if (run.config.mode === "uci") return tickMeasured(run, cycle);
  if (cycle > duration) return endRun(run);
  const reference = baseline(run.config);
  const { values, progress } = generated(run, cycle, reference);
  const previous = run.frames.at(-1);
  const recent = [...run.frames.slice(1 - limits.window).map((f) => f.values), values];
  const ranked = Object.values(training).map((s) => {
    const evidence = [s.primary, s.secondary].map((id) => {
      const mean = recent.reduce((sum, v) => sum + v[id], 0) / recent.length;
      const direction = Math.sign(s.deltas[id]);
      return {
        id,
        mean,
        direction,
        delta: s.deltas[id],
        previousDelta: values[id] - (previous?.values[id] ?? values[id]),
        ratio: (mean - reference[id]) / s.deltas[id],
      };
    });
    return { component: s.component, evidence, score: Math.min(...evidence.map((e) => e.ratio)) };
  });
  const match = ranked.find(item => item.component === training[run.config.scenario].component)!;
  const { component, evidence, score } = match;
  const above = score >= limits.caution ? run.above + 1 : 0;
  const severe = score >= limits.risk ? run.severe + 1 : 0;
  const below = score < limits.clear ? run.below + 1 : 0;
  const old = previous?.level ?? "normal";
  let level: Level = old;
  if (below >= limits.recover) level = "normal";
  else if (severe >= limits.escalate) level = "risk";
  else if (old !== "risk" && above >= limits.escalate) level = "caution";
  else if (old === "normal" && score >= limits.clear) level = "sign";
  let next = {
    ...run,
    above,
    severe,
    below,
    frames: [
      ...run.frames,
      { cycle, values, score, level, progress, component, evidence, action: run.action },
    ],
  };
  if (cycle === 1) next = log(next, "start", "교육용 가상 운전 시작");
  if (level !== old) {
    const reason =
      level === "normal"
        ? `두 센서의 동시 변화 점수가 해제 기준 미만으로 ${limits.recover} Cycle 지속`
        : evidence
            .map(
              (e) =>
                `${e.id} 이동평균 ${e.mean.toFixed(sensors[e.id].decimals)} ${sensors[e.id].unit}`,
            )
            .join(" · ") + ` · 동시 변화 점수 ${score.toFixed(2)}`;
    next = log(next, level, reason);
    if ((level === "caution" || level === "risk") && !next.alert) {
      next.alert = { id: `${run.id}-${cycle}`, cycle, acknowledged: false, component, reason };
    }
    if (level === "risk" && !run.repair) {
      next = log(
        next,
        "missed",
        run.alert?.acknowledged
          ? "가상 정비 이전에 위험 단계 도달"
          : "경보 확인 없이 위험 단계 도달",
      );
    }
    if (level === "normal") next.alert = undefined;
  }
  if (
    next.alert &&
    !next.alert.acknowledged &&
    next.events.some(
      (event) =>
        event.kind === "ack" && event.alertCycle === next.alert?.cycle && event.cycle <= cycle,
    )
  ) {
    next = { ...next, alert: { ...next.alert, acknowledged: true } };
  }
  return cycle === duration ? endRun(next) : next;
}

// 작업자 흐름: 경보 확인 → 점검 시작 → 점검 기록(체크 5개 + 소견) → 대응 선택(관찰·진단·정비·보류).
export function acknowledge(run: Run): Run {
  if (run.browsing || !run.alert || run.alert.acknowledged || run.status === "ended") return run;
  return log(
    { ...run, alert: { ...run.alert, acknowledged: true } },
    "ack",
    "작업자 경보 확인",
    undefined,
    run.alert.component,
  );
}

export function startInspection(run: Run): Run {
  if (
    run.browsing ||
    !run.alert?.acknowledged ||
    run.inspection !== "idle" ||
    run.status === "ended"
  )
    return run;
  return log(
    { ...run, inspection: "active", inspectedComponent: run.alert.component },
    "inspect",
    "점검 체크리스트 열기",
    undefined,
    run.alert.component,
  );
}

export function recordInspection(run: Run): Run {
  if (
    run.browsing ||
    run.inspection !== "active" ||
    run.status === "ended" ||
    !findings.includes(run.finding) ||
    !run.items.every((item) => item.done)
  )
    return run;
  return log(
    { ...run, inspection: "recorded" },
    "record",
    run.finding,
    `${run.items.length}개 항목 확인`,
    run.inspectedComponent,
  );
}

export function respond(run: Run, action: Response): Run {
  if (
    run.browsing ||
    run.inspection !== "recorded" ||
    run.status === "ended" ||
    run.repair ||
    (run.config.mode === "uci" && run.action === "repair")
  )
    return run;
  return log(
    {
      ...run,
      action,
      repair: action === "repair" && run.config.mode === "training" ? run.frames.length : undefined,
    },
    "action",
    responses[action],
    run.config.mode === "uci"
      ? "UCI 재생 중 가상 대응 기록"
      : action === "repair"
        ? "다음 사이클부터 가상 열화 감소"
        : action === "diagnose"
          ? "센서·3D 추가 확인"
          : "가상 열화 진행 유지",
    run.inspectedComponent,
  );
}
