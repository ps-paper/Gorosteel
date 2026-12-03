import { useId, useMemo, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { classify, equipment, sampleSeries, statusText } from "./monitoring";
import type { ComponentId, RigData, SensorId, Series, Severity } from "./monitoring";
import { getRigCycle, replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";
import { RigPlaybackControls } from "./RigPlaybackControls";
import type { RigPlayback } from "./rig-playback";
import { SensorChart } from "./SensorChart";
import { severityColors } from "./severity-colors";

import { componentIndicators, formatIndicator, indicators, linePath } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { ComponentAnalysis } from "./ComponentAnalysis";
import { componentCohorts, fullRange, stageText, summarize } from "./sensor-statistics";
import type { CycleRange } from "./sensor-statistics";

const left = 64;
const right = 426;
const top = 15;
const bottom = 106;
const primaryIndicators = {
  cooler: ["CE_mean"],
  valve: ["PS2_std"],
  pump: ["FS1_mean", "SE_mean"],
  accumulator: ["PS1_std", "TS1_mean"],
} satisfies Record<ComponentId, Indicator[]>;

type Reference = ReturnType<typeof summarize>;

function ReferenceCard({ indicator, current, reference }: {
  indicator: Indicator;
  current: number | undefined;
  reference: Reference;
}) {
  const { name, decimals, unit } = indicators[indicator];
  const comparable = reference && reference.count >= 2 ? reference : undefined;
  const delta = comparable && current !== undefined ? current - comparable.mean : undefined;
  const roundedDelta = delta === undefined ? undefined : Number(delta.toFixed(decimals));
  const outside = comparable && current !== undefined && (current < comparable.min || current > comparable.max);
  return (
    <article className="sensor-reference-card">
      <h4>{name} <small>{indicator}</small></h4>
      <dl>
        <div><dt>현재값</dt><dd>{formatIndicator(indicator, current)}</dd></div>
        <div><dt>정상 참조 범위</dt><dd>{comparable
          ? `${comparable.min.toFixed(decimals)}–${comparable.max.toFixed(decimals)} ${unit}`
          : "비교 표본 부족"}</dd></div>
        <div><dt>정상 평균 대비</dt><dd className={outside ? "sensor-reference-deviation" : undefined}>
          {roundedDelta === undefined ? "미산출"
            : `${roundedDelta > 0 ? "+" : ""}${roundedDelta.toFixed(decimals)} ${unit === "%" ? "%p" : unit}`}
        </dd></div>
        <div><dt>표본 수</dt><dd>{reference?.count ?? 0}개</dd></div>
      </dl>
    </article>
  );
}

function x(cycle: number, { start, end }: CycleRange) {
  return end === start ? (left + right) / 2 : left + (cycle - start) / (end - start) * (right - left);
}

function seriesFor(indicator: Indicator, rows: readonly ReplayCycle[], range: CycleRange) {
  const values = rows.map(row => row.features[indicator]);
  const observed = values.filter(Number.isFinite);
  if (!observed.length) return undefined;
  const min = Math.min(...observed);
  const max = Math.max(...observed);
  const padding = (max - min) * 0.08 || Math.max(Math.abs(max) * 0.02, 0.001);
  const low = min - padding;
  const high = max + padding;
  const y = (value: number) => bottom - (value - low) / (high - low) * (bottom - top);
  const path = linePath(values, index => x(range.start + index, range), y);
  return { y, path, ticks: [high, (high + low) / 2, low] };
}

const statusRanges = new Map(equipment.map((component, index) => {
  const ranges: { severity: Severity; start: number; end: number }[] = [];
  for (const row of replayCycles) {
    const severity = classify(component, row.labels[index]);
    const last = ranges.at(-1);
    if (last?.severity === severity) last.end = row.id + 1;
    else ranges.push({ severity, start: row.id + 1, end: row.id + 1 });
  }
  return [component.id, ranges];
}));

function IndicatorChart({ id, component, cycle, range, rows, reference, related = false }: {
  id: Indicator;
  component: ComponentId;
  cycle: number;
  range: CycleRange;
  rows: readonly ReplayCycle[];
  reference?: Reference;
  related?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const meta = indicators[id];
  const plot = useMemo(() => seriesFor(id, rows, range), [id, rows, range]);
  const at = (position: number) => x(position, range);
  const cycleInView = cycle >= range.start && cycle <= range.end;
  const inspected = hover ?? cycle;
  const valueAt = (position: number) => {
    const value = replayCycles[position - 1]?.features[id];
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  };
  const inspectedValue = valueAt(inspected);
  const currentValue = valueAt(cycle);
  const format = (value: number | undefined) => formatIndicator(id, value);

  function inspect(event: PointerEvent<SVGRectElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - bounds.left) / bounds.width;
    const next = Math.max(range.start, Math.min(range.end, Math.round(ratio * (range.end - range.start)) + range.start));
    setHover(next);
  }

  return (
    <figure className="component-indicator sim-chart">
      <div className="indicator-heading">
        <h3>{meta.name} <small>{id}{related && " · 연관 센서"}</small></h3>
        <strong>{format(currentValue)}</strong>
      </div>
      {plot && (
        <svg viewBox="0 0 440 144" role="img" aria-label={`${id} 원본 Cycle 추이, 단위 ${meta.unit}`}>
          {reference && reference.count >= 2 && (
            <rect className="sensor-reference-band" x={left} y={plot.y(reference.max)}
              width={right - left} height={Math.max(1, plot.y(reference.min) - plot.y(reference.max))} />
          )}
          {plot.ticks.map(value => (
            <g key={value}>
              <line className="sim-gridline" x1={left} x2={right} y1={plot.y(value)} y2={plot.y(value)} />
              <text x={left - 7} y={plot.y(value) + 4} textAnchor="end">{value.toFixed(meta.decimals)}</text>
            </g>
          ))}
          <text x={left} y={10}>{meta.unit}</text>
          <path d={plot.path} fill="none" stroke="var(--blue-text)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
          {statusRanges.get(component)?.map(({ severity, start, end }) => {
            if (end < range.start || start > range.end) return null;
            const from = range.start === range.end ? left : at(Math.max(range.start, start - .5));
            const to = range.start === range.end ? right : at(Math.min(range.end, end + .5));
            return <rect key={start} x={from} y={bottom + 5} width={to - from} height={5} fill={severityColors[severity]} />;
          })}
          {cycleInView && <line x1={at(cycle)} x2={at(cycle)} y1={top} y2={bottom + 10} stroke="var(--blue-text)" strokeDasharray="3 3" />}
          {cycleInView && currentValue !== undefined && <circle cx={at(cycle)} cy={plot.y(currentValue)} r={3.5} fill="var(--blue-text)" />}
          {hover !== null && hover !== cycle && <g>
            <line x1={at(hover)} x2={at(hover)} y1={top} y2={bottom} stroke="var(--muted)" />
            {inspectedValue !== undefined && <circle cx={at(hover)} cy={plot.y(inspectedValue)} r={3} fill="var(--muted)" />}
          </g>}
          {[...new Set([range.start, Math.floor((range.start + range.end) / 2), range.end])].map(tick => (
            <text key={tick} x={at(tick)} y={134} textAnchor={range.start === range.end ? "middle" : tick === range.start ? "start" : tick === range.end ? "end" : "middle"}>{tick}</text>
          ))}
          <rect x={left} y={top} width={right - left} height={bottom - top + 10} fill="transparent"
            className="indicator-inspect-area" onPointerMove={inspect} onPointerLeave={() => setHover(null)} />
        </svg>
      )}
      <figcaption>{hover === null ? "현재 " : ""}Cycle {inspected} · {format(inspectedValue)}</figcaption>
    </figure>
  );
}

function SampleWaveform({ series, rig, initialSensor }: {
  series: Series;
  rig: RigData;
  initialSensor: SensorId;
}) {
  const [sensor, setSensor] = useState(initialSensor);
  return <SensorChart series={series} cycle={rig.localCycle} sensor={sensor} onSensor={setSensor}
    subtitle={`원본 ID ${rig.sourceCycleId} · 초별 평균`} />;
}

export function RigCycleChart({ rig, component, onComponent, playback }: {
  rig: RigData;
  component: ComponentId;
  onComponent: (component: ComponentId) => void;
  playback: RigPlayback;
}) {
  const id = useId();
  const measuredSeries = sampleSeries(rig.sourceCycleId);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const cohorts = useMemo(() => componentCohorts(component), [component]);
  const primary: readonly Indicator[] = primaryIndicators[component];
  const allIndicators = useMemo(() => [...new Set([
    ...primary, ...componentIndicators[component].primary, ...componentIndicators[component].related,
  ])], [component, primary]);
  const row = getRigCycle(rig.rigId, rig.localCycle);
  const selectedState = rig.components[cohorts.index];
  const references = useMemo(() => {
    const matched = row ? replayCycles.filter(sample =>
      sample.id !== row.id && sample.labels[equipment.length] === 0 &&
      sample.labels[cohorts.index] === cohorts.item.baseline &&
      equipment.every((_, index) => index === cohorts.index || sample.labels[index] === row.labels[index]),
    ) : [];
    return new Map(primary.map(indicator => [indicator, summarize(matched.map(sample => sample.features[indicator]))]));
  }, [cohorts, primary, row]);

  function changeTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };
    const next = event.key === "Home" ? 0 : event.key === "End" ? equipment.length - 1
      : (index + (offsets[event.key] ?? 0) + equipment.length) % equipment.length;
    if (next === index) return;
    event.preventDefault();
    onComponent(equipment[next].id);
    document.getElementById(`${id}-${equipment[next].id}`)?.focus();
  }

  return (
    <section className="panel sensor-panel component-trends" aria-labelledby={`${id}-title`}>
      <div className="panel-heading">
        <div>
          <h2 id={`${id}-title`}>구성품별 센서 변화 추이</h2>
        </div>
      </div>
      <div className="component-trend-tabs" role="tablist" aria-label="센서 추이 구성품">
        {equipment.map((item, index) => (
          <button type="button" role="tab" key={item.id} id={`${id}-${item.id}`}
            aria-selected={item.id === component} aria-controls={`${id}-plots`}
            tabIndex={item.id === component ? 0 : -1}
            onClick={() => onComponent(item.id)} onKeyDown={event => changeTab(event, index)}>
            {item.name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-plots`} aria-labelledby={`${id}-${component}`}>
        <div className="analysis-cycle-status sensor-stage">
          <strong>UCI 실험 라벨</strong>
          {row && selectedState ? <span className={`ops-status ${selectedState.severity}`}>
            {component === "pump"
              ? (["정상", "약한 누설", "심한 누설"][selectedState.value] ?? statusText[selectedState.severity])
              : `${statusText[selectedState.severity]} · ${stageText(selectedState.value, selectedState.unit)}`}
          </span> : <span>미확보</span>}
        </div>
        <label className="component-trend-seek">
          현재 Cycle 이동
          <input type="range" min="1" max={rig.totalCycles} value={rig.localCycle}
            aria-valuetext={`Cycle ${rig.localCycle}`} onChange={event => playback.seek(Number(event.target.value))} />
        </label>
        <div className="workspace-playback">
          <strong>{rig.rigId} &middot; Cycle {rig.localCycle} / {rig.totalCycles}</strong>
          <RigPlaybackControls rig={rig.rigId} playback={playback} variant="minimal" />
        </div>
        <section className="sensor-trend-section">
          <h3>정상 참조 비교</h3>
          <p className="ops-panel-footnote">다른 구성품의 실험 등급이 같은 안정 정상 표본의 최솟값과 최댓값입니다. 현재 사이클은 비교 표본에서 제외합니다.</p>
          <div className="component-indicator-grid">
            {primary.map(indicator => <ReferenceCard key={indicator} indicator={indicator}
              current={row?.features[indicator]} reference={references.get(indicator)} />)}
          </div>
        </section>
        <section className="sensor-trend-section">
          <h3>주요 센서 추이</h3>
          <div className="component-indicator-grid">
            {primary.map(indicator => (
              <IndicatorChart key={`${component}-${indicator}`} id={indicator} component={component}
                cycle={rig.localCycle} range={fullRange} rows={replayCycles} reference={references.get(indicator)} />
            ))}
          </div>
          <div className="component-trend-legend">
            <span><i className="sensor-reference-band" />정상 참조 범위</span>
            <span><i className="sensor-cycle-marker" />선택 Cycle</span>
            <span>하단 띠 · UCI 실험 라벨</span>
            {(["normal", "caution", "risk"] as const).map(severity => (
              <span key={severity}><i style={{ background: severityColors[severity] }} />{statusText[severity]}</span>
            ))}
          </div>
        </section>
        <details className="sim-rules component-related-indicators sensor-trend-section"
          onToggle={event => setDetailsOpen(event.currentTarget.open)}>
          <summary className="component-indicator-section-title">연관 센서 및 상세 분석</summary>
          {detailsOpen && <>
            <div className="component-indicator-grid">
              {allIndicators.filter(indicator => !primary.includes(indicator)).map(indicator => (
                <IndicatorChart key={`${indicator}`} id={indicator} component={component}
                  cycle={rig.localCycle} range={fullRange} rows={replayCycles} related />
              ))}
            </div>
            {measuredSeries && (
              <details className="sim-rules">
                <summary>현재 Cycle의 60초 파형</summary>
                <SampleWaveform key={`${component}-${rig.sourceCycleId}`} series={measuredSeries} rig={rig}
                  initialSensor={cohorts.item.sensor} />
              </details>
            )}
            <ComponentAnalysis key={component} cohorts={cohorts} ids={allIndicators} rig={rig} rows={replayCycles} />
          </>}
        </details>
        <p className="ops-panel-footnote">센서값은 60초 원본 샘플의 평균 또는 모집단 표준편차입니다. 주요·연관 지표는 분석 후보이며 여러 구성품과 관련될 수 있습니다.</p>
      </div>
    </section>
  );
}
