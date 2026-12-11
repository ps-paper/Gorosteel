import { isExperimentalLabelFeed, modelSource } from "./model-feed-service";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { alertRigPath, alertSnapshot } from "./alert-rig-path";
import { ModelReference } from "./ModelReference";
import { observationHealth } from "./simulation-model-feed";
import { Link, useLocation, useSearchParams } from "react-router";
import { InspectionHistory, MaintenanceReport, inspectionWhen } from "./MaintenanceReport";
import { Icon } from "./Icons";
import { classify, equipment, statusText } from "./monitoring";
import type { ComponentId } from "./monitoring";
import { componentIndicators, formatIndicator, indicators, linePath } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { maintenanceConfig, partSensorBaselines, operatingMinutes, sourceRow, stableConditionCounts } from "./maintenance-dataset";
import { activeMaintenanceAlerts, canDeferMaintenance, currentObservation, partsWaitSummary, partsWaitingNow, rankMaintenance, requiresMaintenance, scheduledInspectionLabel } from "./maintenance-simulation";
import { sparePart } from "./spare-parts";
import { batchTarget, isPendingRepair, openImmediateAlerts, pendingReports } from "./maintenance-batch";
import type { MaintenanceRun, RunStatus } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";

const statusLabels: Record<RunStatus, string> = {
  IDLE: "운전 대기", RUNNING: "운전 중", PAUSED: "수동 일시정지",
  MAINTENANCE_REQUIRED: "운전 일시정지 · 예방점검 대기", MAINTENANCE_VERIFYING: "운전 일시정지 · 복구 검증",
  AUTO_INSPECTING: "자동 정기점검 중", INSPECTION_FAILED: "오류 · 추가 확인 필요",
  COMPLETED: "운전 완료", STOPPED: "사용자 종료",
};
const repairText = { confirmed: "가상 정상 복구", abnormal: "추가 점검 필요", unverified: "복구 검증 보류", unavailable: "일치 표본 부족" };
const clock = (at: number) => new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
const number = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 3 });
const component = (id: ComponentId) => equipment.find(item => item.id === id)!;
const duration = (minutes: number) => minutes % 1440 === 0 ? `${minutes / 1440}일`
  : `${Math.floor(minutes / 1440)}일 ${Math.floor(minutes % 1440 / 60)}시간 ${Math.floor(minutes % 60)}분`;

const sensorName = (metric: Indicator) => ({
  CE_mean: "평균 냉각 효율", CP_mean: "평균 냉각 능력", TS1_mean: "평균 온도 1", TS2_mean: "평균 온도 2",
} as Partial<Record<Indicator, string>>)[metric] ?? indicators[metric].name;
const percent = (value: number | undefined) => {
  if (value === undefined) return "—";
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? "±0%" : `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("ko-KR")}%`;
};
const alertTarget = (id: string) => `/alerts#${id}`;

function sensorComparison(part: ComponentId, metric: Indicator, value: number | undefined) {
  const stats = partSensorBaselines[part][metric];
  const delta = stats && value !== undefined && Number.isFinite(value) ? value - stats.mean : undefined;
  return { metric, value, stats,
    change: stats && delta !== undefined && Math.abs(stats.mean) > 1e-9 ? 100 * delta / stats.mean : undefined,
    outside: stats && value !== undefined && Number.isFinite(value) && (value < stats.min || value > stats.max) };
}

/** 정비 대기 묶음 상태(사용자 요청): 빠른 진행률·중단, 또는 대기만 남았을 때 '대기 정비 실행'. */
function BatchRepairBar({ run, controller }: { run: MaintenanceRun; controller: MaintenanceController }) {
  const waiting = pendingReports(run);
  const batch = run.batchRepair;
  if (!waiting.length) return null;
  const now = run.observations.length;
  if (batch && batch.stoppedAt === undefined) {
    const span = Math.max(1, batch.target - batch.from);
    return <div className="maintenance-progress batch-repair-bar" role="status">
      <span>정비 대기 {waiting.length}건 · {batch.target.toLocaleString("ko-KR")} Cycle 입고까지 빠른 진행 ({now.toLocaleString("ko-KR")} Cycle)</span>
      <progress aria-label="입고까지 빠른 진행" max={span} value={Math.min(span, now - batch.from)} />
      <button type="button" className="sim-button" onClick={() => controller.stopBatchRepair(run.id)}>중단</button>
    </div>;
  }
  const others = openImmediateAlerts(run).length;
  const plan = batchTarget(run);
  return <div className="maintenance-progress batch-repair-bar">
    <span>{batch?.stoppedAt !== undefined ? `새 즉시점검 알림으로 ${batch.stoppedAt.toLocaleString("ko-KR")} Cycle에서 멈춤 · ` : ""}
      정비 대기 {waiting.length}건{others ? ` · 즉시점검 ${others}건을 처리하면 함께 정비합니다` :
        plan ? ` · ${plan.target.toLocaleString("ko-KR")} Cycle 입고 후 함께 정비${plan.capped ? " (실행 끝에 맞춤)" : ""}` : " · 입고 사이클 미확보"}</span>
    {!others && plan && <button type="button" className="sim-button sim-primary" disabled={controller.modelUnavailable}
      onClick={() => controller.startBatchRepair(run.id)}>대기 정비 실행</button>}
  </div>;
}

/** 처리한 알림도 지우지 않고 남긴다(사용자 요청): 버튼 자리에 '점검 완료' 또는 '정기점검 완료'를 보이고 리포트를 연다. */
function CompletedAlerts({ run }: { run: MaintenanceRun }) {
  const done = run.alerts.filter(alert => alert.resolvedAt !== undefined).sort((a, b) => b.cycle - a.cycle);
  if (!done.length) return null;
  return <div className="v3-queue maintenance-done-list" aria-label="처리한 알림">{done.map(alert => {
    const report = run.inspectionReports?.find(item => item.alertId === alert.id);
    const automatic = report?.autoResult?.kind === "completed" || (!report?.submissions.length);
    const label = automatic ? "정기점검 완료" : "점검 완료";
    return <article key={alert.id} className="maintenance-card maintenance-card-done" aria-label={`${component(alert.part).name} ${label}`}>
      <header className="maintenance-card-head">
        <h3>{component(alert.part).name}<span className={`ops-status ${alert.level}`}>{statusText[alert.level]}</span></h3>
      </header>
      <div className="maintenance-card-meta"><strong className="maintenance-action-label" data-level="done">{label}</strong>
        <span>{alert.cycle.toLocaleString("ko-KR")} Cycle 발생</span>
        {report?.autoResult && <span>{report.autoResult.cycle.toLocaleString("ko-KR")} Cycle 정기점검</span>}</div>
      {report?.autoResult?.note && <p className="sim-muted">{report.autoResult.note}</p>}
      <div className="sim-actions maintenance-actions">
        {report ? <Link className="sim-button maintenance-link maintenance-done-button" to={`/alerts?inspection=${encodeURIComponent(report.id)}`}>✓ {label}</Link>
          : <span className="sim-button maintenance-done-button" aria-disabled="true">✓ {label}</span>}
      </div>
    </article>;
  })}</div>;
}

function MaintenanceQueue({ controller, heading, intro, run = controller.current, limit, part, showAlertLink, showRigLink, scheduled, readOnly = false }: {
  controller: MaintenanceController; run?: MaintenanceRun; limit?: number; part?: ComponentId;
  showAlertLink?: boolean; showRigLink?: boolean; readOnly?: boolean; scheduled?: boolean;
  heading: string; intro?: ReactNode;
}) {
  const ranked = run ? rankMaintenance(run).filter(({ event }) =>
    (!part || part === event.part) && (scheduled === undefined || requiresMaintenance(event) !== scheduled)).slice(0, limit) : [];
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [target, setTarget] = useState<string>();
  const first = ranked[0];
  const header = <>
    <div className="sim-head">
      <div className="maintenance-section-title">
        <h2>{heading}</h2>
        {first && <span className="maintenance-section-count">{ranked.length}건</span>}
      </div>
    </div>
    {intro}
  </>;
  if (!run || !first) return <>{header}<p className="sim-muted">{scheduled ? "예정되거나 보류된 점검 없음" : "지금 점검할 대상 없음"}</p></>;
  return <>{header}<div className="v3-queue">{ranked.map(({ event, rank }, index) => {
    const item = component(event.part);
    const snapshot = alertSnapshot(run, event);
    const reference = controller.referenceFor(run, snapshot.source, event.part, snapshot.frame?.models[event.part]?.reference);
    const row = sourceRow(snapshot.source);
    const keyMetrics = componentIndicators[event.part].primary.map(metric => sensorComparison(event.part, metric, row?.features[metric]));
    const outside = keyMetrics.find(metric => metric.outside);
    const verifying = run.verifying === event.id && run.status === "MAINTENANCE_VERIFYING";
    const inspection = run.inspectionReports?.find(item => item.alertId === event.id);
    const failed = run.repairs.filter(repair => repair.alertId === event.id).at(-1);
    const risk = event.level === "risk";
    const waiting = event.waitingParts;
    const waitDays = waiting ? Math.max(0, waiting.arrivalCycle - run.observations.length) : 0;
    const pendingRepair = run.inspectionReports?.find(item => item.alertId === event.id)?.pendingRepair && isPendingRepair(run, event.id);
    const action = pendingRepair ? "정비 대기 · 입고 후 함께 정비" : waiting ? (risk ? "긴급점검 · 부품 대기" : "부품 대기") : risk ? "긴급점검" : event.deferred ? "작업자 점검 보류" : event.scheduled ? scheduledInspectionLabel : "즉시 예방점검";
    const source = event.origin === "model" || (!event.origin && run.modelVersion) ? modelSource(run.modelVersion) : "UCI 실험 상태";
    const held = event.deferred && run.deferrals?.find(entry => entry.alertId === event.id);
    const reason = waiting ? `정기점검에서 ${waiting.partIds.map(id => sparePart(id)?.name ?? id).join(", ")} 재고가 없어 발주했습니다. ${waitDays}일 후 입고되면 정비할 수 있습니다.${risk ? " 입고 전까지 위험 상태로 대기합니다." : ""}`
      : risk ? "위험 상태가 확인되어 긴급점검이 필요합니다."
      : event.deferred ? run.status === "RUNNING" ? "미정비 상태로 가상 운전 중입니다." : `이상 지속 · ${statusLabels[run.status]}`
      : event.scheduled ? "검증된 잔여 수명과 정비 여유가 운전 유지 조건을 충족합니다."
      : event.margin === undefined ? "검증된 잔여 수명 예측값이 없어 조기점검이 필요합니다."
      : event.margin <= 0 ? "다음 정기점검까지 정비 여유가 부족합니다." : "운전 유지 조건을 충족하지 않아 조기점검이 필요합니다.";
    return <article tabIndex={-1} id={event.id} key={event.id} className="maintenance-card" aria-label={item.name}>
      <header className="maintenance-card-head">
        <h3>{item.name}<span className={`ops-status ${event.level}`}>{statusText[event.level]}</span><small>{rank}순위</small></h3>
      </header>
      <div className="maintenance-card-meta"><strong className={event.deferred ? "maintenance-deferred-label" : "maintenance-action-label"} data-level={event.level}>{action}</strong>
        <span>{event.cycle.toLocaleString("ko-KR")} Cycle 발생</span>
        {!limit && <span>다음 정기점검 {inspectionWhen(run)}</span>}</div>
      {!limit && reference && <ModelReference reference={reference} showSource={false} />}
      {held && <p className="sim-muted">보류 시점 {held.before.cycle.toLocaleString("ko-KR")} Cycle · {clock(held.at)}</p>}
      {!limit && !event.scheduled && <div className="maintenance-metrics" aria-label="주요 상태 지표">
        {keyMetrics.map(({ metric, value, stats, change, outside }) => <div key={metric} className="maintenance-metric" data-outside={!!outside}>
          <span>{sensorName(metric)}</span><strong>{formatIndicator(metric, value)}</strong>
          {change !== undefined && <small title={stats ? `정상 평균 ${formatIndicator(metric, stats.mean)}` : undefined}>
            정상 평균 대비 {percent(change)}{outside && " · 참고 범위 밖"}</small>}
        </div>)}
      </div>}
      <div className="maintenance-reason">
        {!limit && <h4>점검 판단 근거</h4>}
        <p>{reason}</p>
        {!limit && !event.scheduled && outside && <p>정상 참고 범위를 벗어난 지표: {sensorName(outside.metric)}</p>}
        {!limit && <p className="ops-panel-footnote">판정 출처 · {source}</p>}
      </div>
      {(showAlertLink || limit) && <Link className="sim-button maintenance-link" to={alertTarget(event.id)}>알림 열기</Link>}
      {!readOnly && !limit && <div className="sim-actions maintenance-actions">
        {showRigLink && <Link className="sim-button maintenance-link" to={alertRigPath(run, event)}>3D 모니터링</Link>}
        {event.scheduled && canDeferMaintenance(run, event) && <button className="sim-button"
          onClick={() => { setTarget(event.id); dialog.current?.showModal(); }}>점검 보류</button>}
        <Link className="sim-button sim-primary maintenance-link" to={`/alerts?inspection=${encodeURIComponent(event.id)}`}
          onClick={() => controller.openInspection(run.id, event.id, rank)}>
          {verifying ? "복구 검증 보기" : failed ? "재점검 실행" : inspection ? "점검 계속하기" : "점검 실행"}
        </Link>
      </div>}
    </article>;
  })}
    <dialog ref={dialog} className="maintenance-defer-dialog" aria-labelledby={titleId}>
      <h3 id={titleId}>점검을 보류하시겠습니까?</h3>
      <p>현재 이상 상태를 해소하지 않고 선택한 배속으로 가상 운전을 계속합니다. 구성품 상태가 악화되면 긴급경보가 발생합니다.</p>
      <p>본 기능은 시뮬레이션 전용이며 실제 설비의 운전 안전성을 보장하지 않습니다.</p>
      <form method="dialog" className="sim-actions">
        <button className="sim-button" value="cancel" autoFocus>취소</button>
        <button className="sim-button sim-primary" value="defer" onClick={() => { if (target) controller.defer(run.id, target); }}>보류 후 가상 운전</button>
      </form>
    </dialog>
  </div></>;
}

function RepairHistory({ run, showRigLink, finishedOnly }: { run?: MaintenanceRun; showRigLink?: boolean; finishedOnly?: boolean }) {
  if (!run) return <p className="sim-muted">기록된 점검이 없습니다.</p>;
  return <><InspectionHistory run={run} finishedOnly={finishedOnly} />{run.repairs.length > 0 && <details className="maintenance-details"><summary>가상 정비 전후 데이터 · {run.repairs.length}건</summary><div className="ops-table-wrap"><table className="ops-table">
    <thead><tr><th>구성품</th><th>Cycle</th><th>정비 전 → 후</th><th>복구 결과</th></tr></thead>
    <tbody>{run.repairs.map((repair, index) => {
      const alert = run.alerts.find(alert => alert.id === repair.alertId);
      if (!alert) return null;
      const part = alert.part;
      const item = component(part);
      const componentIndex = equipment.indexOf(item);
      const metric = componentIndicators[part].primary[0];
      const before = sourceRow(repair.before.source);
      const after = sourceRow(repair.after?.source);
      const oldHi = observationHealth(repair.before.models[part]);
      const newHi = observationHealth(repair.after?.models[part]);
      const oldScore = repair.before.models[part]?.score;
      const newScore = repair.after?.models[part]?.score;
      return <tr key={index}>
        <th scope="row">{item.name}<small>{repair.rank !== undefined && `${repair.rank}순위 · `}수동 가상 정비</small>
          {showRigLink && <small><Link className="text-link" to={alertRigPath(run, alert)}>3D 모니터링</Link></small>}
        </th>
        <td>{alert.cycle} 발생 → {repair.before.cycle} 처리<small>{clock(repair.at)}</small>{alert.episode && <small>{alert.episode}</small>}</td>
        <td>{sensorName(metric)} {formatIndicator(metric, before?.features[metric])} → {formatIndicator(metric, after?.features[metric])}
          <small>원본 {(before?.id ?? -1) + 1} → {after ? after.id + 1 : "—"}</small>
          <small>실험 상태 {before ? statusText[classify(item, before.labels[componentIndex])] : "—"} → {after ? statusText[classify(item, after.labels[componentIndex])] : "—"}</small>
          {(oldHi !== undefined || newHi !== undefined) && <small>모델 HI {oldHi === undefined ? "—" : number(oldHi)} → {newHi === undefined ? "—" : number(newHi)}</small>}
          {(oldScore !== undefined || newScore !== undefined) && <small>이상 점수 {oldScore === undefined ? "—" : number(oldScore)} → {newScore === undefined ? "—" : number(newScore)}</small>}</td>
        <td>{repair.result === "confirmed" ? "정상 복구 완료" : repairText[repair.result]}
          {repair.comparison && <small>{repair.comparison}</small>}{repair.decision && <small>{repair.decision}</small>}{repair.note && <small>{repair.note}</small>}</td>
      </tr>;
    })}</tbody>
  </table></div></details>}</>;
}

function RoutineInspection({ run, retry }: { run?: MaintenanceRun; retry?: () => void }) {
  const inspection = run?.automaticInspection;
  if (!run || !inspection) return null;
  const { before, after, checked, restored } = inspection;
  const previous = sourceRow(before.source);
  const latest = sourceRow(after?.source);
  return <div className="v3-queue-item" role={run.status === "INSPECTION_FAILED" ? "alert" : "status"}>
    <strong>{after ? restored.length ? `정기점검 완료 · ${restored.length}개 자동 복구 · ${checked.length - restored.length}개 정상 유지`
      : "정기점검 완료 · 전체 구성품 정상 · 추가 가상 정비 없음"
      : run.status === "INSPECTION_FAILED" ? "자동 정기점검 · 복구 검증 실패" : "14일 주기 정기점검 도래 · 자동 가상 정비 중"}</strong>
    <p>{inspection.cycle.toLocaleString("ko-KR")} Cycle · {checked.length} / 4개 확인{after && ` · 다음 정기점검 ${inspectionWhen(run)}`}</p>
    {!after && <progress aria-label="자동 정기점검 확인 구성품" max={equipment.length} value={checked.length} />}
    {run.status === "INSPECTION_FAILED" && <><p>{run.issue}</p>{retry && <button className="sim-button" onClick={retry}>자동 복구 다시 검증</button>}</>}
    <details className="maintenance-details"><summary>정기점검 전후 데이터</summary><div className="ops-table-wrap"><table className="ops-table">
      <thead><tr><th>구성품</th><th>실험 상태</th><th>대표 센서 · 원본 Cycle</th><th>점검 결과</th></tr></thead>
      <tbody>{equipment.map((item, index) => {
        const metric = componentIndicators[item.id].primary[0];
        const rank = inspection.ranks.find(entry => entry.part === item.id);
        return <tr key={item.id}><th>{item.name}{rank && <small>{rank.rank}순위</small>}</th>
          <td>{previous && statusText[classify(item, previous.labels[index])]} → {latest ? statusText[classify(item, latest.labels[index])] : "검증 대기"}</td>
          <td>{metric} {formatIndicator(metric, previous?.features[metric])} → {latest ? formatIndicator(metric, latest.features[metric]) : "—"}
            <small>{before.source + 1} → {after ? after.source + 1 : "—"}</small></td>
          <td>{after ? restored.includes(item.id) ? "자동 정상 복구" : "정상 유지" : "최종 복구 미확정"}</td></tr>;
      })}</tbody>
    </table></div></details>
  </div>;
}

export function MaintenanceAlerts({ controller }: { controller: MaintenanceController }) {
  const { current } = controller;
  const active = activeMaintenanceAlerts(current);
  const firstTask = useRef<HTMLElement>(null);
  const { hash } = useLocation();
  const [params] = useSearchParams();
  const reportRunId = params.get("run");
  const reportRun = !reportRunId || current?.id === reportRunId ? current :
    controller.records.find(run => run.id === reportRunId) ??
    (controller.remote.detail?.id === reportRunId ? controller.remote.detail : undefined);
  const report = reportRun?.inspectionReports?.find(item => item.id === params.get("inspection"));
  const reportAlert = reportRun?.alerts.find(item => item.id === report?.alertId);
  const latest = current?.events.filter(event => event.kind === "pause").at(-1);
  const required = active.filter(requiresMaintenance);
  const worked = latest && current?.alerts.filter(alert => !alert.scheduled && alert.resolvedAt !== undefined && alert.resolvedAt >= latest.at && alert.cycle <= latest.cycle).length || 0;
  useEffect(() => {
    const target = hash && document.getElementById(hash.slice(1));
    if (target) target.focus();
    else firstTask.current?.focus();
  }, [hash, current?.id]);
  // 알림 센터는 지금 처리할 일만 보인다(사용자 요청): 항목이 없는 구역은 통째로 숨긴다.
  // 즉시점검 구역은 정기점검 진행·실패, 복구 검증, 운전 오류처럼 진행 중인 일이 있으면 목록이 비어도 남긴다.
  const queued = current ? rankMaintenance(current) : [];
  const routineActive = Boolean(current?.automaticInspection && !current.automaticInspection.after);
  const hasDone = Boolean(current?.alerts.some(alert => alert.resolvedAt !== undefined));
  const showImmediate = queued.some(({ event }) => requiresMaintenance(event)) || routineActive ||
    Boolean(current?.issue) || current?.status === "MAINTENANCE_VERIFYING";
  const showScheduled = queued.some(({ event }) => !requiresMaintenance(event));
  if (reportRun && report && reportAlert) return <MaintenanceReport key={report.id}
    run={reportRun} alert={reportAlert} report={report} controller={controller}
    historical={reportRun.id !== current?.id} />;
  return <div className="page-content alerts-page sim-console">
    {showImmediate && <section className="panel sim-panel" ref={firstTask} tabIndex={-1}>
      <MaintenanceQueue controller={controller} heading="즉시점검" scheduled={false} showRigLink
        intro={<>
          {current && <PartsWaitStatus run={current} />}
          {current && <BatchRepairBar run={current} controller={controller} />}
          {current?.issue && <p className="sim-cycle-error" role="alert">{current.issue}</p>}
          {current?.status === "MAINTENANCE_VERIFYING" && <p role="status">가상 복구 검증 중</p>}
        </>} />
      {latest && (current?.status === "MAINTENANCE_REQUIRED" || current?.status === "MAINTENANCE_VERIFYING") && required.length > 0 &&
        <div className="maintenance-progress"><span>예방점검 {worked} / {worked + required.length} 완료</span>
          <progress aria-label="예방점검 진행률" max={worked + required.length} value={worked} /></div>}
      {!current?.automaticInspection?.after && <RoutineInspection run={current} retry={current ? () => controller.retryInspection(current.id) : undefined} />}
    </section>}
    {showScheduled && <section className="panel sim-panel">
      <MaintenanceQueue controller={controller} heading="예정 점검 및 보류" scheduled showRigLink />
    </section>}
    {!showImmediate && !showScheduled && <p className="sim-muted alerts-empty">
      지금 처리할 점검이 없습니다.</p>}
    {hasDone && current && <section className="panel sim-panel" aria-label="점검 완료 목록" id="done-alerts" tabIndex={-1}>
      <div className="sim-head"><div className="maintenance-section-title"><h2>점검 완료 목록</h2>
        <span className="maintenance-section-count">{current.alerts.filter(alert => alert.resolvedAt !== undefined).length}건</span></div></div>
      <CompletedAlerts run={current} />
    </section>}
  </div>;
}

// D10: parts waits from regular inspections. Compare a prestocked run (stock-1) with one starting from zero stock.
const stockScenarioText = (run: MaintenanceRun) => run.inspectionStockScenario === "stock-empty" ? "초기 재고 0" : "사전 확보 1세트";

function PartsWaitLine({ run }: { run: MaintenanceRun }) {
  const summary = partsWaitSummary(run);
  return <p>예비품 {stockScenarioText(run)} · 부품 대기 {summary.count}건 · 누적 {summary.days}일 · 대기 중 위험 {summary.risk}건 ({summary.riskDays}일)</p>;
}

// Shown while the run is going: which stock condition this run has and what is waiting for parts now.
function PartsWaitStatus({ run }: { run: MaintenanceRun }) {
  const now = partsWaitingNow(run);
  const summary = partsWaitSummary(run);
  return <p className="sim-muted">예비품 {stockScenarioText(run)} · 부품 대기 중 {now.length ? `${now.length}건 (${now.map(item =>
    `${component(item.part).name} ${item.daysLeft}일 후 입고`).join(", ")})` : "없음"} · 누적 대기 {summary.count}건 {summary.days}일</p>;
}

function DeferralReport({ run }: { run: MaintenanceRun }) {
  const entries = run.deferrals ?? [];
  const unrepaired = entries.filter(entry => !entry.recovery);
  return <section className="maintenance-detail-body">
    <h3>점검 보류 결과</h3>
    <p>전체 {entries.length}건 · 위험 진입 {entries.filter(entry => entry.riskAt).length}건 · 수동 복구 {entries.filter(entry => entry.recovery?.kind === "manual").length}건 · 자동 정기점검 복구 {entries.filter(entry => entry.recovery?.kind === "automatic").length}건</p>
    {unrepaired.length > 0 && <p>종료 시 미정비 또는 복구 미확인 · {unrepaired.map(entry => component(entry.part).name).join(", ")}</p>}
    {entries.map(entry => {
      const before = sourceRow(entry.before.source);
      const comparison = entry.recovery?.frame ?? currentObservation(run);
      const after = sourceRow(comparison?.source);
      return <details key={entry.alertId} className="maintenance-details">
        <summary>{component(entry.part).name} · {entry.before.cycle.toLocaleString("ko-KR")} Cycle 보류</summary>
        <p>{entry.detectedCycle} Cycle 이상 감지 · {clock(entry.at)} 보류 · 이후 주의 관측 {entry.cautionCycles} Cycle</p>
        {entry.decision && <p>{entry.decision}</p>}
        {entry.riskAt && <p>위험 진입 {entry.riskAt.cycle} Cycle</p>}
        {entry.recovery && <p>{entry.recovery.kind === "automatic" ? "자동 정기점검" : "수동 정비"} 후 복구 확인 · {entry.recovery.frame.cycle} Cycle · {clock(entry.recovery.at)}</p>}
        {entry.repairedAt !== undefined && !entry.recovery && <p>가상 정비 후 복구 미확인 · {clock(entry.repairedAt)}</p>}
        <p>보류 당시 원본 {entry.before.source + 1} → {entry.recovery ? "복구 후" : "종료 시"} 원본 {after ? after.id + 1 : "—"}</p>
        <ul>{componentIndicators[entry.part].primary.map(metric => <li key={metric}>{sensorName(metric)} · {formatIndicator(metric, before?.features[metric])} → {formatIndicator(metric, after?.features[metric])}</li>)}</ul>
      </details>;
    })}
  </section>;
}

export function MaintenanceTrend({ run, part, referenceFor }: {
  run: MaintenanceRun; part: ComponentId; referenceFor: MaintenanceController["referenceFor"];
}) {
  const [view, setView] = useState<"primary" | "related" | "health" | "score" | "compare">("primary");
  const [selection, setSelection] = useState<Indicator>();
  const ranges = [[7, 1, "최근 7일"], [14, 1, "최근 14일"], [30, 1, "최근 30일"],
    [run.timing?.totalCycles ?? maintenanceConfig.cycles, 1, "전체 구간"]] as const;
  const [range, setRange] = useState(1);
  const [history, setHistory] = useState<{ cycle: number; end: number }>();
  const detailCycle = history?.cycle;
  const [span, bucket] = ranges[range];
  const end = history?.end ?? run.observations.length;
  const start = Math.max(1, end - span + 1);
  const live = currentObservation(run);
  const hasModel = run.modelVersion !== undefined && !isExperimentalLabelFeed(run.modelVersion);
  const hasScore = hasModel && run.observations.some(frame => frame.models[part]?.score !== undefined);
  type Frame = MaintenanceRun["observations"][number];
  const healthFor = (frame: Frame | undefined, component: ComponentId) => frame
    ? referenceFor(run, frame.source, component, frame.models[component]?.reference)?.health ?? observationHealth(frame.models[component])
    : undefined;
  const hasHealth = run.observations.some(frame => healthFor(frame, part) !== undefined);
  const hasComparison = equipment.filter(item =>
    run.observations.some(frame => healthFor(frame, item.id) !== undefined)).length > 1;
  const tabs = [["primary", "주요 센서", true], ["related", "연관 센서", true], ["health", "건강 지수", hasHealth],
    ["score", "이상 점수", hasScore], ["compare", "구성품별 건강지수", hasComparison]] as const;
  const tab = tabs.some(([key, , available]) => key === view && available) ? view : "primary";
  const options: readonly Indicator[] = componentIndicators[part][tab === "related" ? "related" : "primary"];
  const metric = selection && options.includes(selection) ? selection : options[0];
  const sensor = tab === "primary" || tab === "related";
  const sourceDetail = detailCycle === undefined ? live : run.observations[detailCycle - 1];
  const markers = run.events.filter(event => event.cycle >= start && event.cycle <= end && event.kind !== "retry" && (!event.part || event.part === part));
  const eventCycles = new Set(markers.map(event => event.cycle));
  const valueAt = (frame: Frame) => sensor ? sourceRow(frame.source)?.features[metric]
    : tab === "health" ? healthFor(frame, part) : frame.models[part]?.score;
  const selectors = tab === "compare" ? equipment.map(item => (frame: Frame) => healthFor(frame, item.id)) : [valueAt];
  const frames: Frame[] = [];
  for (let offset = start - 1; offset < end; offset += bucket) {
    const block = run.observations.slice(offset, offset + bucket);
    const kept = new Set([block[0], block.at(-1)!]);
    for (const value of selectors) {
      let low = Infinity, high = -Infinity;
      let minimum: Frame | undefined, maximum: Frame | undefined;
      for (const frame of block) {
        const point = value(frame);
        if (point === undefined) continue;
        if (point < low) { low = point; minimum = frame; }
        if (point > high) { high = point; maximum = frame; }
      }
      if (minimum) kept.add(minimum);
      if (maximum) kept.add(maximum);
    }
    frames.push(...block.filter(frame => kept.has(frame) || eventCycles.has(frame.cycle)));
  }
  const series = tab === "compare" ? equipment.map((item, i) => ({
    name: item.name, color: ["#117153", "#245b92", "#9d5512", "#774e99"][i],
    values: frames.map(frame => healthFor(frame, item.id)),
  })) : [{ name: sensor ? metric : tab === "health" ? "모델 건강 지수" : "모델 이상 점수", color: "var(--blue-text)",
    values: frames.map(valueAt) }];
  const threshold = tab === "score" ? frames.map(frame => frame.models[part]?.threshold) : [];
  const baseline = sensor ? partSensorBaselines[part][metric] : undefined;
  const repaired = tab === "compare" ? [] : run.repairs.filter(repair =>
    repair.before.cycle >= start && repair.before.cycle <= end &&
    run.alerts.some(alert => alert.id === repair.alertId && alert.part === part) && repair.after)
    .map(repair => ({ cycle: repair.before.cycle, result: repair.result,
      value: sensor ? sourceRow(repair.after?.source)?.features[metric] : tab === "health" ? healthFor(repair.after, part) : repair.after?.models[part]?.score }));
  const auto = run.automaticInspection?.after;
  if (auto && auto.cycle >= start && auto.cycle <= end && tab !== "compare")
    repaired.push({ cycle: auto.cycle, result: "confirmed", value: valueAt(auto) });
  const raw = [...series.flatMap(item => item.values), ...threshold, ...repaired.map(item => item.value)]
    .filter((value): value is number => Number.isFinite(value));
  if (baseline) raw.push(baseline.min, baseline.max);
  const low = raw.length ? Math.min(...raw) : 0;
  const high = raw.length ? Math.max(...raw) : 1;
  const count = frames.length;
  const plotEnd = range === ranges.length - 1 ? span : end;
  const x = (cycle: number) => 42 + (cycle - start) * 525 / Math.max(1, plotEnd - start);
  const y = (v: number) => low === high ? 78 : 141 - (v - low) * 120 / (high - low);
  const path = (values: (number | undefined)[]) => linePath(values.map(value => value ?? NaN), i => x(frames[i].cycle), y);
  const observedValue = sourceDetail && valueAt(sourceDetail);
  const currentValue = live && valueAt(live);
  const minutesPerCycle = run.timing?.minutesPerCycle ?? maintenanceConfig.minutesPerCycle;
  return <section id="maintenance-sensor-trend" tabIndex={-1} className="panel sim-panel">
    <div className="sim-head"><div><h2>센서 추이와 정비 전후</h2><p>{component(part).name} · 관측 Cycle만 표시</p></div></div>
    <div className="sim-actions">{tabs.filter(([, , available]) => available)
      .map(([key, label]) => <button className="sim-button" key={key} aria-pressed={tab === key} onClick={() => setView(key)}>{label}</button>)}</div>
    <div className="simulation-trend-filters">
      {sensor && <label className="analysis-select">센서 지표 <select value={metric} onChange={event => setSelection(event.target.value as Indicator)}>
        {options.map(key => <option key={key} value={key}>{key} · {indicators[key].name}</option>)}</select></label>}
      <label className="analysis-select">조회 기간 <select value={range} onChange={event => {
        setRange(Number(event.target.value));
        setHistory(undefined);
      }}>
        {ranges.map((item, i) => <option key={item[2]} value={i}>{item[2]}</option>)}
      </select></label>
    </div>
    {sensor && live && <div className="sim-actions maintenance-trend-current">
      <strong>현재 Cycle {live.cycle} · {formatIndicator(metric, currentValue)}</strong>
      {detailCycle !== undefined && sourceDetail && <span>이력 Cycle {sourceDetail.cycle} · 원본 {sourceDetail.source + 1} · {formatIndicator(metric, observedValue)}</span>}
    </div>}
    {tab === "health" && sourceDetail && observedValue !== undefined && <p className="maintenance-trend-current">
      <strong>Cycle {sourceDetail.cycle} · 건강지수 {observedValue.toFixed(2)} / 1.00</strong>
      {!run.referenceVersion && referenceFor(run, sourceDetail.source, part) && " · 원본 센서값으로 사후 산출"}
    </p>}
    {count > 0 && <svg className="replay-trend" viewBox="0 0 610 170" role="img" aria-label="센서와 모델 추이, 운전 및 정비 이벤트">
      {baseline && <rect x="42" y={y(baseline.max)} width="525" height={y(baseline.min) - y(baseline.max)} fill="var(--green-soft)" />}
      <path d="M42 19V142H567" fill="none" stroke="var(--line)" />
      {series.map(item => <path key={item.name} d={path(item.values)} fill="none" stroke={item.color} strokeWidth="2" />)}
      {baseline && <line x1="42" x2="567" y1={y(baseline.mean)} y2={y(baseline.mean)} stroke="var(--green)" strokeDasharray="5 3" />}
      {sensor && count === 1 && observedValue !== undefined && <circle cx={x(end)} cy={y(observedValue)} r="3" fill="var(--blue-text)" />}
      <path d={path(threshold)} fill="none" stroke="var(--red)" strokeDasharray="5 3" />
      {markers.map((event, i) => <line key={i} x1={x(event.cycle)} x2={x(event.cycle)} y1={20 + i % 4 * 6} y2="142"
        stroke={event.kind === "recovery" || event.kind === "resume" ? "var(--green)" : event.kind === "risk" ? "var(--red)" : event.kind === "deferred" ? "var(--blue-text)" : "var(--muted)"}
        strokeDasharray="3 3"><title>{event.cycle} Cycle · {event.message}</title></line>)}
      {repaired.map((repair, i) => repair.value === undefined ? null :
        <circle key={i} cx={x(repair.cycle)} cy={y(repair.value)} r="4"
          fill={repair.result === "confirmed" ? "var(--green)" : "var(--amber)"}><title>{repairText[repair.result]}</title></circle>)}
      {sourceDetail && <line x1={x(sourceDetail.cycle)} x2={x(sourceDetail.cycle)} y1="19" y2="142"
        stroke="var(--blue-text)" strokeDasharray="4 3" />}
      <text x="4" y="22">{number(high)}</text><text x="4" y="142">{number(low)}</text>
      <text x="42" y="160">{start}</text><text x="567" y="160" textAnchor="end">{plotEnd} Cycle</text>
    </svg>}
    {end > 0 && <div className="component-trend-seek">
      <label htmlFor="maintenance-history-cycle">과거 Cycle 조회</label>
      <input id="maintenance-history-cycle" type="range" min={start} max={end} value={sourceDetail?.cycle ?? end}
        aria-valuetext={`Cycle ${sourceDetail?.cycle ?? end}`}
        onChange={event => setHistory({ cycle: Number(event.target.value), end })} />
      {detailCycle !== undefined && <button className="sim-button" onClick={() => setHistory(undefined)}>현재 위치</button>}
      {sourceDetail && <small>{duration(sourceDetail.cycle * minutesPerCycle)} 경과</small>}
    </div>}
    {!raw.length && <p className="sim-muted">이 지표의 관측값이 없습니다.</p>}
    <p className="sim-muted">{series.map(item => item.name).join(" · ")}{sensor && " · 녹색 띠는 안정 정상 표본 범위 · 점선은 정상 평균"}</p>
    {(run.repairs.length > 0 || run.automaticInspection?.after) && <details className="sim-rules">
      <summary>정비 전후 비교</summary>
      <RepairHistory run={run} />
      {run.automaticInspection?.after && <RoutineInspection run={run} />}
    </details>}
  </section>;
}

export function MaintenanceTimeline({ run }: { run?: MaintenanceRun }) {
  const events = run?.events ?? [];
  const timeline = events.filter(event => event.kind !== "inspection" || !events.some(result =>
    (result.kind === "recovery" || result.kind === "retry") && result.cycle === event.cycle &&
    result.part === event.part && result.at === event.at));
  return <details key={run?.id} className="panel sim-panel sim-events">
    <summary>운전 및 정비 타임라인</summary>
    {timeline.length ? <ol>{timeline.map((event, i) =>
      <li key={i}><span>{event.cycle} Cycle</span><span>{clock(event.at)}</span><strong>{event.message}</strong></li>)}
    </ol> : <p className="sim-muted">기록된 운전 이벤트가 없습니다.</p>}
  </details>;
}

export function MaintenanceRecordPicker({ controller }: { controller: MaintenanceController }) {
  const { current, records, selected, remote } = controller;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  const [deleteFailed, setDeleteFailed] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const localIds = new Set(records.map(record => record.id));
  const options = [
    ...remote.summaries.filter(record => !localIds.has(record.id)).map(record => ({
      id: record.id, startedAt: record.startedAt, label: "서버 기록",
      status: Object.hasOwn(statusLabels, record.status) ? statusLabels[record.status as RunStatus] : record.status,
    })),
    ...records.map(record => ({
      id: record.id, startedAt: record.startedAt,
      label: `${record.observations.length.toLocaleString("ko-KR")} Cycle`, status: statusLabels[record.status],
    })),
  ].filter(record => record.id !== current?.id).sort((a, b) => b.startedAt - a.startedAt);
  const pendingRecord = options.find(record => record.id === pending);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) {
        setOpen(false);
        setPending(undefined);
      }
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  useEffect(() => {
    if (pending) cancel.current?.focus();
  }, [pending]);

  function close() {
    setOpen(false);
    setPending(undefined);
    trigger.current?.focus();
  }

  function choose(id: string) {
    controller.select(id);
    close();
  }

  async function deleteRecord(id: string) {
    setDeleteFailed(false);
    if (await controller.removeRecord(id)) {
      setPending(undefined);
      if (container.current?.contains(document.activeElement)) trigger.current?.focus();
    } else setDeleteFailed(true);
  }

  return <div className="execution-history" ref={container} onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    }
  }}>
    <button type="button" ref={trigger} className="icon-button execution-history-picker"
      data-selected={Boolean(selected)} aria-label="운전 기록" title="운전 기록" aria-expanded={open}
      aria-controls={open ? panelId : undefined} onClick={() => {
        if (open) close();
        else setOpen(true);
      }}>
      <Icon name="clock" size={20} />
    </button>
    {open && <section id={panelId} className="execution-history-panel" aria-label="운전 기록">
      <header><strong>운전 기록</strong><span>{options.length}건</span></header>
      <button type="button" className="execution-history-current" aria-current={!selected ? "true" : undefined}
        onClick={() => choose("")}>
        <Icon name="clock" size={16} />
        <strong>현재 운전</strong>
        {current && <span>{current.observations.length.toLocaleString("ko-KR")} Cycle</span>}
      </button>
      {options.length ? <ul className="execution-history-list">
        {options.map(record => <li key={record.id} data-selected={record.id === selected}>
          <button type="button" className="execution-history-record" aria-current={record.id === selected ? "true" : undefined}
            onClick={() => choose(record.id)}>
            <time dateTime={new Date(record.startedAt).toISOString()}>{clock(record.startedAt)}</time>
            <span>{record.label} · {record.status}</span>
          </button>
          <button type="button" className="icon-button execution-history-delete" title="기록 삭제"
            aria-label={`${clock(record.startedAt)} 운전 기록 삭제`} disabled={remote.removing}
            onClick={() => { setPending(record.id); setDeleteFailed(false); }}>
            <Icon name="trash" size={17} />
          </button>
        </li>)}
      </ul> : <p className="execution-history-empty">저장된 운전 기록이 없습니다.</p>}
      {pendingRecord && <div className="execution-history-confirm">
        <strong>이 운전 기록을 삭제할까요?</strong>
        <span>{clock(pendingRecord.startedAt)}</span>
        <div className="execution-history-confirm-actions">
          <button type="button" ref={cancel} disabled={remote.removing}
            onClick={() => { setPending(undefined); trigger.current?.focus(); }}>취소</button>
          <button type="button" disabled={remote.removing} onClick={() => void deleteRecord(pendingRecord.id)}>
            {remote.removing ? "삭제 중…" : "삭제"}
          </button>
        </div>
      </div>}
      {deleteFailed && <p className="execution-history-error" role="alert">기록을 삭제하지 못했습니다. 다시 시도해 주세요.</p>}
    </section>}
  </div>;
}

export function MaintenancePlayback({ controller, run, readOnly = false, onResumeRecord }: {
  controller: MaintenanceController; run?: MaintenanceRun; readOnly?: boolean; onResumeRecord?: () => void;
}) {
  const cycleHelpId = useId();
  const { current } = controller;
  const cycle = run?.observations.length ?? 0;
  const totalCycles = run?.timing?.totalCycles ?? maintenanceConfig.cycles;
  const canOperate = current && current.status !== "COMPLETED" && current.status !== "STOPPED";
  const routine = run?.automaticInspection;
  const routineFailed = run?.status === "INSPECTION_FAILED";
  const routineStatus = routine?.after ? "정기점검 완료" : routineFailed ? "정기점검 실패" : "정기점검 중";
  const speeds = maintenanceConfig.speeds;
  const speedIndex = speeds.findIndex(speed => speed.rate === controller.rate);
  const currentSpeed = speeds[speedIndex];
  const nextSpeed = speeds[(speedIndex + 1) % speeds.length];
  const routineInProgress = current?.status === "AUTO_INSPECTING" || current?.status === "INSPECTION_FAILED";
  const showPlayback = routineInProgress || current?.status === "RUNNING" || current?.status === "PAUSED" ||
    (current?.status === "MAINTENANCE_REQUIRED" && !current.issue);
  const batchLocked = Boolean(current?.batchRepair && current.batchRepair.stoppedAt === undefined);
  const pausePlayback = current?.status === "RUNNING" || (routineInProgress && !current?.manualPause);
  const playbackLabel = routineInProgress
    ? pausePlayback ? "정기점검 후 일시정지" : "정기점검 후 자동 재개"
    : pausePlayback ? "일시정지" : "재개";
  return <>
    <div className="sim-status">
      <div className="sim-status-progress">
        <div className="sim-hover-help" tabIndex={0} aria-describedby={cycleHelpId}>
          <strong>{cycle} / {totalCycles} Cycle</strong>
          <span id={cycleHelpId} className="sim-help-popover" role="tooltip">
            정비 전후는 UCI 안정 실험 조건을 재구성한 가상 운전입니다. 원본 Cycle은 60초 측정 구간이며, 가상 운전에서는
            하루 1회 측정한 대표 Cycle로 보아 1 Cycle = 1일입니다 (결정 D13).
          </span>
        </div>
        <progress aria-label={`운전 진행률 · ${run?.status === "PAUSED" && run.riskPaused
          ? "위험 경보 · 시뮬레이터 자동 일시정지" : statusLabels[run?.status ?? "IDLE"]}`}
          max={totalCycles} value={cycle} />
        <div className="sim-routine-status" data-state={routine?.after ? "done" : routineFailed ? "failed" : undefined}>
          <span role="status">{routine && `${routine.cycle} Cycle · ${routineStatus}`}</span>
          {routineFailed && !readOnly && current && <button type="button" className="sim-button"
            onClick={() => controller.retryInspection(current.id)}>재시도</button>}
        </div>
      </div>
      {run?.status === "PAUSED" && run.riskPaused && <small>재생만 일시정지했습니다. 설비 정지 시간에는 포함하지 않습니다.</small>}
      {run?.status === "MAINTENANCE_REQUIRED" && <strong>필수 예방점검 대기</strong>}
    </div>
    <div className="sim-actions v3-controls">
      {!readOnly && !current && <button type="button" className="sim-button sim-primary sim-transport-button"
        aria-label="운전 시작" title="운전 시작" disabled={controller.loading} onClick={controller.start}>
        <Icon name="play" size={18} />
      </button>}
      {readOnly ? <button type="button" className="sim-button sim-primary sim-transport-button"
        aria-label="선택한 운전 기록 이어서 실행"
        title={onResumeRecord ? "선택한 운전 기록 이어서 실행" : "이어서 실행할 수 없는 기록"}
        disabled={!onResumeRecord || controller.remote.removing} onClick={onResumeRecord}>
        <Icon name="play" size={18} />
      </button> : showPlayback && <button type="button" className="sim-button sim-primary sim-transport-button"
        aria-label={playbackLabel} title={playbackLabel} disabled={(!pausePlayback && controller.modelUnavailable) || batchLocked}
        onClick={() => controller.pause(pausePlayback)}>
        <Icon name={pausePlayback ? "pause" : "play"} size={18} />
      </button>}
      <button type="button" className="sim-button sim-transport-button" aria-label="현재 운전을 0 Cycle로 되돌리기" title="현재 운전을 0 Cycle로 되돌리기"
        disabled={readOnly ? !run || run.policyVersion !== maintenanceConfig.policyVersion : !current}
        onClick={() => {
          if (!readOnly) { controller.reset(); return; }
          if (run && window.confirm("이 기록을 0 Cycle로 되돌려 다시 실행할까요? 기존 진행 내용은 지워집니다.")) controller.restartRecord(run);
        }}>
        <Icon name="restart" size={16} />
      </button>
      <button type="button" className="sim-button sim-transport-button" aria-label="운전을 종료하고 실행 기록 저장" title="운전을 종료하고 실행 기록 저장"
        disabled={readOnly || !current} onClick={controller.stop}>
        <Icon name="save" size={16} />
      </button>
      <button type="button" className="sim-button sim-transport-button sim-discard-button" aria-label="기록을 저장하지 않고 운전 삭제" title="기록을 저장하지 않고 운전 삭제"
        disabled={readOnly || !current} onClick={() => {
          if (window.confirm("현재 운전을 저장하지 않고 삭제할까요? 삭제한 운전은 되돌릴 수 없습니다.")) controller.discard();
        }}>
        <Icon name="trash" size={16} />
      </button>
      <button type="button" className="sim-button sim-speed-button"
        aria-label={`재생 배속 ${currentSpeed.label}, ${nextSpeed.label}로 변경`}
        title={`재생 배속 ${currentSpeed.label} · 클릭하면 ${nextSpeed.label}`}
        onClick={() => controller.setRate(nextSpeed.rate)}>{currentSpeed.label}</button>
      {!readOnly && canOperate && !routineInProgress && current.status !== "RUNNING" && current.status !== "PAUSED" && <label>
        <input type="checkbox" checked={current.manualPause} onChange={event => controller.pause(event.target.checked)} /> 점검 후 수동 일시정지 유지
      </label>}
    </div>
    {(controller.startError || run?.issue || (!readOnly && (controller.feedError || (controller.modelUnavailable && !controller.loading)))) && <p role="status" className="sim-cycle-error">
      {controller.startError ?? run?.issue ?? (controller.modelUnavailable ? "저장된 실행과 일치하는 판정 데이터 버전을 불러와야 재개할 수 있습니다." : "판정 데이터 파일을 불러오지 못했습니다.")}</p>}
    {!readOnly && controller.loading && <p role="status">판정 데이터 불러오는 중</p>}
    {!readOnly && controller.feedError && <button className="sim-button" onClick={controller.retry}>판정 데이터 다시 불러오기</button>}
  </>;
}

export function MaintenanceRunResult({ run, actions }: { run: MaintenanceRun; actions?: ReactNode }) {
  const cycle = run.observations.length;
  return <details className="panel sim-panel">
    <summary>실행 재현 정보와 경보 이력</summary>
    <p>Seed {run.seed} · 데이터 {run.datasetVersion} · 지원 원본 조합 {Object.keys(stableConditionCounts).length}개</p>
    <p>운전 {duration(operatingMinutes(cycle))} · 순수 재생 {number(run.pureMs / 1000)}초 · 점검 대기 {number(run.waitingMs / 1000)}초</p>
    <p>열화 {run.episodes.filter(event => (event.observation ?? event.caution) <= cycle).length}건 · 경보 {run.alerts.length}건 · 승격 {run.alerts.filter(event => event.escalatedAt !== undefined).length}건</p>
    <p>정기점검 시작 {run.events.filter(event => event.kind === "regular").length}회 · 자동 점검 완료 {run.automaticInspection?.after ? 4 : 0}개 · 자동 처리 {number((run.automaticInspection?.processingMs ?? 0) / 1000)}초 · 복구 {run.repairs.filter(repair => repair.result === "confirmed").length}건</p>
    <PartsWaitLine run={run} />
    <p>정기점검 연계 {run.events.filter(event => event.kind === "scheduled").length}건 · 즉시 예방점검 {run.alerts.filter(event => event.level === "caution" && event.scheduled === false && event.origin !== "regular").length}건</p>
    <p>다음 정기점검 · {inspectionWhen(run)} · 모델 {run.modelVersion ?? "미연동"} · 정책 {run.policyVersion ?? "이전 버전"}</p>
    {run.modelVersion && <p>실험상 주의에 도달했으나 해당 열화의 모델 경보 기록이 없는 구성품 · {
      run.episodes.filter(episode => episode.caution <= cycle && !run.alerts.some(alert => alert.episode === episode.id &&
        alert.origin === "model") && run.observations.some(frame => frame.cycle >= episode.caution &&
          sourceRow(frame.source)?.labels[equipment.indexOf(component(episode.part))] !== component(episode.part).baseline))
        .map(episode => component(episode.part).name).join(", ") || "없음"
    }</p>}
    <RoutineInspection run={run} />
    <DeferralReport run={run} />
    {run.operatorNotes?.length ? <section><h3>정비원 메모</h3><ul>
      {run.operatorNotes.map(note => <li key={JSON.stringify([note.alertId, note.at, note.result])}>{clock(note.at)} · {note.result}</li>)}
    </ul></section> : null}
    <button className="sim-button" onClick={() => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(run)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${run.id}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }}>원본 추출 순서 및 운전·정비 기록 다운로드</button>
    <ul>{run.alerts.map(event => <li key={event.id}>{component(event.part).name} · {event.cycle} Cycle ·
      {event.cycle < maintenanceConfig.inspectionInterval ? "첫 정기점검 전" : event.cycle === maintenanceConfig.inspectionInterval ? "첫 정기점검 당일" : "첫 정기점검 후"} ·
      {statusText[event.level]} · {event.resolvedAt !== undefined ? "복구 확인" : event.deferred ? "종료 시 미정비 · 작업자 보류" : event.scheduled
        ? `정기점검 예정 · ${inspectionWhen(run)}` : "미완료 필수 작업"}</li>)}</ul>
    {actions}
  </details>;
}
