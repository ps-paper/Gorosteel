import { Icon } from "./Icons";
import { formatIndicator, indicators, linePath, representativeIndicators } from "./component-sensors";
import { recentCycleCount, recentRange } from "./sensor-statistics";
import { maintenanceConfig, sensorBaselines, sourceRow } from "./maintenance-dataset";
import { virtualDuration } from "./maintenance-monitoring";
import type { Observation } from "./maintenance-simulation";
import { equipment, statusText } from "./monitoring";
import type { ComponentId, RigData, Severity } from "./monitoring";
import { MaintenanceQueue } from "./MaintenanceConsole";
import { activeMaintenanceAlerts, currentObservation, requiresMaintenance } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";

function StatusBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`ops-status ${severity}`}>
      <i aria-hidden="true" />
      {statusText[severity]}
    </span>
  );
}

const sensorDelta = new Intl.NumberFormat("ko-KR", {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero",
});

function KeySensorCard({ item, observation, history, health, retrospective, onOpen }: {
  item: RigData["components"][number];
  observation: Observation;
  history: readonly Observation[];
  health?: number;
  retrospective: boolean;
  onOpen: () => void;
}) {
  const indicator = representativeIndicators[item.id];
  const { start, end } = recentRange(observation.cycle);
  const values = history.slice(start - 1, end).map(frame =>
    sourceRow(frame.cycle === observation.cycle ? observation.source : frame.source)?.features[indicator] ?? NaN);

  const observed = values.filter(Number.isFinite);
  const current = values.at(-1);
  const baseline = sensorBaselines[indicator]?.mean;
  const delta = current !== undefined && Number.isFinite(current) && baseline !== undefined
    ? sensorDelta.format(current - baseline) : undefined;
  const { unit } = indicators[indicator];
  const deltaUnit = unit === "%" ? "%p" : ` ${unit}`;
  const highlighted = item.severity === "caution" || item.severity === "risk";
  const low = Math.min(...observed);
  const high = Math.max(...observed);
  const x = (index: number) => 5 + index / Math.max(1, values.length - 1) * 170;
  const y = (value: number) => high === low ? 20 : 34 - (value - low) / (high - low) * 28;
  const label = item.id === "pump" ? "효율 계수" : indicators[indicator].name;
  return (
    <button type="button" className={`key-sensor-card ${item.severity}`} onClick={onOpen}>
      <span className="key-sensor-heading">
        <span className="ops-metric-label"><Icon name={item.id} size={16} />{item.name}</span>
        {highlighted && <StatusBadge severity={item.severity} />}
      </span>
      <span className="key-sensor-title">{label} · {indicator}</span>
      <span className="key-sensor-reading">
        <strong>{formatIndicator(indicator, current)}</strong>
        {delta !== undefined && <small>정상 평균 대비 {delta}{deltaUnit}</small>}
      </span>
      <span className="key-sensor-health">
        {health !== undefined && <>건강지수 {health.toFixed(2)} / 1.00{retrospective && <small>사후 산출</small>}</>}
      </span>
      <svg viewBox="0 0 180 40" role="img" aria-label={`Cycle ${start}–${end} 추이`}>
        <path d={linePath(values, x, y)} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        {current !== undefined && Number.isFinite(current) && <circle cx={x(values.length - 1)} cy={y(current)} r="2.8" fill="currentColor" />}
      </svg>
      <span className="key-sensor-range">Cycle {start}–{end} <Icon name="right" size={14} /></span>
    </button>
  );
}

export function DashboardOverview({
  rig: selectedRig,
  onAlerts,
  maintenance,
  trendComponent,
  onTrendComponent,
  onDetail,
}: {
  rig?: RigData;
  onAlerts: () => void;
  maintenance: MaintenanceController;
  trendComponent: ComponentId;
  onTrendComponent: (id: ComponentId) => void;
  onDetail: (id: ComponentId) => void;
}) {
  const run = maintenance.dashboardRun;
  const showingHistory = Boolean(run && !maintenance.current);
  const active = activeMaintenanceAlerts(run);
  const observation = run && currentObservation(run);
  const nextInspection = run && run.status !== "COMPLETED" && run.status !== "STOPPED" &&
    run.nextInspection <= (run.timing?.totalCycles ?? maintenanceConfig.cycles)
    ? virtualDuration(Math.max(0, run.nextInspection - run.observations.length) * (run.timing?.minutesPerCycle ?? maintenanceConfig.minutesPerCycle))
    : undefined;
  const counts = (["normal", "observe", "caution", "risk"] as const).map(level =>
    `${statusText[level]} ${selectedRig?.components.filter(item => item.severity === level).length ?? 0}개`);


  return (
    <div className="page-content home-content ops-overview">
      <section className="ops-summary" aria-label="설비 현황 요약">
        <div className="ops-equipment-brief">
          <span className="ops-equipment-mark" aria-hidden="true">
            <Icon name="cube" size={28} />
          </span>
          <div className="ops-brief-copy">
            <h2>유압 설비 <span>/ HYD-01</span></h2>
            {observation ? <dl>
              {showingHistory
                ? <div><dt>운전 시작 시각</dt><dd>{new Date(run.startedAt).toLocaleString("ko-KR")}</dd></div>
                : <div><dt>다음 정기점검</dt><dd>{nextInspection ?? "운전 기간 내 예정 없음"}</dd></div>}
              <div>
                <dt>정비 현황</dt>
                <dd className="ops-maintenance-summary">
                  <span>복구 확인 {run?.repairs.filter(repair => repair.result === "confirmed").length ?? 0}건</span>
                  {run?.automaticInspection?.after && <span>정기점검 완료</span>}
                  <span>미해결 {run?.alerts.filter(alert => alert.resolvedAt === undefined).length ?? 0}건</span>
                </dd>
              </div>
            </dl> : <p>{maintenance.restoring || maintenance.historyLoading
              ? "저장된 운전 기록을 확인하고 있습니다."
              : "가상 운전을 시작하면 구성품 상태와 센서값이 표시됩니다."}</p>}
          </div>
        </div>
        <section className="ops-metrics ops-component-metrics" aria-labelledby="ops-component-title">
          <h2 id="ops-component-title">구성품별 상태 모니터링</h2>
          {selectedRig ? selectedRig.components.map(item => {
            const reading = run ? currentObservation(run)?.models[item.id] : undefined;
            return <button type="button" key={item.id}
              className={`ops-metric ops-component-metric ${item.severity}`}
              aria-pressed={item.id === trendComponent}
              disabled={showingHistory}
              onClick={() => onDetail(item.id)}>
              <span className="ops-metric-label"><Icon name={item.id} size={18} />{item.name}</span>
              <StatusBadge severity={item.severity} />
              <span className="ops-metric-value">{item.value}<small>{item.unit}</small></span>
              <span className="ops-metric-detail">
                <span>{reading?.labelSeverity ? "실험 정답 · " : ""}{item.metric}</span>
                <span>{item.description}</span>
              </span>
              {reading?.held ? <small className="ops-metric-note">판정 보류 · 냉각기 먼저</small>
                : reading?.lowConfidence ? <small className="ops-metric-note">신뢰도 낮음·참고</small> : null}
            </button>;
          }) : equipment.map(item => <div key={item.id} className="ops-metric">
            <span className="ops-metric-label"><Icon name={item.id} size={18} />{item.name}</span>
            <span className="ops-metric-detail">미평가</span>
          </div>)}
          {selectedRig && <p className="ops-panel-footnote">{counts.join(" · ")}</p>}
        </section>
      </section>

      <section className="panel ops-panel" aria-labelledby="key-sensors-title">
        <div className="ops-panel-heading"><div>
          <h2 id="key-sensors-title">핵심 센서 모니터링</h2>
          {observation && <p>{showingHistory ? "마지막 저장 Cycle" : "현재 가상 Cycle"}까지 최근 {recentCycleCount}개</p>}
        </div></div>
        {run && observation && selectedRig ? <div className="key-sensor-grid">
          {selectedRig.components.map(item => (
            <KeySensorCard key={item.id} item={item} observation={observation} history={run.observations}
              health={maintenance.referenceFor(run, observation.source, item.id, observation.models[item.id]?.reference)?.health}
              retrospective={!run.referenceVersion}
              onOpen={() => onTrendComponent(item.id)} />
          ))}
        </div> : <p>센서값 미수신</p>}
      </section>
        <section className="panel ops-panel ops-events" aria-labelledby="ops-events-title">
          <div className="ops-panel-heading">
            <div>
              <h2 id="ops-events-title">시뮬레이션 경보 요약</h2>
              <p>활성 경보 {active.length}건 · 즉시점검 {active.filter(requiresMaintenance).length}건</p>
            </div>
            {!showingHistory && <button className="ops-text-link" onClick={onAlerts}>알림 센터 <Icon name="forward" size={15} /></button>}
          </div>
          <MaintenanceQueue controller={maintenance} run={run} limit={3} readOnly />
          {run && <ul className="operation-events">
            {run.events.filter(event => ["observe", "caution", "risk", "regular-complete", "deferred", "recovery", "end"].includes(event.kind)).slice(-3).reverse()
              .map((event, index) => <li key={index}><small>Cycle {event.cycle}</small> {event.message}</li>)}
          </ul>}
        </section>
    </div>
  );
}
