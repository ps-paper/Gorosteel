import type { NormalFeed } from "./normal-feed";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Icon } from "./Icons";
import { Link } from "react-router";
import { componentIndicators, formatIndicator, indicators, linePath, representativeIndicators } from "./component-sensors";
import { recentCycleCount, recentRange } from "./sensor-statistics";
import { maintenanceConfig, sensorBaselines, sourceRow } from "./maintenance-dataset";
import type { Observation } from "./maintenance-simulation";
import { equipment, getComponents, metricDisplay, statusText } from "./monitoring";
import type { ComponentId, RigData, Series, Severity } from "./monitoring";
import { MaintenancePlayback, MaintenanceRunResult, MaintenanceTimeline } from "./MaintenanceConsole";
import { currentObservation, rankMaintenance } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";
import { FactorySuspense, LazyFactoryViewport } from "./factory-loader";
import { rigId } from "./uci-mapping";
import { severityColors } from "./severity-colors";
import { DashboardSpareCard } from "./DashboardSpareCard";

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

/**
 * 설비 데이터 정보: 센서 시계열(구성품별 주요 센서·대표 지표·건강지수)을 현재 관측 Cycle 기준으로 한 표에 모은다.
 */
function EquipmentDataPanel({ rig, observation, healthFor, healthPending }: {
  rig?: RigData;
  observation?: Observation;
  healthFor: (id: ComponentId) => number | undefined;
  /** 가상 운전 전(정상 데모 피드 등)이라 건강지수가 아직 없는 상태 */
  healthPending?: boolean;
}) {
  const row = observation ? sourceRow(observation.source) : undefined;
  const value = (indicator: keyof typeof indicators) => {
    const raw = row?.features[indicator as keyof NonNullable<typeof row>["features"]];
    return Number.isFinite(raw) ? (raw as number).toFixed(indicators[indicator].decimals) : "—";
  };
  return (
    <section className="panel ops-panel equipment-data-panel" aria-labelledby="equipment-data-title">
      <div className="ops-panel-heading">
        <h2 id="equipment-data-title">설비 데이터 정보</h2>
      </div>
      <table className="equipment-data-table">
        <thead>
          <tr><th scope="col">설비</th><th scope="col">주요 센서</th><th scope="col">대표 지표</th><th scope="col">건강지수</th><th scope="col">상태</th></tr>
        </thead>
        <tbody>
          {(rig?.components ?? []).map(item => {
            const representative = representativeIndicators[item.id];
            const primary = componentIndicators[item.id].primary.find(id => id !== representative)!;
            const health = healthFor(item.id);
            return (
              <tr key={item.id} data-severity={item.severity}>
                <th scope="row">{item.name}</th>
                <td title={`${indicators[primary].name} (${primary})`}>{value(primary)}<small>{indicators[primary].unit}</small></td>
                <td title={`${indicators[representative].name} (${representative})`}>{value(representative)}<small>{indicators[representative].unit}</small></td>
                <td>{health !== undefined ? health.toFixed(2)
                  : healthPending || !observation ? <span className="equipment-health-pending" title="가상 운전을 시작하면 계산됩니다">대기</span> : "—"}</td>
                <td><StatusBadge severity={item.severity} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rig && <p className="dashboard-sensor-empty">운전 시작 후 표시</p>}
      {rig && (healthPending || !observation) && <p className="dashboard-sensor-empty equipment-health-note">건강지수(1.00 = 정상)는 가상 운전을 시작하면 계산됩니다.</p>}
    </section>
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
  const doneAlerts = run && run.id === maintenance.current?.id ? run.alerts.filter(alert => alert.resolvedAt !== undefined).length : 0;
  const observation = run && currentObservation(run);
  const idleRig = useMemo(() => createIdleRig(), []);
  const viewportRig = selectedRig ?? idleRig;
  const activeRun = maintenance.current;
  const [viewportStarted, setViewportStarted] = useState(!maintenance.loading);
  useEffect(() => {
    if (!maintenance.loading) setViewportStarted(true);
  }, [maintenance.loading]);
  const activeSample = activeRun && currentObservation(activeRun);
  // 배경 3D의 도구 막대·범례·점검 패널을 오버레이 사이(가운데 영역)에 맞추도록 위치를 CSS 변수로 넘긴다.
  const hero = useRef<HTMLDivElement>(null);
  // 3D 화면을 조작(드래그·휠)하는 동안 오버레이 패널을 숨기고, 조작이 멈춘 뒤 1.5초 지나면 다시 보인다(상단 제목 줄은 유지).
  const backdrop = useRef<HTMLDivElement>(null);
  const [interacting, setInteracting] = useState(false);
  // 구성품 카드 "상세" → 배경 3D를 해당 구성품의 열화 부위 내부 보기로 줌인.
  const [focusRequest, setFocusRequest] = useState<{ id: ComponentId; nonce: number }>();
  // 패널 숨김 타이머는 3D 조작과 "상세" 줌인이 함께 쓴다. 나중 동작이 앞의 예약을 덮어쓰므로,
  // 줌인 중·후에 사용자가 3D를 만지면 그 조작 기준(멈춘 뒤 1.5초)으로 다시 보인다.
  const panelTimer = useRef<number | undefined>(undefined);
  function focusComponent(id: ComponentId) {
    onPartSelect(id);
    setFocusRequest({ id, nonce: Date.now() });
    window.clearTimeout(panelTimer.current);
    setInteracting(true);
    // 줌인(외부 1.4초 → 투명 내부 1.4초 → 부위 확대 약 1.3초)이 끝난 뒤 별도 조작이 없으면 2초 후 다시 보인다.
    panelTimer.current = window.setTimeout(() => setInteracting(false), 1400 + 2000);
  }
  useEffect(() => {
    const node = backdrop.current;
    if (!node) return;
    let dragging = false;
    const hide = () => { window.clearTimeout(panelTimer.current); setInteracting(true); };
    const showLater = (delay = 1500) => { window.clearTimeout(panelTimer.current); panelTimer.current = window.setTimeout(() => setInteracting(false), delay); };
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      dragging = true; hide();
    };
    // 3D 도구 막대(내부 보기·시점 초기화·배치도 등) 버튼도 시점을 움직이므로 같은 방식으로 숨긴다.
    // 카메라 이동(약 1.3초)이 끝난 뒤 1.5초 지나 다시 보인다.
    const onToolClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".embedded-stage-actions button, .factory-component-view-actions button")) return;
      hide(); showLater(1300 + 1500);
    };
    // 모바일 확대·축소 버튼(body에 붙어 있어 backdrop 밖)도 누르는 동안 패널을 숨겨 3D가 보이게 한다.
    const onZoomClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".embedded-zoom-actions button")) return;
      hide(); showLater(2500);
    };
    document.addEventListener("click", onZoomClick);
    const onMove = () => { if (dragging) hide(); };
    const onUp = () => { if (!dragging) return; dragging = false; showLater(); };
    node.addEventListener("click", onToolClick);
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      hide(); showLater();
    };
    node.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    node.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.clearTimeout(panelTimer.current);
      node.removeEventListener("click", onToolClick);
      document.removeEventListener("click", onZoomClick);
      node.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      node.removeEventListener("wheel", onWheel);
    };
  }, []);
  useLayoutEffect(() => {
    const node = hero.current;
    if (!node) return;
    const update = () => {
      const top = node.getBoundingClientRect().top + window.scrollY;
      const sensors = node.querySelector<HTMLElement>(".dashboard-sensor-overlay");
      const bottom = sensors ? sensors.getBoundingClientRect().top + window.scrollY : top + node.offsetHeight;
      document.documentElement.style.setProperty("--hero-top", `${Math.round(top)}px`);
      document.documentElement.style.setProperty("--hero-bottom", `${Math.round(bottom)}px`);
      // 3D 상세(내부 부품) 패널은 재생 버튼 묶음 바로 아래에서 시작한다(사용자 요청).
      const controls = node.parentElement?.querySelector<HTMLElement>(".dashboard-playback .v3-controls") ??
        node.parentElement?.querySelector<HTMLElement>(".dashboard-playback");
      const controlsBottom = controls ? controls.getBoundingClientRect().bottom + window.scrollY : top;
      document.documentElement.style.setProperty("--details-top", `${Math.round(Math.min(top, controlsBottom + 10))}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener("resize", update);
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  const pumpReference = selectedRig && activeRun && activeSample?.source === selectedRig.sourceCycleId
    ? maintenance.referenceFor(activeRun, activeSample.source, "pump", activeSample.models.pump?.reference) : undefined;

  return (
    <div className="page-content home-content ops-overview dashboard-immersive" data-interacting={interacting}>
      <section className="panel ops-panel dashboard-playback" aria-label="운전 제어">
        {maintenance.restoring || (maintenance.selected && maintenance.historyLoading)
          ? <p role="status">저장된 실행 불러오는 중</p>
          : maintenance.selected && !run
            ? <p role="status">표시할 실행 상세가 없습니다.</p>
            : <MaintenancePlayback controller={maintenance} run={run} readOnly={Boolean(maintenance.selected)}
              onResumeRecord={resumeRecord} />}
        {maintenance.storageError && <p role="alert" className="sim-cycle-error">브라우저에 실행 기록을 저장하지 못했습니다.</p>}
      </section>

      {/* 3D 모니터링 화면을 페이지 전체 배경으로 깔고, 상태 패널·센서 카드는 그 위 반투명 오버레이로 둔다. */}
      <div className="dashboard-3d-backdrop" ref={backdrop}>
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
              focusRequest={focusRequest}
            />
          </FactorySuspense> : <div className="panel rig-loading rig-loading-compact" role="status">HYD-01 3D 설비 불러오는 중…</div>}
      </div>

      <div className="dashboard-hero" ref={hero}>
        <div className="dashboard-left-pane">
          <EquipmentDataPanel rig={selectedRig} observation={normalFeed ? normalFeed.observation : observation}
            healthPending={Boolean(normalFeed) || !run}
            healthFor={id => normalFeed || !run || !observation ? undefined
              : maintenance.referenceFor(run, observation.source, id, observation.models[id]?.reference)?.health} />
        </div>
        <div className="dashboard-hero-center" aria-hidden="true" />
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
                      <span className="ops-metric-value" data-text={item.id === "pump" || undefined}>{metricDisplay(item).value}<small>{metricDisplay(item).unit}</small></span>
                    </button>
                    {/* "상세"는 3D 열화 부위 줌인만 하므로 운전이 없거나 이력을 볼 때도 항상 보인다(사용자 요청). */}
                    {(
                      <button
                        type="button"
                        className="ops-component-detail-trigger"
                        onClick={() => focusComponent(item.id)}
                        aria-label={`${item.name} 열화 부위 3D 내부 보기`}
                        title={`${item.name} 열화 부위 3D 내부 보기`}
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
              {doneAlerts > 0 && <Link className="ops-status normal dashboard-done-count" to="/alerts#done-alerts"
                title="알림센터 정비 완료 목록 보기">점검 완료 {doneAlerts}건</Link>}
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
          <DashboardSpareCard run={normalFeed ? undefined : run} />
        </div>

        <section className="panel ops-panel dashboard-sensor-overlay" aria-labelledby="key-sensors-title">
          <div className="ops-panel-heading">
            <div className="key-sensors-title-row">
            <h2 id="key-sensors-title">핵심 센서 모니터링</h2>
            {/* 3D 화면 안에 있던 상태 범례를 제목 오른쪽으로 옮겼다. */}
            <div className="embedded-stage-legend" aria-label="상태 범례">
              {(["normal", "observe", "caution", "risk"] as const).map(severity => (
                <span key={severity}><i style={{ background: severityColors[severity] }} />{statusText[severity]}</span>
              ))}
            </div>
          </div>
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
      </div>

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
