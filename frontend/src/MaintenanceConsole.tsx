import { isExperimentalLabelFeed, modelSource } from "./model-feed-service";
import { useEffect, useId, useRef, useState } from "react";
import { alertRigPath, alertSnapshot } from "./alert-rig-path";
import { ModelEvidenceCharts, ModelReference } from "./ModelReference";
import { PfEvidence } from "./PfEvidence";
import { observationHealth } from "./simulation-model-feed";
import { Link, useLocation, useSearchParams } from "react-router";
import { InspectionHistory, MaintenanceReport } from "./MaintenanceReport";
import { inspectionStatus } from "./inspection-report";
import { classify, equipment, sampleSeries, sourceUrl, statusText } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { componentIndicators, formatIndicator, indicators, linePath } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { cycleIntervalMs, maintenanceConfig, partSensorBaselines, operatingMinutes, sourceRow, stableConditionCounts } from "./maintenance-dataset";
import { activeMaintenanceAlerts, canDeferMaintenance, currentObservation, maintenanceStatus, partsWaitSummary, partsWaitingNow, rankMaintenance, requiresMaintenance, scheduledInspectionLabel } from "./maintenance-simulation";
import { sparePart } from "./spare-parts";
import type { MaintenanceRun, RunStatus } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";
import { rigId } from "./uci-mapping";

const statusLabels: Record<RunStatus, string> = {
  IDLE: "운전 대기", RUNNING: "운전 중", PAUSED: "수동 일시정지",
  MAINTENANCE_REQUIRED: "운전 일시정지 · 예방점검 대기", MAINTENANCE_VERIFYING: "운전 일시정지 · 복구 검증",
  AUTO_INSPECTING: "자동 정기점검 중", INSPECTION_FAILED: "오류 · 추가 확인 필요",
  COMPLETED: "운전 완료", STOPPED: "사용자 종료",
};
const levels: Severity[] = ["normal", "observe", "caution", "risk"];
const repairText = { confirmed: "가상 정상 복구", abnormal: "추가 점검 필요", unverified: "복구 검증 보류", unavailable: "일치 표본 부족" };
const clock = (at: number) => new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
const number = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 3 });
const component = (id: ComponentId) => equipment.find(item => item.id === id)!;
const duration = (minutes: number) => minutes % 1440 === 0 ? `${minutes / 1440}일`
  : `${Math.floor(minutes / 1440)}일 ${Math.floor(minutes % 1440 / 60)}시간 ${Math.floor(minutes % 60)}분`;
const days = (minutes: number) => `${number(minutes / 1440)}일`;

const sensorName = (metric: Indicator) => ({
  CE_mean: "평균 냉각 효율", CP_mean: "평균 냉각 능력", TS1_mean: "평균 온도 1", TS2_mean: "평균 온도 2",
} as Partial<Record<Indicator, string>>)[metric] ?? indicators[metric].name;
const percent = (value: number | undefined) => value === undefined ? "—" : `${value > 0 ? "+" : ""}${number(value)}%`;
const alertTarget = (id: string) => `/alerts#${id}`;

function sensorComparison(part: ComponentId, metric: Indicator, value: number | undefined) {
  const stats = partSensorBaselines[part][metric];
  const delta = stats && value !== undefined && Number.isFinite(value) ? value - stats.mean : undefined;
  return { metric, value, stats, delta,
    change: stats && delta !== undefined && Math.abs(stats.mean) > 1e-9 ? 100 * delta / stats.mean : undefined,
    z: stats && delta !== undefined && stats.count >= 2 && stats.std > 1e-9 ? delta / stats.std : undefined,
    outside: stats && value !== undefined && Number.isFinite(value) && (value < stats.min || value > stats.max) };
}

export function MaintenanceQueue({ controller, run = controller.current, limit, part, showAlertLink, showRigLink, scheduled, readOnly = false }: {
  controller: MaintenanceController; run?: MaintenanceRun; limit?: number; part?: ComponentId;
  showAlertLink?: boolean; showRigLink?: boolean; readOnly?: boolean; scheduled?: boolean;
}) {
  const ranked = run ? rankMaintenance(run).filter(({ event }) =>
    (!part || part === event.part) && (scheduled === undefined || requiresMaintenance(event) !== scheduled)).slice(0, limit) : [];
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [target, setTarget] = useState<string>();
  if (!run || !ranked.length) return <p className="sim-muted">활성 점검 대상이 없습니다.</p>;
  const current = currentObservation(run);
  return <div className="v3-queue">{ranked.map(({ event, rank, comparison }) => {
    const item = component(event.part);
    const model = current?.models[event.part];
    const snapshot = alertSnapshot(run, event);
    const reference = controller.referenceFor(run, snapshot.source, event.part, snapshot.frame?.models[event.part]?.reference);
    const row = sourceRow(snapshot.source);
    const primary = componentIndicators[event.part].primary;
    const metrics = [...new Set([...primary, ...componentIndicators[event.part].related])].map(metric => sensorComparison(event.part, metric, row?.features[metric]));
    const keyMetrics = metrics.slice(0, primary.length);
    const outside = keyMetrics.find(metric => metric.outside);
    const verifying = run.verifying === event.id && run.status === "MAINTENANCE_VERIFYING";
    const inspection = run.inspectionReports?.find(item => item.alertId === event.id);
    const observedRul = snapshot.frame?.models[event.part]?.rulLowerMinutes;
    const failed = run.repairs.filter(repair => repair.alertId === event.id).at(-1);
    const risk = event.level === "risk";
    const waiting = event.waitingParts;
    const waitDays = waiting ? Math.max(0, waiting.arrivalCycle - run.observations.length) : 0;
    const action = waiting ? (risk ? "긴급점검 · 부품 대기" : "부품 대기") : risk ? "긴급점검" : event.deferred ? "작업자 점검 보류" : event.scheduled ? scheduledInspectionLabel : "즉시 예방점검";
    const remaining = Math.max(0, run.nextInspection - run.observations.length);
    const source = event.origin === "model" || (!event.origin && run.modelVersion) ? modelSource(run.modelVersion) : "UCI 실험 상태";
    const held = event.deferred && run.deferrals?.find(entry => entry.alertId === event.id);
    const reason = waiting ? `정기점검에서 ${waiting.partIds.map(id => sparePart(id)?.name ?? id).join(", ")} 재고가 없어 발주했습니다. ${waitDays}일 후 입고되면 정비할 수 있습니다.${risk ? " 입고 전까지 위험 상태로 대기합니다." : ""}`
      : risk ? "위험 상태가 확인되어 긴급점검이 필요합니다."
      : event.deferred ? run.status === "RUNNING" ? "미정비 상태로 가상 운전 중입니다." : `이상 지속 · ${statusLabels[run.status]}`
      : event.scheduled ? "검증된 잔여 수명과 정비 여유가 운전 유지 조건을 충족합니다."
      : event.margin === undefined ? "검증된 잔여 수명 예측값이 없어 조기점검이 필요합니다."
      : event.margin <= 0 ? "다음 정기점검까지 정비 여유가 부족합니다." : "운전 유지 조건을 충족하지 않아 조기점검이 필요합니다.";
    return <article tabIndex={-1} id={event.id} key={event.id} className={`v3-queue-item v3-${event.level} maintenance-card`}>
      <header className="maintenance-card-head">
        <h3>{item.name} <small>{rank}순위</small></h3>
        <span className={`ops-status ${event.level}`}>{statusText[event.level]}</span>
      </header>
      <div className="maintenance-card-meta"><strong className={event.deferred ? "maintenance-deferred-label" : undefined}>{action}</strong><span>{event.cycle.toLocaleString("ko-KR")} Cycle 발생</span></div>
      {!limit && <p className="sim-muted">{rigId} · UCI {snapshot.source + 1} Cycle · 기록 RUL 하한 {observedRul === undefined ? "미확보" : days(observedRul)} · {inspection ? inspectionStatus(run, inspection) : "미점검"}</p>}
      {!limit && <ModelReference retrospective={!run.referenceVersion} reference={reference} />}
      {!limit && <p className="sim-muted">다음 정기점검까지 {remaining.toLocaleString("ko-KR")}일{event.scheduled && ` · 운전 ${run.nextInspection / maintenanceConfig.cyclesPerDay}일째`}</p>}
      {held && <p className="sim-muted">보류 시점 {held.before.cycle.toLocaleString("ko-KR")} Cycle · {clock(held.at)}</p>}
      {!limit && !event.scheduled && <div className="maintenance-metrics" aria-label="주요 상태 지표">
        {keyMetrics.map(({ metric, value, stats, change, outside }) => <div key={metric} className="maintenance-metric" data-outside={!!outside}>
          <span>{sensorName(metric)}</span><strong>{formatIndicator(metric, value)}</strong>
          {stats && <small>정상 평균 {formatIndicator(metric, stats.mean)}</small>}
          {change !== undefined && <small>정상 대비 {percent(change)}{outside && " · 범위 이탈"}</small>}
        </div>)}
      </div>}
      <div className="maintenance-reason">
        {!limit && <h4>점검 판단 근거</h4>}
        {!limit && !event.scheduled && <p>{outside
          ? `정상 참고 범위를 벗어난 지표는 ${sensorName(outside.metric)}입니다.`
          : `${source}에서 ${item.name} ${statusText[event.level]} 상태가 확인되었습니다.`}</p>}
        <p>{reason}</p>
      </div>
      {!limit && <details className="maintenance-details"><summary>상세 근거 보기</summary>
        <div className="maintenance-detail-body">
          <p className="sim-muted">{source} · 원본 Cycle {row ? row.id + 1 : "—"} · 가상 Cycle {snapshot.cycle}</p>
          <ModelEvidenceCharts reference={reference} />
          <PfEvidence part={event.part} sourceCycle={snapshot.source + 1} reading={snapshot.frame?.models[event.part]} />
          <p className="sim-muted">정상 참고 범위는 이 구성품이 정상인 Stable Flag 0 원본 표본의 센서별 5~95% 구간입니다.</p>
          <div className="ops-table-wrap"><table className="ops-table maintenance-sensor-table">
            <thead><tr><th>센서</th><th>현재값</th><th>정상 평균</th><th>정상 범위</th><th>변화량</th><th>변화율</th><th>Z-score</th><th>표본 수</th></tr></thead>
            <tbody>{metrics.map(({ metric, value, stats, delta, change, z, outside }) => <tr key={metric}>
              <th scope="row">{sensorName(metric)}<small>{metric} · {indicators[metric].unit}</small></th>
              <td>{formatIndicator(metric, value)}{outside && <small>참고 범위 이탈</small>}</td>
              <td>{formatIndicator(metric, stats?.mean)}</td>
              <td>{stats ? `${stats.min.toFixed(indicators[metric].decimals)}–${stats.max.toFixed(indicators[metric].decimals)} ${indicators[metric].unit}` : "—"}</td>
              <td>{delta === undefined ? "—" : formatIndicator(metric, delta)}</td><td>{percent(change)}</td>
              <td>{z === undefined ? "—" : number(z)}</td><td>{stats?.count ?? "—"}</td>
            </tr>)}</tbody>
          </table></div>
          <h4>정비 의사결정</h4><p>{statusText[event.level]} · {action} · 다음 정기점검까지 {duration(operatingMinutes(remaining))}</p>
          {model?.health !== undefined && <p>모델 건강 지수 {number(model.health)}</p>}
          {event.margin !== undefined && <p>보수적 정비 여유 {days(event.margin)} (RUL 하한 − 안전 여유 − 정기점검까지 남은 일수)</p>}
          {event.safetyMarginReason && <p>안전 여유 · {event.safetyMarginReason}</p>}
          {model?.riskScore !== undefined && <p>위험 점수 {number(model.riskScore)}점{model.rank !== undefined && ` · 모델 순위 ${model.rank}위`}{model.inspectionRecommended && " · 점검 권고"}</p>}
          {model?.held && <p>축압기 판정 보류 · 냉각기 위험 예측 사이클이라 냉각기를 먼저 점검합니다 (D12).</p>}
          {model?.lowConfidence && !model.held && <p>축압기 판정은 목표(F1 0.85) 미달이라 신뢰도 낮음·참고로 표시합니다.</p>}
          {model?.evidence && <p>{model.evidence}</p>}
          {comparison && <><h4>우선순위 비교</h4><p>{comparison}</p></>}
          <p className="sim-muted">데이터 {run.datasetVersion} · 기준선 {run.baselineVersion ?? maintenanceConfig.baselineVersion} · 정책 {run.policyVersion ?? "이전 버전"} · 모델 {run.modelVersion ?? "미연동"}</p>
        </div>
      </details>}
      {(showAlertLink || limit) && <Link className="sim-button maintenance-link" to={alertTarget(event.id)}>알림 열기</Link>}
      {!readOnly && !limit && <div className="sim-actions maintenance-actions">
        {showRigLink && <Link className="sim-button maintenance-link" to={alertRigPath(run, event)}>3D 모니터링</Link>}
        {!event.scheduled && !event.deferred && !risk && <button className="sim-button" disabled={!canDeferMaintenance(run, event)}
          onClick={() => { setTarget(event.id); dialog.current?.showModal(); }}>점검 보류</button>}
        <Link className="sim-button sim-primary maintenance-link" to={`/alerts?inspection=${encodeURIComponent(event.id)}`}
          onClick={() => controller.openInspection(run.id, event.id, rank)}>
          {verifying ? "복구 검증 보기" : failed ? "재점검 실행" : inspection ? "점검 계속하기" : "점검 실행"}
        </Link>
        {!event.scheduled && !event.deferred && !risk && run.status === "MAINTENANCE_REQUIRED" && !canDeferMaintenance(run, event) &&
          <p className="sim-muted">{failed || run.issue ? "복구 확인이 필요해 점검을 보류할 수 없습니다." : "현재 조건에서 미정비 운전 경로를 확인할 수 없습니다."}</p>}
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
  </div>;
}

function RepairHistory({ run, showRigLink }: { run?: MaintenanceRun; showRigLink?: boolean }) {
  if (!run) return <p className="sim-muted">기록된 점검이 없습니다.</p>;
  return <><InspectionHistory run={run} />{run.repairs.length > 0 && <details className="maintenance-details"><summary>가상 정비 전후 데이터 · {run.repairs.length}건</summary><div className="ops-table-wrap"><table className="ops-table">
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

function RoutineInspection({ run, retry, compact = false }: { run?: MaintenanceRun; retry?: () => void; compact?: boolean }) {
  const inspection = run?.automaticInspection;
  if (!run || !inspection) return null;
  const { before, after, checked, restored } = inspection;
  const previous = sourceRow(before.source);
  const latest = sourceRow(after?.source);
  return <div className="v3-queue-item" role={run.status === "INSPECTION_FAILED" ? "alert" : "status"}>
    <strong>{after ? restored.length ? `정기점검 완료 · ${restored.length}개 자동 복구 · ${checked.length - restored.length}개 정상 유지`
      : "정기점검 완료 · 전체 구성품 정상 · 추가 가상 정비 없음"
      : run.status === "INSPECTION_FAILED" ? "자동 정기점검 · 복구 검증 실패" : "14일 주기 정기점검 도래 · 자동 가상 정비 중"}</strong>
    <p>{inspection.cycle.toLocaleString("ko-KR")} Cycle · {checked.length} / 4개 확인{after && ` · 다음 점검 ${run.nextInspection / maintenanceConfig.cyclesPerDay}일 경과 시점`}</p>
    <progress aria-label="자동 정기점검 확인 구성품" max={equipment.length} value={checked.length} />
    {run.status === "INSPECTION_FAILED" && <><p>{run.issue}</p>{retry && <button className="sim-button" onClick={retry}>자동 복구 다시 검증</button>}</>}
    {!compact && <details className="maintenance-details"><summary>정기점검 전후 데이터</summary><div className="ops-table-wrap"><table className="ops-table">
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
    </table></div></details>}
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
  if (reportRun && report && reportAlert) return <MaintenanceReport key={report.id}
    run={reportRun} alert={reportAlert} report={report} controller={controller}
    historical={reportRun.id !== current?.id} />;
  return <div className="page-content alerts-page sim-console">
    <section className="panel sim-panel" ref={firstTask} tabIndex={-1}><div className="sim-head"><div><h2>즉시점검</h2>
      <p>필수 점검 {required.length}건 · 작업자 보류 {active.filter(alert => alert.deferred).length}건</p></div><Link className="sim-button maintenance-link" to="/simulation">운전 화면</Link></div>
      {current?.issue && <p className="sim-cycle-error" role="alert">{current.issue}</p>}
      {current?.status === "MAINTENANCE_VERIFYING" && <p role="status">가상 복구 검증 중</p>}
      <MaintenanceQueue controller={controller} scheduled={false} showRigLink />
      {latest && (current?.status === "MAINTENANCE_REQUIRED" || current?.status === "MAINTENANCE_VERIFYING") && required.length > 0 &&
        <div className="maintenance-progress"><span>예방점검 {worked} / {worked + required.length} 완료</span>
          <progress aria-label="예방점검 진행률" max={worked + required.length} value={worked} /></div>}
      {!current?.automaticInspection?.after && <RoutineInspection run={current} retry={current ? () => controller.retryInspection(current.id) : undefined} />}
    </section>
    <section className="panel sim-panel"><h2>예정 점검 및 보류</h2>
      <p>다음 정기점검 · 가상 운전 {(current?.nextInspection ?? maintenanceConfig.inspectionInterval) / maintenanceConfig.cyclesPerDay}일 경과 시점</p>
      <MaintenanceQueue controller={controller} scheduled showRigLink />
    </section>
    <section className="panel sim-panel"><h2>완료 이력</h2>{current?.automaticInspection?.after && <RoutineInspection run={current} />}<RepairHistory run={current} showRigLink />
      {current?.inspectionReports?.filter(item => current.alerts.some(alert => alert.id === item.alertId && alert.resolvedAt !== undefined))
        .map(item => <Link key={item.id} className="sim-button maintenance-link" to={`/alerts?inspection=${encodeURIComponent(item.id)}`}>
          {component(item.part).name} 점검 리포트 보기</Link>)}
      <ul>{current?.inspectionResults.map(result => <li key={`${result.cycle}:${result.part}`}>{component(result.part).name} · {result.cycle} Cycle · {result.result}</li>)}</ul>
    </section>
    {current && <details className="panel sim-panel">
      <summary>운전 이벤트</summary>
      <ol className="operation-events">{current.events.map((event, index) =>
        <li key={`${current.id}:${index}`}>{event.cycle > 0 && `가상 Cycle ${event.cycle} · `}{event.message}</li>)}</ol>
    </details>}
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
    ["score", "이상 점수", hasScore], ["compare", "구성품 비교", hasComparison]] as const;
  const tab = tabs.some(([key, , available]) => key === view && available) ? view : "primary";
  const options: readonly Indicator[] = componentIndicators[part][tab === "related" ? "related" : "primary"];
  const metric = selection && options.includes(selection) ? selection : options[0];
  const sensor = tab === "primary" || tab === "related";
  const sourceDetail = detailCycle === undefined ? live : run.observations[detailCycle - 1];
  const seconds = sourceDetail && sampleSeries(sourceDetail.source);
  const matchingSeries = seconds && seconds[metric.split("_")[0] as keyof typeof seconds];
  const seriesLow = matchingSeries?.length ? Math.min(...matchingSeries) : 0;
  const seriesHigh = matchingSeries?.length ? Math.max(...matchingSeries) : 0;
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
    {sensor && end > 0 && <details className="sim-rules"><summary>선택 Cycle의 원본 60초 파형</summary>
      {matchingSeries?.length ? <svg viewBox="0 0 610 125" className="replay-trend" role="img" aria-label="원본 60초 센서 추이">
        <path d={linePath(matchingSeries, i => 24 + i * 560 / 59, v => 98 - (v - seriesLow) * 80 / (seriesHigh - seriesLow || 1))}
          stroke="var(--blue-text)" fill="none" /><text x="24" y="120">0초</text><text x="584" y="120" textAnchor="end">60초</text>
      </svg> : <p>이 원본 Cycle과 센서의 60초 상세 파형은 현재 재생 자료에 없습니다.</p>}
    </details>}
    {!raw.length && <p className="sim-muted">이 지표의 관측값이 없습니다.</p>}
    <p className="sim-muted">{series.map(item => item.name).join(" · ")}{sensor && " · 녹색 띠는 안정 정상 표본 범위 · 점선은 정상 평균"}</p>
    {markers.length > 0 && <details className="sim-rules"><summary>이 구간의 운전 이벤트 ({markers.length})</summary>
      <ul className="operation-events">{markers.map((event, index) => <li key={index}>Cycle {event.cycle} · {event.message}</li>)}</ul>
    </details>}
    {(run.repairs.length > 0 || run.automaticInspection?.after) && <details className="sim-rules">
      <summary>정비 전후 비교</summary>
      <RepairHistory run={run} />
      {run.automaticInspection?.after && <RoutineInspection run={run} />}
    </details>}
  </section>;
}

export default function MaintenanceConsole({ controller, onAlerts }: {
  controller: MaintenanceController;
  onAlerts: () => void;
}) {
  const { current, records, selected } = controller;
  const { remote } = controller;
  const { setActive } = remote;
  useEffect(() => { setActive(true); return () => setActive(false); }, [setActive]);
  const localRecord = records.find(record => record.id === selected);
  const local = localRecord ?? (current?.id === selected ? current : undefined);
  const previous = local && remote.detail?.operatorNotes?.length ? { ...local, operatorNotes: [...new Map(
    [...(local.operatorNotes ?? []), ...remote.detail.operatorNotes].map(note => [JSON.stringify([note.alertId, note.at, note.result]), note]),
  ).values()] } : local ?? remote.detail;
  const remoteOnly = remote.summaries.filter(summary =>
    summary.id !== current?.id && !records.some(record => record.id === summary.id));
  const oldMaintenance = previous && previous.policyVersion !== maintenanceConfig.policyVersion ? previous : undefined;
  const canResumeRecord = previous && !oldMaintenance && previous.status !== "COMPLETED";
  const run = selected ? previous : current;
  const cycle = run?.observations.length ?? 0;
  const observation = run && currentObservation(run);
  const active = activeMaintenanceAlerts(run);
  const order = run ? rankMaintenance(run) : [];
  const [part, setPart] = useState<ComponentId>("cooler");
  const states = equipment.map((_, i) => run ? maintenanceStatus(run, i) : undefined);
  const canOperate = current && current.status !== "COMPLETED" && current.status !== "STOPPED";
  const connectionText = { local: "로컬 모드", connecting: "연결 중", online: "연결 정상", offline: "연결 끊김", error: "응답 오류" };
  const storageText = controller.storageError ? "브라우저 저장 실패" : remote.saving === "saving" ? "저장 중"
    : remote.saving === "pending" ? "동기화 대기 · 로컬 기록 유지" : remote.saving === "saved" ? "서버 저장 완료" : remote.saving === "error" ? "서버 저장 실패 · 로컬 기록 유지" : "로컬 저장 완료";
  if (controller.restoring) return <div className="page-content"><p role="status">저장된 실행 불러오는 중</p></div>;
  const controlHeader = <>
    <div className="sim-head simulation-control-head">
      <div>
        <h2>{oldMaintenance ? "이전 버전 실행 기록" : selected ? "저장된 실행 보기" : "운전 제어"}</h2>
        <p>{rigId} · {modelSource(run?.modelVersion ?? (!run ? controller.feedVersion : undefined))} ·{" "}
          <a href={sourceUrl} target="_blank" rel="noreferrer">UCI 데이터 출처</a></p>
      </div>
      <div className="sim-actions simulation-record-controls">
        <label className="analysis-select">저장된 실행 기록 <select value={selected} onChange={event => controller.select(event.target.value)}>
          <option value="">현재 운전{current ? ` · ${current.observations.length} Cycle` : ""}</option>
          {[...remoteOnly.map(record => ({ ...record, label: `서버 · ${record.status}` })),
            ...records.filter(record => record.id !== current?.id)
              .map(record => ({ ...record, label: `${record.observations.length} Cycle` }))]
            .sort((a, b) => b.startedAt - a.startedAt).map(record =>
              <option key={record.id} value={record.id}>{clock(record.startedAt)} · {record.label}</option>)}
        </select></label>
        <small role="status" className="simulation-record-status">백엔드 {connectionText[remote.connection]} · 기록 {storageText}</small>
        {canResumeRecord && <button className="sim-button sim-primary" disabled={remote.removing}
          onClick={() => controller.activateRecord(previous)}>이어서 실행</button>}
        {selected && <button className="sim-button" disabled={remote.removing || Boolean(current?.id === selected && canOperate)} onClick={() => {
          if (window.confirm("선택한 실행 기록을 삭제하시겠습니까?")) void controller.removeRecord(selected);
        }}>선택 기록 삭제</button>}
      </div>
    </div>
    {remote.error && <p role="status" className="sim-cycle-error">{{
      list: "서버 기록 목록을 불러오지 못했습니다.",
      detail: "서버 기록 상세를 불러오지 못했습니다.",
      missing: local ? "브라우저에만 남은 기록입니다. 선택 기록 삭제로 제거할 수 있습니다." : "서버에 해당 기록이 없습니다.",
      remove: "서버에서 삭제를 확인하지 못했습니다. 기록을 유지합니다.",
    }[remote.error]}</p>}
    {controller.storageError && <p className="sim-cycle-error" role="status">브라우저 저장소에 기록하지 못했습니다. 이 화면을 닫기 전까지 조회할 수 있습니다.</p>}
    {previous?.operatorNotes?.length ? <section><h3>정비원 메모</h3><ul>
      {previous.operatorNotes.map(note => <li key={JSON.stringify([note.alertId, note.at, note.result])}>{clock(note.at)} · {note.result}</li>)}
    </ul></section> : null}
  </>;
  return <div className="page-content simulation-page"><div className="sim-console replay-console">
    {selected && !previous ? <section className="panel sim-panel">{controlHeader}
      <p role="status">{remote.loading ? "서버 실행 기록 불러오는 중" : "표시할 실행 상세가 없습니다."}</p>
    </section> : oldMaintenance ? <section className="panel sim-panel">{controlHeader}
      <p>{oldMaintenance.policyVersion ?? "V3"} · {oldMaintenance.observations.length} / {oldMaintenance.timing?.totalCycles} Cycle · Cycle당 가상 {oldMaintenance.timing?.minutesPerCycle}분</p>
      <p>가상 운전 {duration(oldMaintenance.observations.length * (oldMaintenance.timing?.minutesPerCycle ?? 1))} · Seed {oldMaintenance.seed}</p>
      <ol>{oldMaintenance.events.map((event, i) => <li key={i}>{event.cycle} Cycle · {event.message}</li>)}</ol>
      <RepairHistory run={oldMaintenance} />
    </section> : <>
      <section className="panel sim-panel">
        {controlHeader}
        <div className="sim-status">
          <div className="sim-status-progress">
            <strong>{cycle} / {maintenanceConfig.cycles} Cycle</strong>
            <span role="status">{run?.status === "PAUSED" && run.riskPaused
              ? "위험 경보 · 시뮬레이터 자동 일시정지" : statusLabels[run?.status ?? "IDLE"]}</span>
            <progress aria-label="운전 진행률" max={maintenanceConfig.cycles} value={cycle} />
          </div>
          <div className="sim-status-details">
            <small>{run?.timing?.totalCycles ?? maintenanceConfig.cycles}일 가상 운전 (1 Cycle = 하루 1회 측정)</small>
            <small>경과 {duration(operatingMinutes(cycle))}</small>
            <small>다음 정기점검 D−{Math.ceil(((run?.nextInspection ?? maintenanceConfig.inspectionInterval) - cycle) / maintenanceConfig.cyclesPerDay)}</small>
            <small>원본 Cycle {observation ? observation.source + 1 : "—"}</small>
          </div>
          {!previous && <small className="sim-status-remaining">남은 순수 재생 약 {Math.ceil((maintenanceConfig.cycles - cycle) * cycleIntervalMs(controller.rate) / 1000)}초 · 점검 시간 제외</small>}
          {run?.status === "PAUSED" && run.riskPaused && <small>재생만 일시정지했습니다. 설비 정지 시간에는 포함하지 않습니다.</small>}
          {run?.status === "MAINTENANCE_REQUIRED" && <strong>필수 예방점검 대기</strong>}
        </div>
        {!previous && <div className="sim-actions v3-controls">
          {!current && <button className="sim-button sim-primary" disabled={controller.loading} onClick={controller.start}>시작</button>}
          {current?.status === "RUNNING" && <button className="sim-button sim-primary" onClick={() => controller.pause(true)}>일시정지</button>}
          {(current?.status === "PAUSED" || (current?.status === "MAINTENANCE_REQUIRED" && !current.issue)) && <button className="sim-button sim-primary" disabled={controller.modelUnavailable} onClick={() => controller.pause(false)}>재개</button>}
          {canOperate && current.status !== "RUNNING" && current.status !== "PAUSED" && <label>
            <input type="checkbox" checked={current.manualPause} onChange={event => controller.pause(event.target.checked)} /> 점검 후 수동 일시정지 유지
          </label>}
          <button className="sim-button" disabled={current?.status !== "PAUSED" || controller.modelUnavailable} onClick={controller.step}>1 Cycle 진행</button>
          <button className="sim-button" disabled={!current} onClick={() => { if (window.confirm("현재 운전을 0 Cycle로 되돌리시겠습니까?")) controller.reset(); }}>초기화</button>
          <button className="sim-button" disabled={!current} onClick={() => { if (window.confirm("운전을 종료하고 실행 결과를 저장하시겠습니까?")) controller.stop(); }}>종료</button>
          <label className="analysis-select">재생 배속 <select value={controller.rate} onChange={event => controller.setRate(Number(event.target.value))}>
            {maintenanceConfig.speeds.map(({ rate, label }) => <option key={rate} value={rate}>{label}</option>)}
          </select></label>
          <button className="sim-button" aria-pressed={controller.muted} onClick={controller.setMuted}>경보음 {controller.muted ? "음소거 해제" : "음소거"}</button>
        </div>}
        {(controller.startError || run?.issue || (!previous && (controller.feedError || (controller.modelUnavailable && !controller.loading)))) && <p role="status" className="sim-cycle-error">
          {controller.startError ?? run?.issue ?? (controller.modelUnavailable ? "저장된 실행과 일치하는 판정 데이터 버전을 불러와야 재개할 수 있습니다." : "판정 데이터 파일을 불러오지 못했습니다.")}</p>}
        {!previous && controller.loading && <p role="status">판정 데이터 불러오는 중</p>}
        {!previous && controller.feedError && <button className="sim-button" onClick={controller.retry}>판정 데이터 다시 불러오기</button>}
        <RoutineInspection run={run} compact retry={!previous && current ? () => controller.retryInspection(current.id) : undefined} />
        <p>즉시점검 {active.filter(requiresMaintenance).length}건 · 예정 점검 {active.filter(event => event.scheduled).length}건 · 작업자 보류 {active.filter(event => event.deferred).length}건</p>
        <p className="sim-muted">정비 전후는 UCI 안정 실험 조건을 재구성한 가상 운전입니다. 원본 Cycle은 60초 측정 구간이며, 가상 운전에서는 하루 1회 측정한 대표 Cycle로 보아 1 Cycle = 1일입니다 (결정 D13).</p>
      </section>
      <section className="panel sim-panel">
        <div className="sim-head"><div><h2>구성품 상태</h2>
          <p>{levels.map(level => `${statusText[level]} ${states.filter(state => state === level).length}개`).join(" · ")} · 점검 필요 {active.length}개</p></div></div>
        <div className="replay-component-grid">{equipment.map((item, i) => {
          const state = states[i];
          const ranked = order.find(entry => entry.event.part === item.id);
          const repaired = [...(run?.alerts ?? [])].reverse().find(event => event.part === item.id && event.resolvedAt !== undefined);
          const manualCycle = repaired && run?.repairs.find(repair => repair.alertId === repaired.id && repair.result === "confirmed")?.before.cycle;
          const routineCycle = run?.automaticInspection?.restored.includes(item.id) ? run.automaticInspection.cycle : undefined;
          const repairCycle = Math.max(manualCycle ?? 0, routineCycle ?? 0);
          const metric = componentIndicators[item.id].primary[0];
          return <button key={item.id} className={`replay-part v3-${state ?? "idle"}`} aria-pressed={part === item.id} onClick={() => {
            setPart(item.id);
            document.getElementById("maintenance-sensor-trend")?.focus();
          }}>
            <strong>{item.name}</strong>
            <span>{state ? state === "normal" && repairCycle ? "정상 복구" : statusText[state] : observation ? "판정 대기" : "운전 대기"}</span>
            {observation && <span>{sensorName(metric)} · {formatIndicator(metric, sourceRow(observation.source)?.features[metric])}</span>}
            {ranked && <span>{ranked.event.cycle} Cycle 발생 · {ranked.rank}순위 · {ranked.event.deferred ? "작업자 점검 보류" : ranked.event.scheduled ? scheduledInspectionLabel : "즉시점검"}</span>}
            {state === "normal" && repairCycle > 0 && <span>최근 점검 완료 {repairCycle} Cycle</span>}
          </button>;
        })}</div>
      </section>
      {run && <><div className="replay-body">
        <MaintenanceTrend key={run.id} run={run} part={part} referenceFor={controller.referenceFor} />
        <section className="panel sim-panel" aria-labelledby="simulation-condition-alerts">
          <div className="sim-head">
            <h2 id="simulation-condition-alerts">설비 이상 알림</h2>
            <button className={active.length && !previous ? "sim-button sim-primary" : "sim-button"}
              onClick={onAlerts}>알림 센터로 이동</button>
          </div>
          <PartsWaitStatus run={run} />
          {active.length > 0 ? <ul className="simulation-condition-list">
            {active.map(alert => <li key={alert.id}>
              <strong>{component(alert.part).name}</strong>
              <span className={`ops-status ${alert.level}`}><i aria-hidden="true" />{statusText[alert.level]}{alert.waitingParts && ` · 부품 대기 (${Math.max(0, alert.waitingParts.arrivalCycle - cycle)}일 후 입고)`}</span>
            </li>)}
          </ul> : <p className="sim-muted">현재 활성 알림이 없습니다.</p>}
        </section>
      </div>
      <section className="panel sim-panel sim-events"><h2>운전 및 정비 타임라인</h2>
        <ol>{run.events.filter(event => event.kind !== "inspection" || !run.events.some(result =>
          (result.kind === "recovery" || result.kind === "retry") && result.cycle === event.cycle &&
          result.part === event.part && result.at === event.at)).map((event, i) =>
          <li key={i}><span>{event.cycle} Cycle</span><span>{clock(event.at)}</span><strong>{event.message}</strong></li>)}</ol>
      </section>
      {(previous || run.status === "COMPLETED" || run.status === "STOPPED") && <details className="panel sim-panel">
        <summary>실행 재현 정보와 경보 이력</summary>
        <p>Seed {run.seed} · 데이터 {run.datasetVersion} · 지원 원본 조합 {Object.keys(stableConditionCounts).length}개</p>
        <p>운전 {duration(operatingMinutes(cycle))} · 순수 재생 {number(run.pureMs / 1000)}초 · 점검 대기 {number(run.waitingMs / 1000)}초</p>
        <p>열화 {run.episodes.filter(event => (event.observation ?? event.caution) <= cycle).length}건 · 경보 {run.alerts.length}건 · 승격 {run.alerts.filter(event => event.escalatedAt !== undefined).length}건</p>
        <p>정기점검 시작 {run.events.filter(event => event.kind === "regular").length}회 · 자동 점검 완료 {run.automaticInspection?.after ? 4 : 0}개 · 자동 처리 {number((run.automaticInspection?.processingMs ?? 0) / 1000)}초 · 복구 {run.repairs.filter(repair => repair.result === "confirmed").length}건</p>
        <PartsWaitLine run={run} />
        <p>정기점검 연계 {run.events.filter(event => event.kind === "scheduled").length}건 · 즉시 예방점검 {run.alerts.filter(event => event.level === "caution" && event.scheduled === false && event.origin !== "regular").length}건</p>
        <p>다음 정기점검 · {run.nextInspection / maintenanceConfig.cyclesPerDay}일 경과 시점 · 모델 {run.modelVersion ?? "미연동"} · 정책 {run.policyVersion ?? "이전 버전"}</p>
        {run.modelVersion && <p>실험상 주의에 도달했으나 해당 열화의 모델 경보 기록이 없는 구성품 · {
          run.episodes.filter(episode => episode.caution <= cycle && !run.alerts.some(alert => alert.episode === episode.id &&
            alert.origin === "model") && run.observations.some(frame => frame.cycle >= episode.caution &&
              sourceRow(frame.source)?.labels[equipment.indexOf(component(episode.part))] !== component(episode.part).baseline))
            .map(episode => component(episode.part).name).join(", ") || "없음"
        }</p>}
        <RoutineInspection run={run} />
        <DeferralReport run={run} />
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
            ? `${run.nextInspection / maintenanceConfig.cyclesPerDay}일 정기점검 예정` : "미완료 필수 작업"}</li>)}</ul>
      </details>}</>}
    </>}
  </div></div>;
}
