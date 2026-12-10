import { useEffect, useState } from "react";
import { apiBase, requestJson } from "./api-client";
import { equipment } from "./monitoring";
import type { ComponentId } from "./monitoring";
import type { ModelReading } from "./simulation-model-feed";

type Series = (number | null)[];
type Trajectory = {
  trajectory: number;
  sourceCycles: number[];
  healthTrue: number[];
  healthPred: number[];
  P: number;
  F: number;
  detected: number | null;
  rulTrue: Series;
  rulPred: Series;
};
type Curves = {
  validated: boolean;
  pThreshold: number;
  fThreshold: number;
  pfMean: number;
  pseudoTrajectory: boolean;
  trajectories: Trajectory[];
};
type Artifact = { features: string; components: Partial<Record<ComponentId, Curves>> };
let curvesRequest: Promise<Artifact> | undefined;
const digits = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
const format = (value: number) => digits.format(value);

function loadCurves() {
  return curvesRequest ??= requestJson<Artifact>(apiBase + "/api/rigs/HYD-01/pf-curves", {
    parse: data => {
      const artifact = data as Artifact | null;
      if (!artifact?.components || typeof artifact.features !== "string") throw new Error("Invalid P-F curves");
      return artifact;
    },
  }).catch(error => {
    curvesRequest = undefined;
    throw error;
  });
}

function CurveChart({ title, unit, actual, predicted, trajectory, healthChart }: {
  title: string;
  unit: string;
  actual: Series;
  predicted: Series;
  trajectory: Trajectory;
  healthChart: boolean;
}) {
  const values = [...actual, ...predicted].filter((value): value is number => value !== null);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const end = Math.max(1, trajectory.sourceCycles.length - 1);
  const x = (index: number) => 48 + index / end * 528;
  const top = healthChart ? 34 : 10;
  const bottom = top + 124;
  const y = (value: number) => bottom - (value - min) / (max - min) * 124;
  const { P, F, detected } = trajectory;
  const markers = [
    { index: P, label: "P", description: "열화 시작", className: "pf-start" },
    ...(detected == null ? [] : [{ index: detected, label: "탐지", description: "모델 탐지", className: "pf-detected" }]),
    { index: F, label: "F", description: "위험 경계", className: "pf-end" },
  ];
  const ticks = [...new Set([0, .2, .4, .6, .8, 1].map(ratio => Math.round(ratio * end)))];
  const path = (series: Series) => series.map((value, index) => value === null ? "" :
    `${index === 0 || series[index - 1] === null ? "M" : "L"}${x(index)},${y(value)}`).join(" ");
  return <figure className="pf-evidence-chart">
    <figcaption>{title} <small>· {unit}</small></figcaption>
    <svg className="pf-curve" viewBox="0 0 600 178" role="img" aria-label={title + " · " + unit}>
      <rect className="pf-window" x={x(P)} y={top} width={Math.max(0, x(F) - x(P))} height={bottom - top} />
      {[min, (min + max) / 2, max].map(value => <g key={value}>
        <line className="pf-grid-line" x1={48} x2={576} y1={y(value)} y2={y(value)} />
        <text x={42} y={y(value) + 4} textAnchor="end">{format(value)}</text>
      </g>)}
      {markers.map(({ index, label, description, className }) => <g key={label} className={className}>
        <line className="pf-milestone" x1={x(index)} x2={x(index)} y1={top} y2={bottom}>
          <title>{description} · 궤적의 {index + 1}번째 표본</title>
        </line>
        {healthChart && <text className="pf-milestone-label" x={x(index)}
          y={label === "탐지" ? 13 : 27} textAnchor={label === "P" ? "end" : label === "F" ? "start" : "middle"}>{label}</text>}
      </g>)}
      <path className="pf-actual" d={path(actual)} fill="none" />
      <path className="pf-predicted" d={path(predicted)} fill="none" />
      {!healthChart && <>
        {ticks.map(index => <text key={index} x={x(index)} y={151} textAnchor="middle">{index + 1}</text>)}
        <text x={312} y={171} textAnchor="middle">궤적 내 사이클 순서</text>
      </>}
    </svg>
  </figure>;
}

function ReadingSummary({ reading, minutesLabel }: { reading?: ModelReading; minutesLabel: string }) {
  const valid = reading?.rulValidated === true;
  const limit = reading?.rulLimit === "functional-failure" ? "기능 고장" :
    reading?.rulLimit === "risk-entry" ? "위험 진입" : "기준 미확보";
  const fields = ([["점추정", reading?.rulCycles, reading?.rulMinutes],
    ["보수적 하한", reading?.rulLowerCycles, reading?.rulLowerMinutes]] as const)
    .filter(([, cycles, minutes]) => cycles !== undefined || minutes !== undefined);
  return <div>
    <h4>알림 시점 RUL · {limit}</h4>
    {fields.length ? <>
      <p>{fields.map(([label, cycles, minutes]) => `${label} ${[
        cycles !== undefined ? `${format(cycles)}일(Cycle)` : "",
        cycles === undefined && reading?.rulUnit === "virtual-minutes" && minutes !== undefined ? `${format(minutes)} ${minutesLabel}` : "",
      ].filter(Boolean).join(" / ")}`).join(" · ")}</p>
      <p className="sim-muted">{!valid ? "검증 미확보 · 참고값" : reading?.rulPfCycles !== undefined
        ? `이력 기반 (D14) · 평균 P-F ${format(reading.rulPfCycles)}일에서 이상 시작 후 경과일을 뺀 값, 하한은 탐지 지연 ${format(reading.rulDetectDelayCycles ?? 0)}일을 더 뺀 값`
        : "잠정 검증 · 원본 사이클의 건강지수 기반 정적 추정"}
        {reading?.rulCycles === undefined && reading?.rulMinutes === undefined && " · 점추정 미제공"}</p>
    </> : <p className="sim-muted">{reading?.rulValidated === false
      ? "이 구성품의 검증된 사이클별 RUL 값은 제공되지 않습니다." : "이 알림에 기록된 RUL 값이 없습니다."}</p>}
  </div>;
}

export function PfEvidence({ part, sourceCycle, initialSourceCycle, reading, minutesLabel = "가상 분" }: {
  part: ComponentId;
  sourceCycle: number;
  initialSourceCycle?: number;
  reading?: ModelReading;
  minutesLabel?: string;
}) {
  const [artifact, setArtifact] = useState<Artifact>();
  const [failed, setFailed] = useState(false);
  const [selection, setSelection] = useState<number>();
  useEffect(() => {
    if (part === "cooler") return;
    let active = true;
    loadCurves().then(result => { if (active) setArtifact(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [part]);

  const curves = artifact?.components[part];
  const matched = curves?.trajectories.find(item => item.sourceCycles.includes(sourceCycle));
  const trajectory = curves?.trajectories.find(item => item.trajectory === selection) ?? matched ?? curves?.trajectories[0];
  const sourceIndex = trajectory?.sourceCycles.indexOf(sourceCycle) ?? -1;
  const initialIndex = initialSourceCycle !== undefined && initialSourceCycle !== sourceCycle
    ? trajectory?.sourceCycles.indexOf(initialSourceCycle) ?? -1 : -1;

  return <section className="model-evidence-panel pf-evidence" aria-label="P-F 곡선과 잔여 수명">
    <ReadingSummary reading={reading} minutesLabel={minutesLabel} />
    <h4>{equipment.find(item => item.id === part)?.name} P-F 곡선과 잔여 수명</h4>
    {curves && trajectory ? <>
      <p className="sim-muted">D8 잠정 실험 · 평균 P-F {format(curves.pfMean)} UCI 사이클 · {curves.validated ? "잠정 검증" : "미검증 참고"}
        {" · "}{curves.pseudoTrajectory ? "시간 역순 의사 궤적" : "원본 시간 순서 궤적"}</p>
      <label className="analysis-select">실험 궤적 <select value={trajectory.trajectory}
        onChange={event => setSelection(Number(event.target.value))}>
        {curves.trajectories.map(item => <option key={item.trajectory} value={item.trajectory}>
          {item.trajectory + 1}번{item.sourceCycles.includes(sourceCycle) ? " · 알림 원본 포함" : ""}
        </option>)}
      </select></label>
      <div className="pf-curve-layout">
        <dl className="pf-intervals">
          <div><dt>P → F</dt><dd>{trajectory.F - trajectory.P}사이클</dd></div>
          <div><dt>P → 모델 탐지</dt><dd>{trajectory.detected == null ? "미탐지" :
            trajectory.detected < trajectory.P ? `P보다 ${trajectory.P - trajectory.detected}사이클 앞서 탐지` :
              `${trajectory.detected - trajectory.P}사이클`}</dd></div>
          <div><dt>모델 탐지 → F</dt><dd>{trajectory.detected == null ? "미탐지" :
            trajectory.detected > trajectory.F ? `F 이후 ${trajectory.detected - trajectory.F}사이클` :
              `${trajectory.F - trajectory.detected}사이클`}</dd></div>
        </dl>
        <div className="pf-curve-legend"><span className="pf-key-actual">실험 기준</span>
          <span className="pf-key-predicted">모델 예측</span><span className="pf-key-window">P-F 구간</span></div>
        <CurveChart title="P-F 건강지수" unit="건강지수" actual={trajectory.healthTrue} predicted={trajectory.healthPred}
          trajectory={trajectory} healthChart />
        <CurveChart title="위험 경계 F까지의 RUL" unit="UCI 사이클" actual={trajectory.rulTrue} predicted={trajectory.rulPred}
          trajectory={trajectory} healthChart={false} />
        <p className="sim-muted">P 열화 시작 {trajectory.P + 1}번째 표본 · F 위험 경계 {trajectory.F + 1}번째 표본
          {sourceIndex >= 0 && ` · 알림 원본 ${sourceIndex + 1}번째 표본`}
          {initialIndex >= 0 && ` · 최초 경보 원본 ${initialIndex + 1}번째 표본`}</p>
      </div>
      <p className="sim-muted">P 건강지수 {format(curves.pThreshold)} · F 건강지수 {format(curves.fThreshold)} · 그래프의 RUL은 실험 궤적의 이력 기반 추정입니다.</p>
    </> : <p className="sim-muted">{part === "cooler" || artifact ? "이 구성품의 P-F 궤적 데이터는 제공되지 않습니다."
      : failed ? "P-F 실험 데이터를 불러오지 못했습니다." : "P-F 실험 데이터를 불러오는 중…"}</p>}
  </section>;
}
