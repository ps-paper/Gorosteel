import { useMemo, useState } from "react";
import { formatIndicator, indicators, representativeIndicators } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { classify, statusText } from "./monitoring";
import type { RigData } from "./monitoring";
import { severityColors } from "./severity-colors";
import { pearson, stageText, summarize } from "./sensor-statistics";
import type { componentCohorts } from "./sensor-statistics";
import { getRigCycle } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";

type Cohorts = ReturnType<typeof componentCohorts>;
const severities = ["normal", "observe", "caution", "risk"] as const;

function SensorSelect({ ids, value, onChange, label }: {
  ids: Indicator[];
  value: Indicator;
  onChange: (id: Indicator) => void;
  label: string;
}) {
  return <label className="analysis-select">{label}
    <select value={value} onChange={event => onChange(event.target.value as Indicator)}>
      {ids.map(id => <option key={id} value={id}>{id} · {indicators[id].name}</option>)}
    </select>
  </label>;
}

export function IsolatedStageTable({ cohorts, ids }: { cohorts: Cohorts; ids: Indicator[] }) {
  const { item, stages, isolated } = cohorts;
  return (
    <section aria-label="단일 열화 단계 통계">
      <h3>단일 열화 단계 통계</h3>
      <p className="ops-panel-footnote">나머지 세 구성품 정상 · 안정 플래그 0 · 총 {isolated.length} Cycle. 표준편차는 모집단 기준입니다.</p>
      <div className="analysis-table-scroll" role="region" aria-label="실험 단계별 평균, 표준편차, 표본 수" tabIndex={0}>
        <table className="ops-table analysis-table">
          <thead><tr><th scope="col">지표</th>{stages.map(stage => (
            <th scope="col" key={stage.value}>{stageText(stage.value, item.unit)} · {statusText[stage.severity]}</th>
          ))}</tr></thead>
          <tbody>{ids.map(id => (
            <tr key={id}><th scope="row">{id} · {indicators[id].unit}</th>
              {stages.map(stage => {
                const stats = summarize(stage.isolated.map(row => row.features[id]));
                return <td key={stage.value}>{stats ? <>
                  <strong>{formatIndicator(id, stats.mean)}</strong>
                  <small>표준편차 {stats.std.toFixed(indicators[id].decimals)} · n={stats.count}</small>
                </> : "표본 없음 · n=0"}</td>;
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function CorrelationHeatmap({ rows, ids }: { rows: readonly ReplayCycle[]; ids: Indicator[] }) {
  const correlations = useMemo(() => ids.map(x => ids.map(y => pearson(rows, x, y))), [ids, rows]);
  return (
    <section className="panel ops-panel" aria-label="센서 상관관계 분석">
      <h3>센서 상관관계 분석</h3>
      <p className="ops-panel-footnote">피어슨 상관계수 · 분석 대상 {rows.length} Cycle. 상관계수는 고장 원인이나 영향의 방향을 입증하지 않습니다.</p>
      <div className="analysis-table-scroll" role="region" aria-label="센서 간 피어슨 상관계수" tabIndex={0}>
        <table className="ops-table analysis-table heatmap">
          <thead><tr><th scope="col">센서</th>{ids.map(id => <th scope="col" key={id}>{id}</th>)}</tr></thead>
          <tbody>{ids.map((id, i) => <tr key={id}>
            <th scope="row">{id}</th>
            {ids.map((other, j) => {
              const value = correlations[i][j];
              const background = value === undefined ? undefined
                : `rgba(${value < 0 ? "245, 158, 11" : "33, 103, 194"}, ${Math.abs(value) * .42})`;
              return <td key={other} style={{ background }} title={`${id} / ${other}`}>
                {value?.toFixed(2) ?? "—"}
              </td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}

function StatusDistribution({ rows, cohorts, metric }: {
  rows: readonly ReplayCycle[];
  cohorts: Cohorts;
  metric: Indicator;
}) {
  const { item, index } = cohorts;
  const groups = severities.map(severity => ({
    severity,
    stats: summarize(rows.filter(row => classify(item, row.labels[index]) === severity)
      .map(row => row.features[metric])),
  }));
  const bounds = groups.flatMap(({ stats }) => stats ? [stats.min, stats.max] : []);
  const low = Math.min(...bounds);
  const high = Math.max(...bounds);
  const x = (value: number) => high === low ? 302 : 86 + (value - low) / (high - low) * 432;
  return (
    <section className="panel ops-panel" aria-label="상태별 센서 분포">
      <h3>상태별 센서 분포 · {metric}</h3>
      <p className="ops-panel-footnote">상자는 제1~제3사분위수, 내부 선은 중앙값, 점은 평균, 수염은 최솟값과 최댓값입니다.</p>
      {bounds.length > 0 && <svg viewBox="0 0 550 136" className="analysis-plot" role="img" aria-label={`${metric} 정상·주의·위험 분포`}>
        {groups.map(({ severity, stats }, i) => {
          const y = 21 + 36 * i;
          const color = severityColors[severity];
          return <g key={severity}>
            <text x="8" y={y + 4}>{statusText[severity]}</text>
            {stats ? <>
              <line x1={x(stats.min)} x2={x(stats.max)} y1={y} y2={y} stroke={color} strokeWidth="2" />
              {[stats.min, stats.max].map((value, j) => <line key={j} x1={x(value)} x2={x(value)} y1={y - 6} y2={y + 6} stroke={color} />)}
              <rect x={x(stats.q1)} width={Math.max(1, x(stats.q3) - x(stats.q1))} y={y - 10} height="20" fill={color} opacity=".48" stroke={color} />
              <line x1={x(stats.median)} x2={x(stats.median)} y1={y - 10} y2={y + 10} stroke="var(--ink)" />
              <circle cx={x(stats.mean)} cy={y} r="3.5" fill="var(--blue-text)" />
            </> : <text x="86" y={y + 4}>표본 없음</text>}
          </g>;
        })}
        <text x="86" y="131">{formatIndicator(metric, low)}</text>
        {high !== low && <text x="518" y="131" textAnchor="end">{formatIndicator(metric, high)}</text>}
      </svg>}
      <div className="analysis-table-scroll" role="region" aria-label="상태별 분포 통계" tabIndex={0}>
        <table className="ops-table analysis-table">
          <thead><tr><th scope="col">상태</th><th scope="col">평균</th><th scope="col">제1사분위수</th><th scope="col">중앙값</th><th scope="col">제3사분위수</th><th scope="col">표본 수</th></tr></thead>
          <tbody>{groups.map(({ severity, stats }) => <tr key={severity}>
            <th scope="row">{statusText[severity]}</th>
            {[stats?.mean, stats?.q1, stats?.median, stats?.q3].map((value, i) => (
              <td key={i}>{value === undefined ? "—" : formatIndicator(metric, value)}</td>
            ))}
            <td>{stats?.count ?? 0}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}

function Effects({ cohorts, ids }: { cohorts: Cohorts; ids: Indicator[] }) {
  const { item, stages } = cohorts;
  const degraded = stages.filter(stage => stage.severity !== "normal");
  const [target, setTarget] = useState(degraded[0].value);
  const stage = degraded.find(stage => stage.value === target)!;
  const baseline = stages.find(stage => stage.severity === "normal")!;
  return (
    <section className="panel ops-panel" aria-label="구성품 간 열화 영향 분석">
      <h3>구성품 간 열화 영향 분석</h3>
      <label className="analysis-select">비교 실험 단계
        <select value={target} onChange={event => setTarget(Number(event.target.value))}>
          {degraded.map(stage => <option key={stage.value} value={stage.value}>{stageText(stage.value, item.unit)} · {statusText[stage.severity]}</option>)}
        </select>
      </label>
      <p className="ops-panel-footnote">안정 Cycle의 관측 결과입니다. 각 조건 안에서 선택 구성품의 열화 평균에서 정상 평균을 뺀 값입니다.</p>
      <div className="analysis-table-scroll" role="region" aria-label="단일 및 복합 열화의 정상 대비 변화량" tabIndex={0}>
        <table className="ops-table analysis-table">
          <thead><tr><th scope="col">센서</th><th scope="col">다른 구성품 모두 정상</th><th scope="col">다른 구성품도 열화</th></tr></thead>
          <tbody>{ids.map(id => <tr key={id}><th scope="row">{id}</th>
            {(["isolated", "combined"] as const).map(group => {
              const normal = summarize(baseline[group].map(row => row.features[id]));
              const degraded = summarize(stage[group].map(row => row.features[id]));
              const delta = normal && degraded ? degraded.mean - normal.mean : undefined;
              return <td key={group}>
                <strong>{delta === undefined ? "비교 표본 부족" : `${delta > 0 ? "+" : ""}${formatIndicator(id, delta)}`}</strong>
                <small>정상 n={normal?.count ?? 0} · 열화 n={degraded?.count ?? 0}</small>
              </td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
      <p className="ops-panel-footnote">공학적 가설 · 공통 유압 회로에서는 압력·유량 변화가 여러 센서에 함께 나타날 수 있습니다. 복합 조건은 다른 구성품의 실험 등급 조합이 달라 개별 영향의 크기는 추가 대조 실험이 필요합니다.</p>
    </section>
  );
}

function StageCurve({ cohorts, rig, metric }: { cohorts: Cohorts; rig: RigData; metric: Indicator }) {
  const { item, stages, index } = cohorts;
  const current = rig.components[index];
  const currentValue = getRigCycle(rig.rigId, rig.localCycle)?.features[metric];
  const points = stages.map(stage => summarize(stage.isolated.map(row => row.features[metric])));
  const means = points.flatMap(stats => stats ? [stats.mean] : []);
  const low = Math.min(...means);
  const high = Math.max(...means);
  const x = (i: number) => 108 + i / (stages.length - 1) * 358;
  const y = (value: number) => high === low ? 74 : 112 - (value - low) / (high - low) * 75;
  return (
    <section className="panel ops-panel" aria-label="P-F 기반 열화 상태 상세 분석">
      <h3>P-F 기반 열화 상태 상세 분석 · {metric}</h3>
      <p className="ops-panel-footnote">현재 Cycle {rig.localCycle} · {stageText(current.value, item.unit)} · {statusText[current.severity]} · 측정값 {formatIndicator(metric, currentValue)}</p>
      <svg className="analysis-plot" viewBox="0 0 550 168" role="img" aria-label="실험 열화 단계별 단일 열화 센서 평균">
        {stages.map((stage, i) => (
          <g key={stage.value}>
            <rect x={x(i) - 41} y="24" width="82" height="102" rx="5" fill={severityColors[stage.severity]} opacity={current.value === stage.value ? ".3" : ".09"} />
            {current.value === stage.value && <text x={x(i)} y="15" textAnchor="middle">현재 단계</text>}
            <text x={x(i)} y="141" textAnchor="middle">{stageText(stage.value, item.unit)} · {statusText[stage.severity]}</text>
          </g>
        ))}
        {points.map((point, i) => {
          const previous = points[i - 1];
          return point ? <g key={stages[i].value}>
            {previous && <line x1={x(i - 1)} x2={x(i)} y1={y(previous.mean)} y2={y(point.mean)} stroke="var(--blue-text)" strokeWidth="2" />}
            <circle cx={x(i)} cy={y(point.mean)} r="4" fill="var(--blue-text)" />
            <text x={x(i)} y={y(point.mean) - 9} textAnchor="middle">{formatIndicator(metric, point.mean)}</text>
          </g> : <text key={stages[i].value} x={x(i)} y="79" textAnchor="middle">표본 없음</text>;
        })}
        <text x="275" y="161" textAnchor="middle">실험 열화 단계</text>
      </svg>
      <p className="ops-panel-footnote">선은 안정 단일 열화 조건의 단계 평균을 연결합니다. 가로축은 실험 조건입니다. P는 열화 감지, F는 기능고장을 뜻하며, 이 데이터에서 실제 F 시점, P-F 간격 또는 잔여수명은 산출하지 않습니다.</p>
    </section>
  );
}

export function ComponentAnalysis({ cohorts, ids, rig, rows }: {
  cohorts: Cohorts;
  ids: Indicator[];
  rig: RigData;
  rows: readonly ReplayCycle[];
}) {
  const [metric, setMetric] = useState<Indicator>(representativeIndicators[cohorts.item.id]);
  return (
    <div className="component-analysis" aria-label="센서 상세 분석">
      <CorrelationHeatmap rows={rows} ids={ids} />
      <section className="panel ops-panel" aria-label="분포 및 열화 곡선 지표">
        <SensorSelect ids={ids} value={metric} onChange={setMetric} label="분포·열화 곡선 지표" />
      </section>
      <StatusDistribution rows={rows} cohorts={cohorts} metric={metric} />
      <Effects cohorts={cohorts} ids={ids} />
      <StageCurve cohorts={cohorts} rig={rig} metric={metric} />
    </div>
  );
}
