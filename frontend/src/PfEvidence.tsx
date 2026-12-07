import { useEffect, useState } from "react";
import { apiBase, requestJson } from "./api-client";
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

function CurveChart({ title, unit, actual, predicted, markers, thresholds = [] }: {
  title: string;
  unit: string;
  actual: Series;
  predicted: Series;
  markers: { index: number; label: string; color: string }[];
  thresholds?: { value: number; color: string }[];
}) {
  const values = [...actual, ...predicted].filter((value): value is number => value !== null);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const end = Math.max(1, actual.length - 1);
  const x = (index: number) => 46 + index / end * 530;
  const y = (value: number) => 137 - (value - min) / (max - min) * 110;
  const path = (series: Series) => series.map((value, index) => value === null ? "" :
    `${index === 0 || series[index - 1] === null ? "M" : "L"}${x(index)},${y(value)}`).join(" ");
  return <figure className="pf-evidence-chart">
    <figcaption>{title} <small>· 회색 기준 / 파란색 예측</small></figcaption>
    <svg className="replay-trend" viewBox="0 0 600 174" role="img" aria-label={title + " · " + unit}>
      {[min, (min + max) / 2, max].map(value => <g key={value}>
        <line x1={46} x2={576} y1={y(value)} y2={y(value)} stroke="#94a3b8" opacity=".5" />
        <text x={41} y={y(value) + 3} textAnchor="end">{format(value)}</text>
      </g>)}
      {thresholds.map(({ value, color }) => <line key={value} x1={46} x2={576} y1={y(value)} y2={y(value)}
        stroke={color} strokeDasharray="5 4" />)}
      {markers.map(({ index, label, color }) => <line key={label} x1={x(index)} x2={x(index)} y1={25} y2={137}
        stroke={color} strokeDasharray="3 4"><title>{label} · 궤적의 {index + 1}번째 표본</title></line>)}
      <path d={path(actual)} fill="none" stroke="#64748b" strokeWidth={1.7} />
      <path d={path(predicted)} fill="none" stroke="#2563eb" strokeWidth={2.1} />
      <text x={46} y={151}>1</text><text x={576} y={151} textAnchor="end">{end + 1}</text>
      <text x={311} y={168} textAnchor="middle">궤적 내 사이클 순서</text>
      <text x={46} y={14}>{unit}</text>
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
  const markers = [];
  if (trajectory) {
    markers.push({ index: trajectory.P, label: "P · 열화 감지 기준", color: "#b45309" });
    markers.push({ index: trajectory.F, label: "F · 실험 위험 경계", color: "#be123c" });
    if (trajectory.detected != null) markers.push({ index: trajectory.detected, label: "모델 탐지", color: "#15803d" });
    const sourceIndex = trajectory.sourceCycles.indexOf(sourceCycle);
    if (sourceIndex >= 0) markers.push({ index: sourceIndex, label: "알림 원본 사이클", color: "#7c3aed" });
    if (initialSourceCycle !== undefined && initialSourceCycle !== sourceCycle) {
      const initialIndex = trajectory.sourceCycles.indexOf(initialSourceCycle);
      if (initialIndex >= 0) markers.push({ index: initialIndex, label: "최초 경보 원본 사이클", color: "#0e7490" });
    }
  }

  return <section className="model-evidence-panel pf-evidence" aria-label="P-F 곡선과 잔여 수명">
    <ReadingSummary reading={reading} minutesLabel={minutesLabel} />
    <h4>P-F 곡선과 RUL 추이 · 실험 궤적</h4>
    {curves && trajectory ? <>
      <p className="sim-muted">D8 잠정 실험 · 평균 P-F {format(curves.pfMean)} UCI 사이클 · {curves.validated ? "잠정 검증" : "미검증 참고"}
        {" · "}{curves.pseudoTrajectory ? "시간 역순 의사 궤적" : "원본 시간 순서 궤적"}</p>
      <label className="analysis-select">실험 궤적 <select value={trajectory.trajectory}
        onChange={event => setSelection(Number(event.target.value))}>
        {curves.trajectories.map(item => <option key={item.trajectory} value={item.trajectory}>
          {item.trajectory + 1}번{item.sourceCycles.includes(sourceCycle) ? " · 알림 원본 포함" : ""}
        </option>)}
      </select></label>
      <p className="sim-muted">선택 궤적의 P-F 간격 {trajectory.F - trajectory.P}사이클 · P 건강지수 {format(curves.pThreshold)} · F 건강지수 {format(curves.fThreshold)}.
        그래프 RUL은 해당 실험 궤적의 이력 기반 추정입니다.</p>
      <ul className="pf-evidence-markers">{markers.map(marker => <li key={marker.label} style={{ borderColor: marker.color }}>
        {marker.label} · {marker.index + 1}번째 표본</li>)}</ul>
      <CurveChart title="P-F 건강지수" unit="건강지수" actual={trajectory.healthTrue} predicted={trajectory.healthPred}
        markers={markers} thresholds={[{ value: curves.pThreshold, color: "#b45309" }, { value: curves.fThreshold, color: "#be123c" }]} />
      <CurveChart title="위험 경계 F까지의 RUL" unit="UCI 사이클" actual={trajectory.rulTrue} predicted={trajectory.rulPred} markers={markers} />
    </> : <p className="sim-muted">{part === "cooler" || artifact ? "이 구성품의 P-F 궤적 데이터는 제공되지 않습니다."
      : failed ? "P-F 실험 데이터를 불러오지 못했습니다." : "P-F 실험 데이터를 불러오는 중…"}</p>}
  </section>;
}
