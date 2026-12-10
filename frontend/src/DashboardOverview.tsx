import type { NormalFeed } from "./normal-feed";
import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { Icon } from "./Icons";
import { Link } from "react-router";
import { formatIndicator, indicators, linePath, representativeIndicators } from "./component-sensors";
import { recentCycleCount, recentRange } from "./sensor-statistics";
import { maintenanceConfig, sensorBaselines, sourceRow } from "./maintenance-dataset";
import type { Observation } from "./maintenance-simulation";
import { equipment, getComponents, statusText } from "./monitoring";
import type { ComponentId, RigData, Series, Severity } from "./monitoring";
import { MaintenancePlayback, MaintenanceRunResult, MaintenanceTimeline } from "./MaintenanceConsole";
import { currentObservation, rankMaintenance } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";
import { FactorySuspense, LazyFactoryViewport } from "./factory-loader";
import { rigId } from "./uci-mapping";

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

function createIdleRig(): RigData {
  const components = getComponents(equipment.map((item) => item.baseline));
  const values = { PS1: 160, PS2: 110, FS1: 6.7, TS1: 35.5, VS1: 0.55, CE: 47.4 };
  return {
    rigId,
    rigName: "유압 설비 1호기",
    localCycle: 0,
    sourceCycleId: 0,
    totalCycles: maintenanceConfig.cycles,
    activeAlerts: 0,
    values,
    components,
    overallSeverity: "normal",
    sourceMode: "maintenance",
    series: Object.fromEntries(Object.entries(values).map(([id, value]) => [id, [value]])) as Series,
    priority: components,
  };
}

function KeySensorCard({ item, observation, history, health, retrospective, selected, onOpen }: {
  item: RigData["components"][number];
  observation: Observation;
  history: readonly Observation[];
  health?: number;
  retrospective: boolean;
  selected: boolean;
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
  const lastIndex = values.length - 1;
  // Repeat the endpoint so the path can interpolate while the initial window fills.
  const pathValues = current !== undefined && observed.length === values.length
    ? Array.from({ length: recentCycleCount }, (_, index) => values[index] ?? current)
    : values;
  const trendPath = linePath(pathValues, index => x(Math.min(index, lastIndex)), y);
  const label = item.id === "pump" ? "효율 계수" : indicators[indicator].name;
  return (
    <button
      type="button"
      className={`key-sensor-card ${item.severity}`}
      data-selected={selected}
      onClick={onOpen}
    >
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
        <path d={trendPath} style={trendPath.trim() ? { "--sensor-trend-path": `path("${trendPath}")` } as CSSProperties : undefined}
          fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {current !== undefined && Number.isFinite(current) && <circle style={{ cx: x(lastIndex), cy: y(current) }} r="2.8" fill="currentColor" />}
      </svg>
    </button>
  );
}

export function DashboardOverview({
  rig: selectedRig,
  normalFeed,
  maintenance,
  trendComponent,
  onPartSelect,
  onTrendComponent,
  onDetail,
}: {
  rig?: RigData;
  normalFeed?: NormalFeed;
  maintenance: MaintenanceController;
  trendComponent: ComponentId;
  onPartSelect: (id: ComponentId) => void;
  onTrendComponent: (id: ComponentId) => void;
  onDetail: (id: ComponentId) => void;
}) {
  const run = maintenance.dashboardRun;
  const showingHistory = Boolean(run && run.id !== maintenance.current?.id);
  const resumeRecord = run?.policyVersion === maintenanceConfig.policyVersion &&
    run.datasetVersion === maintenanceConfig.datasetVersion && run.status !== "COMPLETED"
    ? () => maintenance.activateRecord(run) : undefined;
  const rankedAlerts = run && run.id === maintenance.current?.id ? rankMaintenance(run) : [];
  const observation = run && currentObservation(run);
  const idleRig = useMemo(() => createIdleRig(), []);
  const viewportRig = selectedRig ?? idleRig;
  const activeRun = maintenance.current;
  const [viewportStarted, setViewportStarted] = useState(!maintenance.loading);
  useEffect(() => {
    if (!maintenance.loading) setViewportStarted(true);
  }, [maintenance.loading]);
  const activeSample = activeRun && currentObservation(activeRun);
  const pumpReference = selectedRig && activeRun && activeSample?.source === selectedRig.sourceCycleId
    ? maintenance.referenceFor(activeRun, activeSample.source, "pump", activeSample.models.pump?.reference) : undefined;

  return (
    <div className="page-content home-content ops-overview">
      <section className="panel ops-panel dashboard-playback" aria-label="운전 제어">
        {maintenance.restoring || (maintenance.selected && maintenance.historyLoading)
          ? <p role="status">저장된 실행 불러오는 중</p>
          : maintenance.selected && !run
            ? <p role="status">표시할 실행 상세가 없습니다.</p>
            : <MaintenancePlayback controller={maintenance} run={run} readOnly={Boolean(maintenance.selected)}
              onResumeRecord={resumeRecord} />}
        {maintenance.storageError && <p role="alert" className="sim-cycle-error">브라우저에 실행 기록을 저장하지 못했습니다.</p>}
      </section>

      <div className="dashboard-monitor-split">
        <div className="dashboard-3d-pane">
          {viewportStarted ? <FactorySuspense compact fallbackText="HYD-01 3D 설비 불러오는 중…">
            <LazyFactoryViewport
              embedded
              idle={!selectedRig}
              rig={viewportRig}
              inspectionRun={normalFeed ? undefined : run}
              pumpReference={pumpReference}
              retrospective={!!activeRun && !activeRun.referenceVersion}
              running={activeRun?.status === "RUNNING" || Boolean(normalFeed)}
              productionRun={activeRun}
              selectedId={viewportRig.rigId}
              onSelect={() => {}}
              onOverview={() => {}}
              onEquipment={() => {}}
              activePart={trendComponent}
              onPartSelect={onPartSelect}
              onPartDetail={onDetail}
            />
          </FactorySuspense> : <div className="panel rig-loading rig-loading-compact" role="status">HYD-01 3D 설비 불러오는 중…</div>}
        </div>

        <div className="dashboard-right-pane">
          <section className="panel ops-panel ops-component-panel" aria-labelledby="ops-component-title">
            <div className="ops-panel-heading">
              <h2 id="ops-component-title">구성품별 상태 모니터링</h2>
            </div>
            <div className="ops-component-grid">
              {selectedRig ? selectedRig.components.map((item) => {
                const isSelected = item.id === trendComponent;
                return (
                  <div
                    key={item.id}
                    className={`ops-metric ops-component-metric ${item.severity}`}
                    data-selected={isSelected}
                  >
                    <button
                      type="button"
                      className="ops-component-select-button"
                      aria-pressed={isSelected}
                      onClick={() => onPartSelect(item.id)}
                    >
                      <span className="ops-metric-top">
                        <span className="ops-metric-label"><Icon name={item.id} size={17} />{item.name}</span>
                        <StatusBadge severity={item.severity} />
                      </span>
                      <span className="ops-metric-value">{item.value}<small>{item.unit}</small></span>
                    </button>
                    {!showingHistory && !normalFeed && (
                      <button
                        type="button"
                        className="ops-component-detail-trigger"
                        onClick={() => onDetail(item.id)}
                        aria-label={`${item.name} 진단 상세 열기`}
                        title={`${item.name} 진단 상세`}
                      >
                        상세 <Icon name="right" size={12} />
                      </button>
                    )}
                  </div>
                );
              }) : equipment.map((item) => (
                <div
                  key={item.id}
                  className="ops-metric ops-component-metric"
                  data-selected={item.id === trendComponent}
                >
                  <button
                    type="button"
                    className="ops-component-select-button"
                    aria-pressed={item.id === trendComponent}
                    onClick={() => onPartSelect(item.id)}
                  >
                    <span className="ops-metric-top">
                      <span className="ops-metric-label"><Icon name={item.id} size={17} />{item.name}</span>
                      <span className="ops-status">대기</span>
                    </span>
                    <span className="ops-metric-detail">운전 시작 후 표시</span>
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="panel ops-panel dashboard-operation-alert" aria-labelledby="dashboard-operation-alert-title">
            <div className="ops-panel-heading">
              <h2 id="dashboard-operation-alert-title">설비 이상 알림</h2>
              {rankedAlerts.length > 0 && (
                <span className={`ops-status ${rankedAlerts.some(({ event }) => event.level === "risk") ? "risk" : "caution"}`}>
                  활성 {rankedAlerts.length}건
                </span>
              )}
            </div>
            <div className="dashboard-alert-list" aria-live="polite">
              {rankedAlerts.length ? <ol aria-label="점검 우선순위별 알림">
                {rankedAlerts.map(({ event }) => {
                  const name = equipment.find(item => item.id === event.part)?.name ?? event.part;
                  return <li key={event.id}>
                    <Link className="dashboard-alert-link" to={`/alerts#${event.id}`}
                      aria-label={`${name} ${statusText[event.level]} · 알림 센터에서 열기`} title="알림 센터에서 열기">
                      <span className="dashboard-playback-alert-status">
                        <strong>{name}</strong>
                        <StatusBadge severity={event.level} />
                        <span className="dashboard-alert-sub">
                          {event.deferred ? "작업자 보류" : event.scheduled ? "정기점검 연계" : "즉시점검"}
                        </span>
                      </span>
                      <span className="dashboard-alert-link-icon">
                        <span>{event.level === "risk" ? "조치 열기" : "점검 열기"}</span>
                        <Icon name="right" size={14} />
                      </span>
                    </Link>
                  </li>;
                })}
              </ol> : <p className="dashboard-alert-empty">현재 활성 알림 없음</p>}
            </div>
          </section>
        </div>
      </div>

      <section className="panel ops-panel" aria-labelledby="key-sensors-title">
        <div className="ops-panel-heading">
          <h2 id="key-sensors-title">핵심 센서 모니터링</h2>
          <span className="ops-component-selection">최근 관측 Cycle 기준 · 카드 클릭 시 센서 시계열 이동</span>
        </div>
        {selectedRig && (normalFeed || (run && observation)) ? <div className="key-sensor-grid">
          {selectedRig.components.map(item => (
            <KeySensorCard
              key={item.id}
              item={item}
              observation={normalFeed ? normalFeed.observation : observation!}
              history={normalFeed ? normalFeed.history : run!.observations}
              health={normalFeed || !run || !observation ? undefined : maintenance.referenceFor(run, observation.source, item.id, observation.models[item.id]?.reference)?.health}
              retrospective={!normalFeed && run ? !run.referenceVersion : false}
              selected={item.id === trendComponent}
              onOpen={() => onTrendComponent(item.id)}
            />
          ))}
        </div> : <p className="dashboard-sensor-empty">가상 운전을 시작하면 실시간 센서 추이와 건강지수가 표시됩니다.</p>}
      </section>

      {/* 타임라인은 실행 중인 운전(또는 직접 고른 기록)을 기록한다. 정상 운전 피드는 기록하지 않는다. */}
      <MaintenanceTimeline run={maintenance.selected ? run : maintenance.current} />
      {run && (showingHistory || maintenance.selected) && <MaintenanceRunResult run={run} actions={maintenance.selected ? <>
        {resumeRecord && <button type="button" className="sim-button" disabled={maintenance.remote.removing}
          onClick={resumeRecord}>이어서 실행</button>}
        <button type="button" className="sim-button" disabled={maintenance.remote.removing || !showingHistory}
          onClick={() => {
            if (window.confirm("선택한 실행 기록을 삭제하시겠습니까?")) void maintenance.removeRecord(run.id);
          }}>선택 기록 삭제</button>
        {maintenance.remote.error === "remove" && <p role="alert">서버에서 기록 삭제를 확인하지 못했습니다.</p>}
      </> : undefined} />}
    </div>
  );
}
