import { useId, useMemo, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { classify, equipment, getComponents, sampleSeries, statusText } from "./monitoring";
import type { ComponentId, RigData, SensorId, Series, Severity } from "./monitoring";
import { replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";
import { SensorChart } from "./SensorChart";
import { severityColors } from "./severity-colors";

import { componentIndicators, formatIndicator, indicators, linePath } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { ComponentAnalysis, IsolatedStageTable } from "./ComponentAnalysis";
import { componentCohorts, fullRange, stageText } from "./sensor-statistics";
import type { CycleRange } from "./sensor-statistics";

const left = 64;
const right = 426;
const top = 15;
const bottom = 106;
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

function IndicatorChart({ id, component, cycle, range, rows, onInspect, related = false }: {
  id: Indicator;
  component: ComponentId;
  cycle: number;
  range: CycleRange;
  rows: readonly ReplayCycle[];
  onInspect: (cycle: number | null) => void;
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
    onInspect(next);
  }

  return (
    <figure className="component-indicator sim-chart">
      <div className="indicator-heading">
        <h3>{meta.name} <small>{id}{related && " · 연관 센서"}</small></h3>
        <strong>{format(currentValue)}</strong>
      </div>
      {plot && (
        <svg viewBox="0 0 440 144" role="img" aria-label={`${id} 원본 Cycle 추이, 단위 ${meta.unit}`}>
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
            className="indicator-inspect-area" onPointerMove={inspect} onPointerLeave={() => { setHover(null); onInspect(null); }} />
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

export function RigCycleChart({ rig, component, onComponent, onCycle }: {
  rig: RigData;
  component: ComponentId;
  onComponent: (component: ComponentId) => void;
  onCycle: (cycle: number) => void;
}) {
  const id = useId();
  const selected = equipment.find(item => item.id === component)!;
  const measuredSeries = sampleSeries(rig.sourceCycleId);
  const [analysisMode, setAnalysisMode] = useState<"full" | "isolated">("full");
  const [range, setRange] = useState(fullRange);
  const [draft, setDraft] = useState({ start: "1", end: String(fullRange.end) });
  const [rangeError, setRangeError] = useState(false);
  const [inspected, setInspected] = useState<number | null>(null);
  const cohorts = useMemo(() => componentCohorts(component), [component]);
  const visibleRows = useMemo(() => replayCycles.slice(range.start - 1, range.end), [range]);
  const { primary, related } = componentIndicators[component];
  const allIndicators = useMemo(() => [...primary, ...related], [primary, related]);
  const analyzedRows = analysisMode === "isolated" ? cohorts.isolated : visibleRows;
  const inspectedCycle = inspected ?? rig.localCycle;
  const inspectedComponents = inspected == null ? rig.components : getComponents(replayCycles[inspected - 1].labels);

  function applyRange(next: CycleRange) {
    setRange(next);
    setDraft({ start: String(next.start), end: String(next.end) });
    setInspected(null);
    setRangeError(false);
  }

  function zoom(factor: number) {
    const length = Math.min(fullRange.end, Math.max(1, Math.round((range.end - range.start + 1) * factor)));
    const focus = rig.localCycle >= range.start && rig.localCycle <= range.end
      ? rig.localCycle : (range.start + range.end) / 2;
    const start = Math.max(1, Math.min(fullRange.end - length + 1, Math.round(focus - (length - 1) / 2)));
    applyRange({ start, end: start + length - 1 });
  }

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
          <p>{rig.rigId} · 현재 Cycle {rig.localCycle} / {rig.totalCycles} · UCI 과거 실험 데이터 분석</p>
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
        <div className="component-trend-tabs" role="group" aria-label="분석 모드">
          <button type="button" aria-pressed={analysisMode === "full"} onClick={() => { setAnalysisMode("full"); setInspected(null); }}>전체 운전 추이</button>
          <button type="button" aria-pressed={analysisMode === "isolated"} onClick={() => { setAnalysisMode("isolated"); setInspected(null); }}>단일 열화 분석</button>
        </div>
        <div className="analysis-cycle-status" aria-label="Cycle 구성품 상태">
          <strong>{inspected === null ? "현재" : "조회"} Cycle {inspectedCycle}</strong>
          {inspectedComponents.map(item => <span key={item.id} className={`ops-status ${item.severity}`}>
            {item.name} · {statusText[item.severity]} · {stageText(item.value, item.unit)}
          </span>)}
        </div>
        <label className="component-trend-seek">
          현재 Cycle 이동
          <input type="range" min="1" max={rig.totalCycles} value={rig.localCycle}
            aria-valuetext={`Cycle ${rig.localCycle}`} onChange={event => onCycle(Number(event.target.value))} />
        </label>
        {analysisMode === "full" ? <>
          <form className="analysis-range" noValidate onSubmit={event => {
            event.preventDefault();
            const start = Number(draft.start);
            const end = Number(draft.end);
            if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end || end > fullRange.end) {
              setRangeError(true);
              return;
            }
            applyRange({ start, end });
          }}>
            <label>시작 Cycle <input type="number" min="1" max={fullRange.end} value={draft.start} onChange={event => setDraft({ ...draft, start: event.target.value })} /></label>
            <label>끝 Cycle <input type="number" min="1" max={fullRange.end} value={draft.end} onChange={event => setDraft({ ...draft, end: event.target.value })} /></label>
            <button className="sim-button" type="submit">구간 적용</button>
            <button className="sim-button" type="button" disabled={range.start === range.end} onClick={() => zoom(.5)}>확대</button>
            <button className="sim-button" type="button" disabled={visibleRows.length === fullRange.end} onClick={() => zoom(2)}>축소</button>
            <button className="sim-button" type="button" onClick={() => applyRange(fullRange)}>전체 구간</button>
          </form>
          {rangeError && <p className="sim-cycle-error" role="alert">1~{fullRange.end} 사이에서 시작 Cycle과 끝 Cycle을 순서대로 입력하세요.</p>}
          <p className="ops-panel-footnote">Cycle {range.start}–{range.end} · {visibleRows.length}개 · 복합 열화 조건 포함
            {rig.localCycle < range.start || rig.localCycle > range.end ? " · 현재 Cycle은 조회 범위 밖" : ""}</p>
          <h3 className="component-indicator-section-title">주요 진단 지표</h3>
          <div className="component-indicator-grid">
            {primary.map(indicator => (
              <IndicatorChart key={`${component}-${indicator}-${range.start}-${range.end}`} id={indicator} component={component}
                cycle={rig.localCycle} range={range} rows={visibleRows} onInspect={setInspected} />
            ))}
          </div>
          <div className="component-trend-legend">
            <span>원본 Cycle 번호 · 선택 구성품 상태</span>
            {(["normal", "observe", "caution", "risk"] as const).map(severity => (
              <span key={severity}><i style={{ background: severityColors[severity] }} />{statusText[severity]}</span>
            ))}
          </div>
          <details key={component} className="sim-rules component-related-indicators"
            onToggle={event => { if (!event.currentTarget.open) setInspected(null); }}>
            <summary className="component-indicator-section-title">연관 센서 지표 ({related.length}개)</summary>
            <div className="component-indicator-grid">
              {related.map(indicator => (
                <IndicatorChart key={`${indicator}-${range.start}-${range.end}`} id={indicator} component={component}
                  cycle={rig.localCycle} range={range} rows={visibleRows} onInspect={setInspected} related />
              ))}
            </div>
          </details>
        </> : <>
          <IsolatedStageTable cohorts={cohorts} ids={primary} />
          <details className="sim-rules component-related-indicators">
            <summary className="component-indicator-section-title">연관 센서 지표 ({related.length}개)</summary>
            <IsolatedStageTable cohorts={cohorts} ids={related} />
          </details>
        </>}
        <p className="ops-panel-footnote">센서값은 60초 원본 샘플의 평균 또는 모집단 표준편차입니다. 주요·연관 지표는 분석 후보이며 여러 구성품과 관련될 수 있습니다.</p>
      </div>
      {measuredSeries && (
        <details className="sim-rules">
          <summary>기존 표본의 60초 파형</summary>
          <SampleWaveform key={`${component}-${rig.sourceCycleId}`} series={measuredSeries} rig={rig}
            initialSensor={selected.sensor} />
        </details>
      )}
      <ComponentAnalysis key={component} cohorts={cohorts} ids={allIndicators} rig={rig} rows={analyzedRows} />
    </section>
  );
}
