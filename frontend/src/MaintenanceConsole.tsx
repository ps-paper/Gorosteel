import { modelSource } from "./model-feed-service";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { classify, equipment, sampleSeries, sourceUrl, statusText } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { componentIndicators, formatIndicator, indicators, linePath } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { cycleIntervalMs, maintenanceConfig, normalRows, operatingMinutes, sourceRow, stableConditionCounts, recoveryOptions } from "./maintenance-dataset";
import { activeMaintenanceAlerts, canDeferMaintenance, canRequestRepair, currentObservation, maintenanceStatus, rankMaintenance, requiresMaintenance } from "./maintenance-simulation";
import type { MaintenanceRun, RunStatus } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";
import { rigId } from "./uci-mapping";
import { summarize } from "./sensor-statistics";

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
const baselines = Object.fromEntries((Object.keys(indicators) as Indicator[]).map(metric =>
  [metric, summarize(normalRows.map(row => row.features[metric]))])) as Record<Indicator, ReturnType<typeof summarize>>;
const duration = (minutes: number) => `${Math.floor(minutes / 1440)}일 ${Math.floor(minutes % 1440 / 60)}시간 ${Math.floor(minutes % 60)}분`;

const sensorName = (metric: Indicator) => ({
  CE_mean: "평균 냉각 효율", CP_mean: "평균 냉각 능력", TS1_mean: "평균 온도 1", TS2_mean: "평균 온도 2",
} as Partial<Record<Indicator, string>>)[metric] ?? indicators[metric].name;
const percent = (value: number | undefined) => value === undefined ? "—" : `${value > 0 ? "+" : ""}${number(value)}%`;
const alertTarget = (id: string) => `/alerts#${id}`;

function sensorComparison(metric: Indicator, value: number | undefined) {
  const stats = baselines[metric];
  const delta = stats && value !== undefined && Number.isFinite(value) ? value - stats.mean : undefined;
  return { metric, value, stats, delta,
    change: stats && delta !== undefined && Math.abs(stats.mean) > 1e-9 ? 100 * delta / stats.mean : undefined,
    z: stats && delta !== undefined && stats.count >= 2 && stats.std > 1e-9 ? delta / stats.std : undefined,
    outside: stats && value !== undefined && Number.isFinite(value) && (value < stats.min || value > stats.max) };
}

export function MaintenanceQueue({ controller, run = controller.current, limit, part, showAlertLink, scheduled, readOnly = false }: {
  controller: MaintenanceController; run?: MaintenanceRun; limit?: number; part?: ComponentId;
  showAlertLink?: boolean; readOnly?: boolean; scheduled?: boolean;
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
    const row = sourceRow(current?.source ?? event.source);
    const primary = componentIndicators[event.part].primary;
    const metrics = [...new Set([...primary, ...componentIndicators[event.part].related])].map(metric => sensorComparison(metric, row?.features[metric]));
    const keyMetrics = metrics.slice(0, primary.length);
    const outside = keyMetrics.find(metric => metric.outside);
    const supported = row && (row.labels[equipment.indexOf(item)] === item.baseline || recoveryOptions(row.labels).some(edge => edge.part === item.id));
    const verifying = run.verifying === event.id && run.status === "MAINTENANCE_VERIFYING";
    const failed = run.repairs.filter(repair => repair.alertId === event.id).at(-1);
    const risk = event.level === "risk";
    const action = risk ? "긴급점검" : event.deferred ? "작업자 점검 보류" : event.scheduled ? "정기점검 연계" : "즉시 예방점검";
    const remaining = Math.max(0, run.nextInspection - run.observations.length);
    const source = event.origin === "model" || (!event.origin && run.modelVersion) ? modelSource(run.modelVersion) : "UCI 실험 상태";
    const held = event.deferred && run.deferrals?.find(entry => entry.alertId === event.id);
    const reason = risk ? (run.status === "RUNNING" ? "위험 상태가 확인되어 긴급점검이 필요합니다." : "위험 상태가 확인되어 운전이 정지되었습니다.")
      : event.deferred ? run.status === "RUNNING" ? "미정비 상태로 가상 운전 중입니다." : `이상 지속 · ${statusLabels[run.status]}`
      : event.scheduled ? "검증된 잔여 수명과 정비 여유가 운전 유지 조건을 충족합니다."
      : event.margin === undefined ? "검증된 잔여 수명 예측값이 없어 조기점검이 필요합니다."
      : event.margin <= 0 ? "다음 정기점검까지 정비 여유가 부족합니다." : "운전 유지 조건을 충족하지 않아 조기점검이 필요합니다.";
    return <article tabIndex={-1} id={event.id} key={event.id} className={`v3-queue-item v3-${event.level} maintenance-card`}>
      <header className="maintenance-card-head">
        <h3>{item.name} <small>{rank}순위</small></h3>
        <span className={`ops-status ${event.level}`}>{statusText[event.level]}</span>
      </header>
      <div className="maintenance-card-meta"><strong className={event.deferred ? "maintenance-deferred-label" : undefined}>{action}</strong><span>{event.cycle.toLocaleString("ko-KR")} Cycle 발생</span><span>{event.acknowledged ? "확인됨" : "미확인"}</span></div>
      {!limit && <p className="sim-muted">다음 정기점검까지 {remaining.toLocaleString("ko-KR")} Cycle{event.scheduled && ` · ${run.nextInspection / maintenanceConfig.cyclesPerDay}일 경과 시점`}</p>}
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
          <p className="sim-muted">{clock(event.at)} · {source} · 원본 Cycle {row ? row.id + 1 : "—"} · 가상 Cycle {current?.cycle ?? event.cycle}</p>
          <p className="sim-muted">정상 참고 범위는 전 구성품 정상·Stable Flag 0인 원본 표본의 센서별 최솟값과 최댓값입니다.</p>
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
          {model?.rulValidated && model.rulUnit === "virtual-minutes" && model.rulLimit && model.rulLowerMinutes !== undefined && <p>
            {model.rulMinutes !== undefined && `RUL 추정 ${number(model.rulMinutes)}분 · `}
            검증된 하한 {number(model.rulLowerMinutes)}분 · {model.rulLimit === "risk-entry" ? "위험 진입" : "기능 고장"}</p>}
          {event.margin !== undefined && <p>보수적 정비 여유 {number(event.margin)}분</p>}
          {model?.evidence && <p>{model.evidence}</p>}
          {comparison && <><h4>우선순위 비교</h4><p>{comparison}</p></>}
          <p className="sim-muted">데이터 {run.datasetVersion} · 기준선 {run.baselineVersion ?? maintenanceConfig.baselineVersion} · 정책 {run.policyVersion ?? "이전 버전"} · 모델 {run.modelVersion ?? "미연동"}</p>
        </div>
      </details>}
      {(showAlertLink || limit) && <Link className="sim-button maintenance-link" to={alertTarget(event.id)}>알림 열기</Link>}
      {!readOnly && !limit && <div className="sim-actions maintenance-actions">
        <button className="sim-button" disabled={event.acknowledged} onClick={() => controller.acknowledge(run.id, event.id)}>{event.acknowledged ? "알림 확인됨" : "알림 확인"}</button>
        {!event.scheduled && !event.deferred && !risk && <button className="sim-button" disabled={!canDeferMaintenance(run, event)}
          onClick={() => { setTarget(event.id); dialog.current?.showModal(); }}>점검 보류</button>}
        {!event.scheduled && <button className="sim-button sim-primary" disabled={!supported || !canRequestRepair(run, event)}
          onClick={() => controller.repair(run.id, event.id)}>{verifying ? "복구 검증 중" : failed ? "복구 확인 실패 · 재시도" : "가상 정비 완료"}</button>}
        {!event.scheduled && !supported && <p className="sim-muted">이 상태의 개별 복구 표본이 부족합니다.</p>}
        {!event.scheduled && !event.deferred && !risk && run.status === "MAINTENANCE_REQUIRED" && !canDeferMaintenance(run, event) &&
          <p className="sim-muted">{failed || run.issue ? "복구 확인이 필요해 점검을 보류할 수 없습니다." : "현재 조건에서 미정비 운전 경로를 확인할 수 없습니다."}</p>}
      </div>}
    </article>;
  })}
    <dialog ref={dialog} className="maintenance-defer-dialog" aria-labelledby={titleId}>
      <h3 id={titleId}>점검을 보류하시겠습니까?</h3>
      <p>현재 이상 상태를 해소하지 않고 가상 운전을 계속합니다. 구성품 상태가 악화되면 긴급경보가 발생하거나 운전이 다시 정지될 수 있습니다.</p>
      <p>본 기능은 시뮬레이션 전용이며 실제 설비의 운전 안전성을 보장하지 않습니다.</p>
      <form method="dialog" className="sim-actions">
        <button className="sim-button" value="cancel" autoFocus>취소</button>
        <button className="sim-button sim-primary" value="defer" onClick={() => { if (target) controller.defer(run.id, target); }}>보류 후 가상 운전</button>
      </form>
    </dialog>
  </div>;
}

function RepairHistory({ run }: { run?: MaintenanceRun }) {
  if (!run?.repairs.length) return <p className="sim-muted">기록된 점검이 없습니다.</p>;
  return <details className="maintenance-details"><summary>가상 정비 전후 데이터 · {run.repairs.length}건</summary><div className="ops-table-wrap"><table className="ops-table">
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
      const oldHi = repair.before.models[part]?.health;
      const newHi = repair.after?.models[part]?.health;
      const oldScore = repair.before.models[part]?.score;
      const newScore = repair.after?.models[part]?.score;
      return <tr key={index}>
        <th scope="row">{item.name}<small>{repair.rank !== undefined && `${repair.rank}순위 · `}수동 가상 정비</small></th>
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
  </table></div></details>;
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
  const latest = current?.events.filter(event => event.kind === "pause").at(-1);
  const required = active.filter(requiresMaintenance);
  const worked = latest && current?.alerts.filter(alert => !alert.scheduled && alert.resolvedAt !== undefined && alert.resolvedAt >= latest.at && alert.cycle <= latest.cycle).length || 0;
  useEffect(() => {
    const target = hash && document.getElementById(hash.slice(1));
    if (target) target.focus();
    else firstTask.current?.focus();
  }, [hash, current?.id]);
  return <div className="page-content alerts-page sim-console">
    <section className="panel sim-panel" ref={firstTask} tabIndex={-1}><div className="sim-head"><div><h2>즉시점검</h2>
      <p>필수 점검 {required.length}건 · 작업자 보류 {active.filter(alert => alert.deferred).length}건 · 미확인 {active.filter(alert => !alert.acknowledged).length}건</p></div><Link className="sim-button maintenance-link" to="/simulation">운전 화면</Link></div>
      {current?.issue && <p className="sim-cycle-error" role="alert">{current.issue}</p>}
      {current?.status === "MAINTENANCE_VERIFYING" && <p role="status">가상 복구 검증 중</p>}
      <MaintenanceQueue controller={controller} scheduled={false} />
      {latest && (current?.status === "MAINTENANCE_REQUIRED" || current?.status === "MAINTENANCE_VERIFYING") && required.length > 0 &&
        <div className="maintenance-progress"><span>예방점검 {worked} / {worked + required.length} 완료</span>
          <progress aria-label="예방점검 진행률" max={worked + required.length} value={worked} /></div>}
      {!current?.automaticInspection?.after && <RoutineInspection run={current} retry={current ? () => controller.retryInspection(current.id) : undefined} />}
    </section>
    <section className="panel sim-panel"><h2>예정 점검 및 보류</h2>
      <p>다음 정기점검 · 가상 운전 {(current?.nextInspection ?? maintenanceConfig.inspectionInterval) / maintenanceConfig.cyclesPerDay}일 경과 시점</p>
      <MaintenanceQueue controller={controller} scheduled />
    </section>
    <section className="panel sim-panel"><h2>완료 이력</h2>{current?.automaticInspection?.after && <RoutineInspection run={current} />}<RepairHistory run={current} />
      <ul>{current?.inspectionResults.map(result => <li key={`${result.cycle}:${result.part}`}>{component(result.part).name} · {result.cycle} Cycle · {result.result}</li>)}</ul>
    </section>
  </div>;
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

function MaintenanceTrend({ run, part }: { run: MaintenanceRun; part: ComponentId }) {
  const [tab, setTab] = useState<"primary" | "related" | "health" | "score" | "compare">("primary");
  const [selection, setSelection] = useState<Indicator>();
  const ranges = [[5, 1, "최근 1시간"], [120, 1, "최근 24시간"], [840, 2, "최근 7일"], [2520, 5, "전체 21일"]] as const;
  const [range, setRange] = useState(1);
  const [detailCycle, setDetailCycle] = useState<number>();
  const [span, bucket] = ranges[range];
  const options: readonly Indicator[] = componentIndicators[part][tab === "related" ? "related" : "primary"];
  const metric = selection && options.includes(selection) ? selection : options[0];
  const sensor = tab === "primary" || tab === "related";
  const detailStart = Math.max(1, run.observations.length - span + 1);
  const sourceDetail = run.observations[(detailCycle !== undefined && detailCycle >= detailStart ? detailCycle : run.observations.length) - 1];
  const seconds = sourceDetail && sampleSeries(sourceDetail.source);
  const matchingSeries = seconds && seconds[metric.split("_")[0] as keyof typeof seconds];
  const seriesLow = matchingSeries?.length ? Math.min(...matchingSeries) : 0;
  const seriesHigh = matchingSeries?.length ? Math.max(...matchingSeries) : 0;
  const end = run.observations.length;
  const start = Math.max(1, end - span + 1);
  const markers = run.events.filter(event => event.cycle >= start && event.kind !== "end" && event.kind !== "retry" && (!event.part || event.part === part));
  const eventCycles = new Set(markers.map(event => event.cycle));
  type Frame = MaintenanceRun["observations"][number];
  const valueAt = (frame: Frame) => sensor ? sourceRow(frame.source)?.features[metric]
    : tab === "health" ? frame.models[part]?.health : frame.models[part]?.score;
  const selectors = tab === "compare" ? equipment.map(item => (frame: Frame) => frame.models[item.id]?.health) : [valueAt];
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
    values: frames.map(frame => frame.models[item.id]?.health),
  })) : [{ name: sensor ? metric : tab === "health" ? "모델 건강 지수" : "모델 이상 점수", color: "var(--blue-text)",
    values: frames.map(valueAt) }];
  const threshold = tab === "score" ? frames.map(frame => frame.models[part]?.threshold) : [];
  const baseline = sensor ? baselines[metric] : undefined;
  const repaired = tab === "compare" ? [] : run.repairs.filter(repair =>
    repair.before.cycle >= start && run.alerts.some(alert => alert.id === repair.alertId && alert.part === part) && repair.after)
    .map(repair => ({ cycle: repair.before.cycle, result: repair.result,
      value: sensor ? sourceRow(repair.after?.source)?.features[metric] : tab === "health" ? repair.after?.models[part]?.health : repair.after?.models[part]?.score }));
  const auto = run.automaticInspection?.after;
  if (auto && auto.cycle >= start && tab !== "compare") repaired.push({ cycle: auto.cycle, result: "confirmed", value: valueAt(auto) });
  const raw = [...series.flatMap(item => item.values), ...threshold, ...repaired.map(item => item.value)]
    .filter((value): value is number => Number.isFinite(value));
  if (baseline) raw.push(baseline.min, baseline.max);
  const low = raw.length ? Math.min(...raw) : 0;
  const high = raw.length ? Math.max(...raw) : 1;
  const count = frames.length;
  const x = (cycle: number) => 42 + (cycle - start) * 525 / Math.max(1, end - start);
  const y = (v: number) => low === high ? 78 : 141 - (v - low) * 120 / (high - low);
  const path = (values: (number | undefined)[]) => linePath(values.map(value => value ?? NaN), i => x(frames[i].cycle), y);
  return <section id="maintenance-sensor-trend" tabIndex={-1} className="panel sim-panel">
    <div className="sim-head"><div><h2>센서 추이 및 정비 효과</h2><p>{component(part).name} · 관측 Cycle만 표시</p></div></div>
    <div className="sim-actions">{([["primary", "주요 센서"], ["related", "연관 센서"], ["health", "건강 지수"], ["score", "이상 점수"], ["compare", "구성품 비교"]] as const)
      .map(([key, label]) => <button className="sim-button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}</div>
    {sensor && <label className="analysis-select">센서 지표 <select value={metric} onChange={event => setSelection(event.target.value as Indicator)}>
      {options.map(key => <option key={key} value={key}>{key} · {indicators[key].name}</option>)}</select></label>}
    <label className="analysis-select">조회 기간 <select value={range} onChange={event => setRange(Number(event.target.value))}>
      {ranges.map((item, i) => <option key={item[0]} value={i}>{item[2]} · 최대 {item[0].toLocaleString("ko-KR")} Cycle</option>)}
    </select></label>
    {count > 0 && <svg className="replay-trend" viewBox="0 0 610 170" role="img" aria-label="센서와 모델 추이, 운전 및 정비 이벤트">
      {baseline && <rect x="42" y={y(baseline.max)} width="525" height={y(baseline.min) - y(baseline.max)} fill="var(--green-soft)" />}
      <path d="M42 19V142H567" fill="none" stroke="var(--line)" />
      {series.map(item => <path key={item.name} d={path(item.values)} fill="none" stroke={item.color} strokeWidth="2" />)}
      {baseline && <line x1="42" x2="567" y1={y(baseline.mean)} y2={y(baseline.mean)} stroke="var(--green)" strokeDasharray="5 3" />}
      {sensor && series[0].values.map((v, i) => v === undefined ? null : <circle key={i} cx={x(frames[i].cycle)} cy={y(v)} r={count === 1 ? "3" : "1.4"} fill="var(--blue-text)"><title>{frames[i].cycle} Cycle · 가상 {duration(operatingMinutes(frames[i].cycle))} · {formatIndicator(metric, v)}</title></circle>)}
      <path d={path(threshold)} fill="none" stroke="var(--red)" strokeDasharray="5 3" />
      {markers.map((event, i) => <line key={i} x1={x(event.cycle)} x2={x(event.cycle)} y1={20 + i % 4 * 6} y2="142"
        stroke={event.kind === "recovery" || event.kind === "resume" ? "var(--green)" : event.kind === "risk" ? "var(--red)" : event.kind === "deferred" ? "var(--blue-text)" : "var(--muted)"}
        strokeDasharray="3 3"><title>{event.cycle} Cycle · {event.message}</title></line>)}
      {repaired.map((repair, i) => repair.value === undefined ? null :
        <circle key={i} cx={x(repair.cycle)} cy={y(repair.value)} r="4"
          fill={repair.result === "confirmed" ? "var(--green)" : "var(--amber)"}><title>{repairText[repair.result]}</title></circle>)}
      <text x="4" y="22">{number(high)}</text><text x="4" y="142">{number(low)}</text>
      <text x="42" y="160">{start}</text><text x="567" y="160" textAnchor="end">{end} Cycle</text>
    </svg>}
    {sensor && range === 0 && end > 0 && <details><summary>원본 60초 파형 상세</summary>
      <label>원본 추출 Cycle <select value={sourceDetail?.cycle ?? ""} onChange={event => setDetailCycle(Number(event.target.value))}>
        {run.observations.slice(start - 1).map(frame => <option key={frame.cycle} value={frame.cycle}>가상 {frame.cycle} · 원본 {frame.source + 1}</option>)}
      </select></label>
      {matchingSeries?.length ? <svg viewBox="0 0 610 125" className="replay-trend" role="img" aria-label="원본 60초 센서 추이">
        <path d={linePath(matchingSeries, i => 24 + i * 560 / 59, v => 98 - (v - seriesLow) * 80 / (seriesHigh - seriesLow || 1))}
          stroke="var(--blue-text)" fill="none" /><text x="24" y="120">0초</text><text x="584" y="120" textAnchor="end">60초</text>
      </svg> : <p>이 원본 Cycle과 센서의 60초 상세 파형은 현재 재생 자료에 없습니다.</p>}
    </details>}
    {!raw.length && <p className="sim-muted">이 지표의 관측값이 없습니다.</p>}
    <p className="sim-muted">{series.map(item => item.name).join(" · ")}{sensor && " · 녹색 띠는 안정 정상 표본 범위 · 점선은 정상 평균"}</p>
    {markers.length > 0 && <p className="sim-muted">{markers.map(event => `${event.cycle} Cycle ${event.message}`).join(" · ")}</p>}
    <RepairHistory run={run} />
  </section>;
}

export default function MaintenanceConsole({ controller, onAlerts }: { controller: MaintenanceController; onAlerts: () => void }) {
  const { current, records, selected, legacy } = controller;
  const { remote } = controller;
  const { setActive } = remote;
  useEffect(() => { setActive(true); return () => setActive(false); }, [setActive]);
  const localRecord = records.find(record => record.id === selected);
  const local = localRecord ?? (current?.id === selected ? current : undefined);
  const previous = local && remote.detail?.operatorNotes?.length ? { ...local, operatorNotes: [...new Map(
    [...(local.operatorNotes ?? []), ...remote.detail.operatorNotes].map(note => [JSON.stringify([note.alertId, note.at, note.result]), note]),
  ).values()] } : local ?? remote.detail;
  const remoteOnly = remote.summaries.filter(summary => !records.some(record => record.id === summary.id));
  const legacyRuns = [...Object.values(legacy.archivedRuns), ...(legacy.simulationRun.id && !legacy.archivedRuns[legacy.simulationRun.id] ? [legacy.simulationRun] : [])];
  const old = selected.startsWith("legacy:") ? legacyRuns.find(item => item.id === selected.slice(7)) : undefined;
  const oldMaintenance = previous && previous.policyVersion !== maintenanceConfig.policyVersion ? previous : undefined;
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
  return <div className="page-content"><div className="sim-console replay-console">
    <div className="sim-actions">
      <label className="analysis-select">저장된 실행 기록 <select value={selected} onChange={event => controller.select(event.target.value)}>
        <option value="">현재 운전</option>
        {[...remoteOnly.map(record => ({ ...record, label: `서버 · ${record.status}` })),
          ...records.map(record => ({ ...record, label: `${record.observations.length} Cycle` }))]
          .sort((a, b) => b.startedAt - a.startedAt).map(record =>
            <option key={record.id} value={record.id}>{clock(record.startedAt)} · {record.label}</option>)}
        {legacyRuns.map(record => <option key={record.id} value={`legacy:${record.id}`}>이전 버전 · {record.frames.length} Cycle · {record.id.slice(0, 8)}</option>)}
      </select></label>
      {selected && !old && <button className="sim-button" disabled={remote.removing || Boolean(current?.id === selected && canOperate)} onClick={() => {
        if (window.confirm("선택한 실행 기록을 삭제하시겠습니까?")) void controller.removeRecord(selected);
      }}>선택 기록 삭제</button>}
      <button className="sim-button" disabled={!records.length && !legacyRuns.length} onClick={() => {
        if (window.confirm("브라우저에 저장된 실행 이력을 초기화하시겠습니까?")) controller.clearRecords();
      }}>로컬 기록 초기화</button>
    </div>
    <p role="status" className="sim-muted">백엔드 {connectionText[remote.connection]} · 기록 {storageText}</p>
    {remote.error && <p role="status" className="sim-cycle-error">{{ list: "서버 기록 목록을 불러오지 못했습니다.", detail: "서버 기록 상세를 불러오지 못했습니다.", missing: "서버에 해당 기록이 없습니다.", remove: "서버에서 삭제를 확인하지 못했습니다. 기록을 유지합니다." }[remote.error]}</p>}
    {controller.storageError && <p className="sim-cycle-error" role="status">브라우저 저장소에 기록하지 못했습니다. 이 화면을 닫기 전까지 조회할 수 있습니다.</p>}
    {previous?.operatorNotes?.length ? <section className="panel sim-panel"><h2>정비원 메모</h2><ul>
      {previous.operatorNotes.map(note => <li key={JSON.stringify([note.alertId, note.at, note.result])}>{clock(note.at)} · {note.result}</li>)}
    </ul></section> : null}
    {selected && !previous && !old ? <p role="status">{remote.loading ? "서버 실행 기록 불러오는 중" : "표시할 실행 상세가 없습니다."}</p> : oldMaintenance ? <section className="panel sim-panel"><h2>이전 버전 실행 기록</h2>
      <p>{oldMaintenance.policyVersion ?? "V3"} · {oldMaintenance.observations.length} / {oldMaintenance.timing?.totalCycles} Cycle · Cycle당 가상 {oldMaintenance.timing?.minutesPerCycle}분</p>
      <p>가상 운전 {duration(oldMaintenance.observations.length * (oldMaintenance.timing?.minutesPerCycle ?? 1))} · Seed {oldMaintenance.seed}</p>
      <ol>{oldMaintenance.events.map((event, i) => <li key={i}>{event.cycle} Cycle · {event.message}</li>)}</ol>
      <RepairHistory run={oldMaintenance} />
    </section> : old ? <section className="panel sim-panel"><h2>이전 버전 실행 기록</h2>
      <p>{old.frames.length} Cycle · 모델 {old.modelVersion ?? "미연동"}</p>
      <ol>{old.events.map((event, i) => <li key={i}>{event.cycle} Cycle · {event.message}</li>)}</ol>
      <details><summary>원본 Cycle 및 모델 출력</summary>
        <ol>{old.frames.map((frame, i) => <li key={i}>원본 {frame.row.id + 1} · {JSON.stringify(frame.models)}</li>)}</ol>
      </details></section> : <>
      <section className="panel sim-panel">
        <div className="sim-head"><div><h2>{previous ? "저장된 실행 보기" : "운전 제어"}</h2>
          <p>{rigId} · {modelSource(run?.modelVersion ?? (!run ? controller.feedVersion : undefined))}</p></div>
          <a href={sourceUrl} target="_blank" rel="noreferrer">UCI 데이터 출처</a></div>
        <div className="sim-status"><strong>{cycle} / {maintenanceConfig.cycles} Cycle</strong>
          <span role="status">{statusLabels[run?.status ?? "IDLE"]}</span>
          <progress aria-label="운전 진행률" max={maintenanceConfig.cycles} value={cycle} />
          <small>21일 압축 가상 운전 · 경과 {duration(operatingMinutes(cycle))} · 다음 정기점검 D−{Math.ceil(((run?.nextInspection ?? maintenanceConfig.inspectionInterval) - cycle) / maintenanceConfig.cyclesPerDay)}{observation && ` · 원본 Cycle ${observation.source + 1}`}</small>
          {!previous && <small>남은 순수 재생 약 {Math.ceil((maintenanceConfig.cycles - cycle) * cycleIntervalMs(controller.rate) / 1000)}초 · 점검 시간 제외</small>}
          {run?.status === "MAINTENANCE_REQUIRED" && <strong>필수 예방점검 대기</strong>}
        </div>
        {!previous && <div className="sim-actions v3-controls">
          {!current && <button className="sim-button sim-primary" disabled={controller.loading} onClick={controller.start}>시작</button>}
          {current?.status === "RUNNING" && <button className="sim-button sim-primary" onClick={() => controller.pause(true)}>일시정지</button>}
          {current?.status === "PAUSED" && <button className="sim-button sim-primary" disabled={controller.modelUnavailable} onClick={() => controller.pause(false)}>재개</button>}
          {canOperate && current.status !== "RUNNING" && current.status !== "PAUSED" && <label>
            <input type="checkbox" checked={current.manualPause} onChange={event => controller.pause(event.target.checked)} /> 점검 후 수동 일시정지 유지
          </label>}
          <button className="sim-button" disabled={current?.status !== "PAUSED" || controller.modelUnavailable} onClick={controller.step}>1 Cycle 진행</button>
          <button className="sim-button" disabled={!current} onClick={() => { if (window.confirm("현재 실행을 초기화하시겠습니까?")) controller.reset(); }}>초기화</button>
          <button className="sim-button" disabled={!canOperate} onClick={() => { if (window.confirm("운전을 종료하고 실행 결과를 저장하시겠습니까?")) controller.stop(); }}>종료</button>
          <label className="analysis-select">재생 배속 <select value={controller.rate} onChange={event => controller.setRate(Number(event.target.value))}>
            {maintenanceConfig.speeds.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
          </select></label>
          <button className="sim-button" aria-pressed={controller.muted} onClick={controller.setMuted}>경보음 {controller.muted ? "음소거 해제" : "음소거"}</button>
        </div>}
        {(run?.issue || (!previous && (controller.startError || controller.feedError || (controller.modelUnavailable && !controller.loading)))) && <p role="status" className="sim-cycle-error">
          {run?.issue ?? controller.startError ?? (controller.modelUnavailable ? "저장된 실행과 일치하는 판정 데이터 버전을 불러와야 재개할 수 있습니다." : "판정 데이터 파일을 불러오지 못했습니다.")}</p>}
        {!previous && controller.loading && <p role="status">판정 데이터 불러오는 중</p>}
        {!previous && controller.feedError && <button className="sim-button" onClick={controller.retry}>판정 데이터 다시 불러오기</button>}
        <RoutineInspection run={run} compact retry={!previous && current ? () => controller.retryInspection(current.id) : undefined} />
        <p>즉시점검 {active.filter(requiresMaintenance).length}건 · 예정 점검 {active.filter(event => event.scheduled).length}건 · 작업자 보류 {active.filter(event => event.deferred).length}건</p>
        {!previous && (current?.automaticInspection || active.length > 0) && <button className="sim-button sim-primary" onClick={onAlerts}>알림센터에서 점검 진행</button>}
        <p className="sim-muted">정비 전후는 UCI 안정 실험 조건을 재구성한 가상 운전입니다. 원본 Cycle은 60초 측정 구간이며, 압축 가상 운전에서는 12분을 나타냅니다.</p>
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
            {ranked && <span>{ranked.event.cycle} Cycle 발생 · {ranked.rank}순위 · {ranked.event.deferred ? "작업자 점검 보류" : ranked.event.scheduled ? "정기점검 연계" : "즉시점검"}</span>}
            {state === "normal" && repairCycle && <span>최근 점검 완료 {repairCycle} Cycle</span>}
          </button>;
        })}</div>
      </section>
      {run && <><div className="replay-body">
        <MaintenanceTrend key={run.id} run={run} part={part} />
        <section className="panel sim-panel"><div className="sim-head"><h2>작업자 예방점검</h2>
          {!previous && <button className="sim-button" onClick={onAlerts}>알림센터</button>}</div>
          <MaintenanceQueue controller={controller} run={run} readOnly={!!previous} /></section>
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
