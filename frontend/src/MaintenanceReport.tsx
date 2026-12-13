﻿import { useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router";
import { batchTarget, isPendingRepair, openImmediateAlerts, pendingReports, reportArrivalCycle } from "./maintenance-batch";
import { componentIndicators, formatIndicator, indicators } from "./component-sensors";
import { detailSpecs, monitoringEvidence } from "./component-detail";
import { ModelEvidenceCharts } from "./ModelReference";
import { PfEvidence } from "./PfEvidence";
import { maintenanceConfig, partSensorBaselines, sourceRow } from "./maintenance-dataset";
import { isExperimentalLabelFeed } from "./model-feed-service";
import { equipment, statusText } from "./monitoring";
import { observationHealth } from "./simulation-model-feed";
import { automaticInspection, autoResultLabel, estimateAction, inspectionBlock, inspectionOptions, inspectionStatus, inspectionStockScenario, inspectionWorkSummary, reportEvidence } from "./inspection-report";
import type { CheckResult, InspectionDraft, InspectionEvidence, InspectionReport } from "./inspection-report";
import type { MaintenanceAlert, MaintenanceRun, Observation, Repair } from "./maintenance-simulation";
import { canDeferMaintenance, rankMaintenance, scheduledInspectionLabel } from "./maintenance-simulation";
import { defaultStockScenario, emptyStockScenario, formatKrw, sparePart, spareParts } from "./spare-parts";
import type { StockScenario } from "./spare-parts";
import type { MaintenanceController } from "./use-maintenance";
import { rigId } from "./uci-mapping";

const checkLabels: Record<CheckResult, string> = { normal: "정상", abnormal: "이상", unknown: "미확인" };
const resultLabels: Record<Repair["result"], string> = {
  confirmed: "정상 복구 확인", abnormal: "복구 표본에서 이상 진단",
  unverified: "모델 진단 미확보", unavailable: "일치하는 복구 표본 미확보",
};
const number = (value: number | undefined) => value === undefined ? "미확보" : value.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
const clock = (at: number) => new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
const inspectionNote = (note: string) => note.replace(/^가상 설정 · /, "").replace(/가상\s*/g, "");
type Estimate = ReturnType<typeof estimateAction>;
const componentName = (id: InspectionReport["part"]) => equipment.find(item => item.id === id)?.name ?? id;

/** 다음 정기점검 표기를 화면 전체에서 같은 형식으로 맞춘다: "12일 후 · 98 Cycle". */
export function inspectionWhen(run: MaintenanceRun, cycle = run.nextInspection) {
  if (!Number.isFinite(cycle)) return "미정";
  const perDay = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  const left = Math.max(0, cycle - run.observations.length) / perDay;
  return `${left.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}일 후 · ${cycle.toLocaleString("ko-KR")} Cycle`;
}

/** 모델이 직접 낸 경보인지(그래야 'AI 진단 근거'라고 부를 수 있다). */
export const isModelAlert = (run: MaintenanceRun, alert: MaintenanceAlert) =>
  (alert.origin === "model" || (!alert.origin && !!run.modelVersion)) && !isExperimentalLabelFeed(run.modelVersion);

/** 발주 수량을 '부족분 + 예비'로 풀어 쓴다. 발주 금액이 이번 정비 부품비보다 큰 이유를 바로 보이게 한다. */
function orderBreakdown(item: Estimate["parts"][number]) {
  const unit = item.part.unit;
  if (!item.orderQty) return "";
  const spare = item.orderQty - item.shortage;
  if (item.shortage > 0 && spare > 0) return `발주 ${item.orderQty}${unit} (부족 ${item.shortage} + 예비 ${spare})`;
  if (item.shortage === 0) return `예비 보충 발주 ${item.orderQty}${unit}`;
  return `발주 ${item.orderQty}${unit}`;
}

function FieldInspectionEvidence({ part, sourceId, checklist, checks }: {
  part: InspectionReport["part"];
  sourceId: number;
  checklist: ReturnType<typeof inspectionOptions>["checklist"];
  checks: InspectionDraft["checks"];
}) {
  const source = sourceRow(sourceId);
  const items = checklist.map(check => ({
    check,
    metric: componentIndicators[part].primary.find(id => check.id === `sensor-${id}`),
  }));
  return <>
    <p className="sim-muted">경보 시점 측정값을 정상 표본의 평균 및 5~95백분위 참고 범위와 비교합니다. 범위 밖은 이상 확정이 아닌 참고 신호입니다.</p>
    <div className="ops-table-wrap"><table className="ops-table field-inspection-table" aria-label="항목별 점검 근거">
      <colgroup><col className="field-inspection-item" /><col /><col /><col /><col className="field-inspection-result" /></colgroup>
      <thead><tr><th scope="col">점검 항목</th><th scope="col">현재 측정값</th><th scope="col">정상 기준</th>
        <th scope="col">정상 대비</th><th scope="col">결과</th></tr></thead>
      <tbody className="field-inspection-sensors">{items.map(({ check, metric }) => {
        if (!metric) return null;
        const result = checks[check.id]?.result ?? "unknown";
        const current = source?.features[metric];
        const baseline = partSensorBaselines[part][metric];
        const { name, unit, decimals } = indicators[metric];
        const delta = baseline && current !== undefined && Number.isFinite(current) ? current - baseline.mean : undefined;
        const difference = delta === undefined ? "미산출" : Number(delta.toFixed(decimals)) === 0 ? "변화 없음" :
          `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(decimals)} ${unit === "%" ? "%p" : unit}`;
        const label = result === "unknown" ? checkLabels[result] : result === "normal" ? "범위 안" : "범위 밖";
        return <tr key={check.id}><th scope="row">{name}<small>{metric}</small></th>
          <td>{formatIndicator(metric, current)}</td>
          <td>{baseline ? <>{formatIndicator(metric, baseline.mean)}
            <small>{baseline.min.toFixed(decimals)}–{baseline.max.toFixed(decimals)} {unit}</small></> : "미확보"}</td>
          <td>{difference}</td><td><span className={`field-inspection-badge ${result}`}>{label}</span></td></tr>;
      })}</tbody>
      <tbody className="field-inspection-observations">
        <tr className="field-inspection-group"><th scope="rowgroup">현장 확인</th><td colSpan={4}>점검 근거</td></tr>
        {items.map(({ check, metric }) => {
          if (metric) return null;
          const entry = checks[check.id];
          const result = entry?.result ?? "unknown";
          return <tr key={check.id}><th scope="row">{check.label}</th>
            <td colSpan={3}>{entry ? inspectionNote(entry.note) : "점검 근거 미확보"}</td>
            <td><span className={`field-inspection-badge ${result}`}>{checkLabels[result]}</span></td></tr>;
        })}
      </tbody>
    </table></div>
  </>;
}

function DiagnosticEvidence({ report, evidence, run, alert, controller }: {
  report: InspectionReport; evidence: InspectionEvidence; run: MaintenanceRun; alert: MaintenanceAlert; controller: MaintenanceController;
}) {
  const reading = evidence.frame?.models[report.part];
  const stored = reading?.reference;
  const reference = controller.referenceFor(run, evidence.source, report.part, stored);
  const row = sourceRow(evidence.source);
  const metrics = componentIndicators[report.part];
  const switchPressure = report.part === "valve" && row
    ? monitoringEvidence("valve", row).find(metric => metric.id === "PS1_switch") : undefined;
  const sensorKeys = [...new Set([...metrics.primary, ...metrics.related, ...detailSpecs[report.part].evidence])]
    .filter((metric): metric is keyof typeof indicators => metric !== "PS1_switch");
  const primarySet = new Set<string>(metrics.primary);
  const primary = sensorKeys.filter(metric => primarySet.has(metric));
  const others = sensorKeys.filter(metric => !primarySet.has(metric));
  const contributionOf = (metric: string) => reference?.explanation?.health.contributions.find(item => item.sensor === metric);
  const showContribution = [...primary, ...others].some(metric => contributionOf(metric));
  const sensorRows = (keys: (keyof typeof indicators)[]) => keys.map(metric => {
    const value = row?.features[metric];
    const stats = partSensorBaselines[report.part][metric];
    const outside = stats && value !== undefined && Number.isFinite(value) ? value < stats.min || value > stats.max : undefined;
    const contribution = contributionOf(metric);
    return <tr key={metric} data-outside={outside || undefined}><th scope="row">{indicators[metric].name}<small>{metric}</small></th>
      <td>{formatIndicator(metric, value)}</td><td>{stats ? `${number(stats.min)} ~ ${number(stats.max)} ${indicators[metric].unit}` : "—"}</td>
      <td>{stats && value !== undefined ? `${value - stats.mean > 0 ? "+" : ""}${formatIndicator(metric, value - stats.mean)}` : "—"}</td>
      <td>{outside === undefined ? "—" : outside ? <span className="inspection-flag">범위 밖</span> : "범위 안"}</td>
      {showContribution && <td>{contribution ? number(contribution.value) : "—"}</td>}</tr>;
  });
  const outsideCount = primary.filter(metric => {
    const value = row?.features[metric];
    const stats = partSensorBaselines[report.part][metric];
    return stats && value !== undefined && Number.isFinite(value) && (value < stats.min || value > stats.max);
  }).length;
  const waiting = alert.waitingParts;
  const waitDays = waiting ? Math.max(0, waiting.arrivalCycle - run.observations.length) : 0;
  const origin = waiting
    ? `부품 대기 · 정기점검에서 ${waiting.partIds.map(id => sparePart(id)?.name ?? id).join(", ")} 재고가 없어 발주했습니다. ${waitDays}일 후 입고되면 정비할 수 있고, 그때까지 ${statusText[alert.level]} 상태로 대기합니다.`
    : undefined;
  const basis = isModelAlert(run, alert) ? undefined
    : "판정 기준 · 모델 판정 없이 UCI 실험 상태로 낸 경보입니다. 센서값이 정상 참고 범위 안이어도 실험 상태 기준 판정을 따릅니다.";
  const sensorTable = (keys: (keyof typeof indicators)[], withSwitch: boolean) => <div className="ops-table-wrap"><table className="ops-table inspection-table">
    <thead><tr><th>센서</th><th>알림 시점</th><th>정상 참고 범위(5~95%)</th><th>정상 평균 대비</th><th>참고 범위</th>{showContribution && <th>건강지수 기여</th>}</tr></thead>
    <tbody>{withSwitch && switchPressure?.current !== undefined && <tr><th scope="row">{switchPressure.name}</th>
      <td>{number(switchPressure.current)} bar</td>
      <td>{switchPressure.minimum === undefined ? "—" : `${number(switchPressure.minimum)} ~ ${number(switchPressure.maximum)} bar`}</td>
      <td>{switchPressure.baseline === undefined ? "—" : `${switchPressure.current - switchPressure.baseline > 0 ? "+" : ""}${number(switchPressure.current - switchPressure.baseline)} bar`}</td>
      <td>—</td>{showContribution && <td>—</td>}</tr>}
    {sensorRows(keys)}</tbody>
  </table></div>;
  return <>
    {(origin || basis) && <div className="inspection-callout" role="note">
      {origin && <p>{origin}</p>}
      {basis && <p>{basis}</p>}
    </div>}
    <dl className="inspection-facts">
      <div><dt>최초 경보</dt><dd>{evidence.initialCycle} Cycle<small>UCI 원본 {evidence.initialSource + 1}</small></dd></div>
      {evidence.level === "risk" && <div><dt>위험 근거</dt><dd>{evidence.cycle} Cycle<small>UCI 원본 {evidence.source + 1}</small></dd></div>}
      {reference && <div><dt>LDA 판정</dt><dd>{statusText[reference.predicted]}<small>건강지수 {reference.health.toFixed(2)} / 1.00</small></dd></div>}
      {reading?.score !== undefined && <div><dt>모델 이상 점수</dt><dd>{number(reading.score)}</dd></div>}
    </dl>
    {reference?.evidence && !reference.explanation && <p>{reference.evidence}</p>}
    {reference && <p className="ops-panel-footnote">{stored ? "참고 근거" : "원본 센서값으로 사후 산출"} · 모델 {reference.version}</p>}
    <h3 className="inspection-subhead">주요 센서 <span className="inspection-subhead-count" data-alert={outsideCount > 0 || undefined}>
      {outsideCount > 0 ? `${primary.length}개 중 ${outsideCount}개 참고 범위 밖` : `${primary.length}개 모두 참고 범위 안`}</span></h3>
    <p className="sim-muted inspection-note">{detailSpecs[report.part].evidenceNote}</p>
    <p className="sim-muted inspection-note">참고 범위는 정상 표본의 5~95% 구간이라 정상 운전에서도 센서마다 약 10%는 범위 밖으로 나옵니다. 범위 밖은 이상 확정이 아니라 모델 판정과 함께 보는 참고 신호입니다.</p>
    {sensorTable(primary, true)}
    {others.length > 0 && <details className="maintenance-details">
      <summary>관련 센서 {others.length}개 더 보기</summary>
      {sensorTable(others, false)}
    </details>}
    <ModelEvidenceCharts reference={reference} />
    <details className="maintenance-details inspection-pf">
      <summary>P-F 곡선과 잔여 수명(RUL) 보기</summary>
      <PfEvidence part={report.part} sourceCycle={evidence.source + 1} initialSourceCycle={evidence.initialSource + 1}
        reading={reading} minutesLabel="분" />
    </details>
    <p className="ops-panel-footnote">UCI 실험 데이터 기반 · 실제 설비의 자연 열화와 기능 고장 시점은 검증 범위에 포함되지 않습니다.</p>
  </>;
}

function CostSummary({ estimate }: { estimate: Estimate }) {
  const ordered = estimate.parts.filter(item => item.orderQty > 0);
  const slowest = estimate.available ? undefined
    : estimate.parts.reduce<Estimate["parts"][number] | undefined>((last, item) => !last || item.readyInDays > last.readyInDays ? item : last, undefined);
  return <>
    <p className="inspection-cost-total"><span>이번 정비 부품비<small>{estimate.parts.map(item => `${item.part.name} ${item.qty}${item.part.unit}`).join(" · ")}</small></span>
      <strong>{formatKrw(estimate.estimatedCostKrw)}</strong></p>
    <dl className="inspection-summary-values">
      <div><dt>신규 발주액<small>{ordered.length ? `${ordered.every(item => item.shortage === 0) ? "사용분 보충" : "예비품 포함"} · ${ordered.map(item => `${item.part.name} ${item.orderQty}${item.part.unit}`).join(", ")}` : "발주 없음"}</small></dt>
        <dd>{formatKrw(estimate.estimatedOrderKrw)}</dd></div>
      <div><dt>전체 부품 확보{slowest && <small>가장 늦은 품목 · {slowest.part.name}</small>}</dt>
        <dd>{estimate.available ? "재고로 즉시" : estimate.readyInDays === undefined ? "미확보" : `${number(estimate.readyInDays)}일 후`}</dd></div>
    </dl>
    <details className="maintenance-details"><summary>재고·입고 활용 내역</summary>
      <dl className="inspection-summary-values">
        <div><dt>기존 재고 사용 가치</dt><dd>{formatKrw(estimate.stockValueKrw)}</dd></div>
        <div><dt>입고 예정분 활용 가치</dt><dd>{formatKrw(estimate.inboundValueKrw)}</dd></div>
      </dl>
    </details>
    <p className="ops-panel-footnote">공임·소모품비 별도 산정</p>
  </>;
}

function PartsTable({ parts, complete = true }: { parts: Estimate["parts"]; complete?: boolean }) {
  if (!complete) return <p>필요 부품의 재고·납기 미확보</p>;
  if (!parts.length) return <p>필요 부품 없음 · 예비품 준비 불필요</p>;
  return <div className="ops-table-wrap"><table className="ops-table inspection-table inspection-parts">
    <thead><tr><th>부품 · 구매 단가</th><th>필요</th><th>확보 현황</th><th>납기</th><th>준비 방법</th></tr></thead>
    <tbody>{parts.map(item => <tr key={item.part.partId} data-short={item.shortage > 0 || undefined}>
      <th scope="row">{item.part.name}<small title={item.part.price.basis}>{item.part.partNo} · {formatKrw(item.part.unitPriceKrw)} / {item.part.unit}{item.part.price.assumed && " (가정)"}
        {item.part.price.source && <> · <a className="text-link" href={item.part.price.source} target="_blank" rel="noreferrer">가격 근거</a></>}</small></th>
      <td>{item.qty}{item.part.unit}</td>
      <td>재고 {item.part.stock.available}{item.part.stock.reserved > 0 && ` · 예약 ${item.part.stock.reserved}`}{item.arriving > 0 && ` · 점검 전 입고 ${item.arriving}`}
        <small>{item.shortage > 0 ? <span className="inspection-flag" data-tone="risk">부족 {item.shortage}{item.part.unit}</span> : "필요 수량 확보"}</small></td>
      <td>{item.part.leadTimeDays}일
        {item.shortage > 0 && <small>{item.orderSlackDays < 0
          ? <span className="inspection-flag" data-tone="risk">다음 정기점검보다 {number(-item.orderSlackDays)}일 늦음</span>
          : `다음 정기점검 ${number(item.orderSlackDays)}일 전 도착`}</small>}</td>
      <td>{spareParts.methodLabels[item.method]}
        {item.orderQty > 0 && <small>{orderBreakdown(item)}</small>}
        {item.inboundUsed > 0 && <small>입고분 {item.inboundUsed}{item.part.unit} 사용</small>}</td>
    </tr>)}</tbody>
  </table></div>;
}

/** 4단계용 요약: 정비를 지금 끝낼 수 있는지만 품목별로 보여 준다. 상세 표는 3단계에 한 번만 둔다. */
function PartsReadiness({ parts, complete = true }: { parts: Estimate["parts"]; complete?: boolean }) {
  if (!complete) return <p>필요 부품의 재고·납기 미확보</p>;
  if (!parts.length) return null;
  return <ul className="inspection-readiness" aria-label="부품 준비 현황">{parts.map(item => {
    const ready = item.onHand >= item.qty;
    return <li key={item.part.partId} data-ready={ready}>
      <span>{item.part.name} {item.qty}{item.part.unit}</span>
      <strong>{ready ? "재고 확보" : item.shortage > 0 ? `부족 ${item.shortage}${item.part.unit} · 납기 ${item.part.leadTimeDays}일`
        : `입고 대기 · ${number(item.readyInDays)}일 후`}</strong>
    </li>;
  })}</ul>;
}

function RecoveryHistory({ report, run }: { report: InspectionReport; run: MaintenanceRun }) {
  const values = (frame?: Observation) => {
    const reading = frame?.models[report.part];
    return [reading?.reference?.predicted ? statusText[reading.reference.predicted] : "미확보",
      number(observationHealth(reading)), number(reading?.score)];
  };
  return <>{report.submissions.map(entry => <details open={entry === report.submissions.at(-1)} className="maintenance-details inspection-record" key={entry.id}>
    <summary>{entry.action.name} · 사용 부품비 {formatKrw(entry.estimatedCostKrw)} · {clock(entry.at)}</summary>
    <p>점검 기록 {inspectionNote(entry.draft.technician).replace(/^자동 점검$/, "시스템 점검")} · 시뮬레이션 {entry.evidence.cycle} / UCI {entry.evidence.source + 1} Cycle · {statusText[entry.evidence.level]}</p>
    <p>확인 증상 {inspectionNote(entry.draft.symptoms)} · 원인 {inspectionNote(entry.draft.cause || "원인 미확정")}</p>
    {entry.draft.recommendation && <p>점검 권고 · {inspectionNote(entry.draft.recommendation)}</p>}
    <p>선택 사유 {inspectionNote(entry.draft.reason)} · 수행 결과 {entry.draft.performed}</p>
    {entry.draft.notes && <p>메모 {entry.draft.notes}</p>}
    <ul>{entry.checklist
      .filter(check => entry.draft.checks[check.id]?.result !== undefined)
      .map(check => <li key={check.id}>{check.label} · {checkLabels[entry.draft.checks[check.id].result]}
        {entry.draft.checks[check.id].note && ` · ${inspectionNote(entry.draft.checks[check.id].note)}`}</li>)}</ul>
    <PartsTable parts={entry.parts} />
    <p>신규 발주 계획 {formatKrw(entry.estimatedOrderKrw)} · 공임·소모품비 별도 산정</p>
    {entry.parts.some(item => item.part.prestockRecommended) && <p>{spareParts.messages.replenish}</p>}
    <ol>{entry.verificationIndices.map(index => {
      const repair = run.repairs[index];
      if (!repair || repair.alertId !== report.alertId) return <li key={index}>복구 결과 대기</li>;
      const before = values(repair.before);
      const after = values(repair.after);
      return <li key={index}>{resultLabels[repair.result]} · 시뮬레이션 {repair.before.cycle} Cycle
        <div className="ops-table-wrap"><table className="ops-table inspection-table">
          <thead><tr><th>지표</th><th>정비 전</th><th>복구 검증 후</th></tr></thead>
          <tbody>{["LDA 판정", "건강지수", "이상 점수"].map((label, i) =>
            <tr key={label}><th scope="row">{label}</th><td>{before[i]}</td><td>{after[i]}</td></tr>)}
          {componentIndicators[report.part].primary.map(metric =>
            <tr key={metric}><th scope="row">{metric}</th><td>{formatIndicator(metric, sourceRow(repair.before.source)?.features[metric])}</td>
              <td>{formatIndicator(metric, sourceRow(repair.after?.source)?.features[metric])}</td></tr>)}</tbody>
        </table></div>
      </li>;
    })}</ol>
  </details>)}</>;
}

export function InspectionHistory({ run, finishedOnly = false }: { run: MaintenanceRun; finishedOnly?: boolean }) {
  const reports = (run.inspectionReports ?? []).filter(report => !finishedOnly ||
    run.alerts.some(alert => alert.id === report.alertId && alert.resolvedAt !== undefined));
  if (!reports.length) return null;
  return <section aria-label="점검 리포트 이력">
    {reports.map(report => <details className="maintenance-details" key={report.id}>
      <summary>{componentName(report.part)} 점검 리포트 · {inspectionStatus(run, report)}</summary>
      {report.submissions.length ? <RecoveryHistory report={report} run={run} /> :
        <p>미확정 리포트 · {report.draft.symptoms || "확인 증상 미입력"}{report.draft.performed && ` · ${report.draft.performed}`}</p>}
      <Link className="text-link" to={`/alerts?run=${encodeURIComponent(run.id)}&inspection=${encodeURIComponent(report.id)}`}>
        전체 점검 리포트 보기
      </Link>
    </details>)}
  </section>;
}

/**
 * 예방정비 점검 리포트 화면(알림 한 건). 한 화면에 ① 진단 근거(LDA 판정·센서) ② 현장 점검 ③ 조치·부품·비용
 * ④ 복구 확인을 차례로 보인다. historical이면 지난 기록 열람(버튼 없음).
 */
export function MaintenanceReport({ run, alert, report, controller, historical = false }: {
  run: MaintenanceRun; alert: MaintenanceAlert; report: InspectionReport; controller: MaintenanceController; historical?: boolean;
}) {
  const topic = useRef<HTMLHeadingElement>(null);
  const locked = historical || alert.resolvedAt !== undefined || run.status === "STOPPED" || run.status === "COMPLETED";
  const draft = locked ? report.draft : { ...report.draft, ...automaticInspection(run, alert) };
  const status = inspectionStatus(run, { ...report, draft });
  const verifying = run.verifying === alert.id;
  const evidence = reportEvidence(run, alert, report.evidence.rank);
  const options = inspectionOptions(run, alert);
  const selected = options.actions.find(item => item.id === draft.actionId);
  const scheduled = selected?.id === "scheduled";
  const currentRank = !locked && rankMaintenance(run).find(item => item.event.id === alert.id)?.rank;
  const recommended = options.actions.find(item => item.id === draft.recommendedActionId);
  const scenario = inspectionStockScenario(run);
  const estimate = selected && estimateAction(run, selected, scenario);
  const orderNow = estimate?.complete ? estimate.parts.filter(item => item.onHand < item.qty && item.orderQty > 0) : [];
  const replenish = estimate?.available ? estimate.parts.filter(item => item.orderQty > 0) : [];
  const recommendedQuote = recommended && recommended.id !== "review" && recommended.id !== "scheduled" && estimateAction(run, recommended, scenario);
  const block = inspectionBlock(run, alert, { ...report, draft });
  const execution = selected && estimate && inspectionWorkSummary(alert.part, selected, estimate);
  const lastSubmission = report.submissions.at(-1);
  const latestWork = lastSubmission?.action.id === selected?.id ? lastSubmission : undefined;
  const verifyMetrics = componentIndicators[alert.part].primary.map(metric => indicators[metric].name).join(" · ");
  const waitingNames = alert.waitingParts?.partIds.map(id => sparePart(id)?.name ?? id).join(", ");
  const stockNote = scenario === defaultStockScenario ? "초기 재고 · 모든 품목 1개 또는 1세트씩 보유"
    : scenario === emptyStockScenario ? "초기 재고 · 모든 품목 0개" : "저장된 실행의 기존 재고와 발주 내역 기준";
  const cannotComplete = verifying || !!block || controller.modelUnavailable;
  const patch = (value: Partial<InspectionDraft>) => controller.updateInspection(run.id, report.id, value);
  const submit = (retry = false) => controller.confirmInspection(run.id, report.id, retry);
  // 한 화면 점검(사용자 요청): 진단·현장·조치·복구를 한 번에 보이므로, 화면을 연 것이 곧 현재 경보 근거 확인이다.
  // 발주·정비 완료 조건(reviewedCycle/Level)과 상태 문구(step)를 열 때 맞춘다.
  useEffect(() => {
    if (locked) return;
    if (report.draft.reviewedCycle !== evidence.cycle || report.draft.reviewedLevel !== evidence.level || report.draft.step !== 3)
      patch({ step: 3, reviewedCycle: evidence.cycle, reviewedLevel: evidence.level });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, evidence.cycle, evidence.level, report.draft.step]);
  const modelOrigin = isModelAlert(run, alert);
  const fieldChecks = options.checklist.filter(check => !componentIndicators[alert.part].primary.some(id => check.id === `sensor-${id}`));
  const abnormalChecks = fieldChecks.filter(check => draft.checks[check.id]?.result === "abnormal").length;
  // 정기점검이 정비한 알림도 정비·복구 확인을 마친 것으로 본다(사용자 요청).
  const autoDone = report.autoResult?.kind === "completed" && alert.resolvedAt !== undefined ? report.autoResult : undefined;
  const repaired = status === "정상 복구" || Boolean(autoDone);
  // 판정을 저장하기 전에 처리된 기록은 정비 다음 사이클 관측값으로 대신 보여 준다(그 사이클부터 정비된 상태로 운전).
  const nextFrame = autoDone && !autoDone.recovery ? run.observations[autoDone.cycle] : undefined;
  const nextReading = nextFrame?.models[alert.part];
  const autoRecovery = autoDone?.recovery ?? (nextFrame && { repairCycle: autoDone!.cycle, source: nextFrame.source,
    fallbackCycle: nextFrame.cycle, predicted: nextReading?.reference?.predicted ?? nextReading?.predicted,
    health: nextReading?.reference?.health ?? nextReading?.health });
  const partsReady = !selected || !selected.parts.length || Boolean(estimate?.available);
  const perDay = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  const sinceAlert = Math.max(0, (run.observations.length - evidence.initialCycle) / perDay);
  const timeline = [
    { label: "경보 발생", note: `${evidence.initialCycle.toLocaleString("ko-KR")} Cycle · ${number(sinceAlert)}일 전`, state: "done" },
    { label: "현장 점검", note: fieldChecks.length ? `이상 ${abnormalChecks} / ${fieldChecks.length}항목` : "점검 항목 없음", state: "done" },
    { label: "부품 확보", note: scheduled ? "정기점검 연계" : partsReady ? "확보 완료" : estimate?.readyInDays === undefined ? "납기 미확보" : `${number(estimate.readyInDays)}일 후 입고`,
      state: partsReady ? "done" : "now" },
    { label: "정비·복구 확인", note: repaired ? "정상 복구" : scheduled ? "정기점검에서 처리" : status,
      state: repaired ? "done" : partsReady ? "now" : "todo" },
  ];
  // 결론 줄 운전 유지 링: 안전 여유(일)를 다음 정기점검까지 남은 일수에 견줘 채운다. 여유가 없으면 '정비 필요'.
  const safetyDays = evidence.safetyMarginMinutes === undefined ? undefined : evidence.safetyMarginMinutes / 1440;
  const inspectionDays = evidence.nextInspection === undefined ? undefined : Math.max(1, (evidence.nextInspection - run.observations.length) / perDay);
  const keepFill = safetyDays === undefined ? (inspectionDays === undefined ? 0 : 100) : Math.round(Math.min(1, Math.max(0, safetyDays / (inspectionDays ?? Math.max(safetyDays, 1)))) * 100);
  const keepLabel = repaired ? "정상 복구" : safetyDays !== undefined && safetyDays <= 0 ? "정비 필요" : "운전 가능";
  // 정비 대기 묶음(사용자 요청): 발주로 입고가 잡힌 알림은 완료를 누를 수 있고, 다른 즉시점검 알림이 남아 있으면 '정비 대기'로 묶는다.
  const navigate = useNavigate();
  const batch = run.batchRepair;
  const batching = Boolean(batch && batch.stoppedAt === undefined);
  const pending = isPendingRepair(run, alert.id);
  const othersOpen = openImmediateAlerts(run, alert.id).length;
  const otherPending = pendingReports(run).filter(item => item.id !== report.id).length;
  const waitOnly = block === "현재 재고로 부품을 확보할 수 없습니다. 입고 후 정비를 진행하세요.";
  const arrival = !locked && !scheduled && selected && selected.id !== "review" && (waitOnly || (!block && otherPending > 0))
    ? reportArrivalCycle(run, report) : undefined;
  const batchMode = arrival !== undefined && (waitOnly || otherPending > 0);
  const plan = batchMode && !othersOpen ? batchTarget(run, report) : undefined;
  const arrivalDays = arrival === undefined ? undefined : Math.max(0, arrival - run.observations.length) / perDay;
  // 경고 기준은 결론 줄에 보이는 '위험 진입 RUL 하한'과 같은 값을 쓴다(안전 여유는 정비 소요를 뺀 값이라 더 짧다).
  const rulDays = evidence.decisionRulLowerMinutes === undefined ? undefined : evidence.decisionRulLowerMinutes / 1440;
  const lateWarning = arrivalDays !== undefined && rulDays !== undefined && arrivalDays > rulDays
    ? `입고(${number(arrivalDays)}일 후)가 위험 진입 예상(RUL 하한 ${number(Math.max(0, rulDays))}일)보다 늦습니다. 대기 중 위험 단계에 들어갈 수 있습니다.`
    : arrivalDays !== undefined && safetyDays !== undefined && arrivalDays > safetyDays
      ? `입고(${number(arrivalDays)}일 후)가 안전 여유(${number(Math.max(0, safetyDays))}일)보다 늦습니다. 정비 여유가 부족할 수 있습니다.` : undefined;
  // 정비 보류(사용자 요청: 알림 카드에서 리포트 안으로 옮김). 정기점검 연계 주의 알림에서만 가능.
  const deferDialog = useRef<HTMLDialogElement>(null);
  const canDefer = !historical && alert.scheduled && canDeferMaintenance(run, alert);
  const defer = () => { controller.defer(run.id, alert.id); navigate(`/alerts#${alert.id}`); };
  const hold = () => { controller.holdRepair(run.id, report.id); navigate(`/alerts#${alert.id}`); };
  const runBatch = () => controller.startBatchRepair(run.id, report.id);
  const dockState = locked ? status : verifying ? "복구 확인 중" : batching ? "정비 대기 빠른 진행 중" : pending ? "정비 대기"
    : scheduled ? scheduledInspectionLabel
    : latestWork ? status : selected?.id === "review" ? "추가 점검 필요" : batchMode ? (othersOpen ? "다른 알림 처리 후 정비" : "입고 후 일괄 정비")
    : estimate && !estimate.available ? "부품 확보 대기"
    : block ? "정비 조건 확인 필요" : "정비 실행 대기";
  const dockNote = locked ? undefined : batching ? `${batch!.target.toLocaleString("ko-KR")} Cycle 입고까지 진행 중`
    : scheduled ? `다음 정기점검 · ${inspectionWhen(run)}`
    : batchMode ? othersOpen ? `즉시점검 알림 ${othersOpen}건이 남아 있습니다. 정비 대기 후 다른 알림을 처리하세요.`
      : `${plan ? `${plan.target.toLocaleString("ko-KR")} Cycle` : "입고 사이클"}까지 빠른 진행 후 ${plan?.count ?? 1}건을 함께 정비합니다${plan?.capped ? " (실행 끝에 맞춤)" : ""}.`
    : block ?? (controller.modelUnavailable ? "기록과 일치하는 모델 피드를 불러온 뒤 복구를 확인할 수 있습니다." : "정비를 마쳤다면 복구를 확인하세요.");
  return <div className="page-content sim-console inspection-onepage">
    <header className="inspection-onepage-head">
      <Link className="text-link" to={historical ? "/" : `/alerts#${alert.id}`}>{historical ? "← 실행 이력" : "← 알림센터"}</Link>
      <h2 className="inspection-title" ref={topic} tabIndex={-1}>{componentName(alert.part)}
        <span className={`ops-status ${alert.level}`}>{statusText[alert.level]}</span></h2>
      <p>{rigId}{currentRank || evidence.rank ? ` · 점검 ${currentRank || evidence.rank}순위` : ""} · {evidence.cycle.toLocaleString("ko-KR")} Cycle 경보</p>
      <ol className="inspection-timeline" aria-label="점검 진행 상황">{timeline.map((item, index) =>
        <li key={item.label} data-state={item.state} aria-current={item.state === "now" ? "step" : undefined}>
          <span className="inspection-timeline-dot">{item.state === "done" ? "✓" : index + 1}</span>
          <span><b>{item.label}</b><small>{item.note}</small></span>
        </li>)}</ol>
    </header>
    {options.lowConfidence && <p className="inspection-callout">{spareParts.messages.lowConfidence}</p>}
    {options.held && <p className="inspection-callout" role="status">{spareParts.messages.heldByCoolerRisk}</p>}
    {!locked && evidence.level !== report.evidence.level && <p className="inspection-callout" role="status">경보가 위험으로 승격됐습니다. 기존 입력은 보존됩니다. 위험 근거와 조치 조건을 다시 확인하세요.</p>}

    <section className="inspection-verdict-row" aria-label="점검 결론">
      <div className="panel ops-panel inspection-decision" data-level={alert.level}>
        <span className="inspection-kicker">{locked ? "저장된 조치" : selected ? "권장 조치 · 확정" : "권장 조치"}</span>
        <h3>{(selected ?? recommended)?.name ?? "조치 미정"}</h3>
        <p title={selected && selected.id !== "review" && selected.id !== "scheduled" ? `작업 · ${selected.work}` : undefined}>{draft.reason || draft.recommendation}</p>
      </div>
      <dl className="panel ops-panel inspection-kpis">
        <div><dt>현장 이상</dt><dd>{abnormalChecks}건<small> / {fieldChecks.length}건</small></dd>
          <small>{fieldChecks.find(check => draft.checks[check.id]?.result === "abnormal")?.label.replace(/\s*(여부\s*)?확인$/, "") ?? "이상 항목 없음"}</small></div>
        <div><dt>운전 가능</dt><dd data-level={alert.level}>{safetyDays !== undefined ? `${number(safetyDays)}일` : inspectionDays !== undefined ? `${number(inspectionDays)}일` : "미확보"}</dd>
          <small>{safetyDays !== undefined ? "안전 여유 기준" : "다음 정기점검까지"}</small></div>
        <div><dt>부품 확보</dt><dd>{scheduled || !selected?.parts.length ? "필요 없음" : estimate?.available ? "즉시" : estimate?.readyInDays === undefined ? "미확보" : `${number(estimate.readyInDays)}일 후`}</dd>
          <small>{selected?.parts.length ? estimate?.available ? "재고로 확보" : "발주 필요" : "부품 없이 진행"}</small></div>
        <div><dt>이번 정비 부품비</dt><dd>{locked && report.submissions.length ? formatKrw(report.submissions.at(-1)?.estimatedCostKrw)
          : estimate && !scheduled && selected?.id !== "review" ? formatKrw(estimate.estimatedCostKrw) : "0원"}</dd>
          <small>{estimate?.estimatedOrderKrw ? `신규 발주 ${formatKrw(estimate.estimatedOrderKrw)}` : "신규 발주 없음"}</small></div>
      </dl>
      <section className="panel ops-panel inspection-keep" aria-label="운전 유지 판단" title={evidence.decision || undefined}>
        <span className="inspection-ring" data-level={alert.level} style={{ "--fill": `${keepFill}%` } as React.CSSProperties}>
          <span>{keepLabel}</span></span>
        <dl className="inspection-summary-values">
          {evidence.safetyMarginMinutes !== undefined && <div><dt>안전 여유</dt><dd>{number(evidence.safetyMarginMinutes / 1440)}일</dd></div>}
          {evidence.decisionRulLowerMinutes !== undefined && <div><dt>위험 진입 RUL 하한</dt><dd>{number(evidence.decisionRulLowerMinutes / 1440)}일</dd></div>}
          {evidence.nextInspection !== undefined && <div><dt>다음 정기점검</dt><dd>{locked ? `${evidence.nextInspection.toLocaleString("ko-KR")} Cycle` : inspectionWhen(run, evidence.nextInspection).split(" · ")[0]}</dd></div>}
          {waitingNames && !locked && <div><dt>입고 대기</dt><dd>{waitingNames}</dd></div>}
        </dl>
      </section>
    </section>

    <div className="inspection-onepage-grid">
      <section className="panel ops-panel" aria-labelledby="inspection-diagnosis">
        <div className="ops-panel-heading"><h2 id="inspection-diagnosis">{modelOrigin ? "AI 진단 근거" : "진단 근거"}</h2></div>
        <SensorOverview run={run} report={report} evidence={locked ? report.submissions.at(-1)?.evidence ?? report.evidence : evidence} controller={controller} />
        <details className="maintenance-details"><summary>센서 표 · 기여도 · P-F 곡선과 RUL 자세히</summary>
          <DiagnosticEvidence report={report} evidence={locked ? report.submissions.at(-1)?.evidence ?? report.evidence : evidence}
            run={run} alert={alert} controller={controller} />
        </details>
      </section>

      <section className="panel ops-panel" aria-labelledby="inspection-field">
        <div className="ops-panel-heading"><h2 id="inspection-field">현장 점검 결과 <small>시연용</small></h2></div>
        <ul className="inspection-checks">{fieldChecks.map(check => {
          const entry = draft.checks[check.id];
          const result = entry?.result ?? "unknown";
          return <li key={check.id} data-result={result}>
            <span><b>{check.label}</b><span className={`field-inspection-badge ${result}`}>{checkLabels[result]}</span></span>
            <small>{entry ? inspectionNote(entry.note) : "점검 근거 미확보"}</small>
          </li>;
        })}</ul>
        <details className="maintenance-details"><summary>측정값 포함 항목별 점검 근거</summary>
          <FieldInspectionEvidence part={alert.part} sourceId={evidence.source} checklist={options.checklist} checks={draft.checks} />
        </details>
      </section>

      <section className="panel ops-panel" aria-labelledby="inspection-action">
        <div className="ops-panel-heading"><h2 id="inspection-action">정비 조치 · 부품 · 비용</h2></div>
        <fieldset disabled={verifying || locked}>
          {scheduled ? <p className="inspection-compact-note">부품 사용·발주 없음 · 다음 정기점검 {inspectionWhen(run).split(" · ")[0]}에 처리</p>
            : selected && estimate && selected.id !== "review" ? <>
              {selected.parts.length > 0 && estimate.complete ? <ul className="inspection-part-list" aria-label="부품 준비 현황">{estimate.parts.map(item => {
                const ready = item.onHand >= item.qty;
                const lead = Math.max(item.part.leadTimeDays, 1);
                const progress = ready ? 100 : Math.round(Math.min(1, Math.max(0, 1 - item.readyInDays / lead)) * 100);
                return <li key={item.part.partId} data-ready={ready} data-short={!ready && item.shortage > 0 || undefined}>
                  <span className="inspection-part-name">{item.part.name}<small>{item.qty}{item.part.unit}</small></span>
                  <span className="inspection-part-chip">{ready ? "재고 확보" : item.shortage > 0 ? `부족 ${item.shortage}${item.part.unit} · 납기 ${item.part.leadTimeDays}일`
                    : `입고 ${number(item.readyInDays)}일 후`}</span>
                  <span className="inspection-part-bar" role="img" aria-label={`확보 진행 ${progress}%`}><i style={{ width: `${progress}%` }} /></span>
                </li>;
              })}</ul> : selected.parts.length > 0 && <p className="inspection-compact-note">필요 부품의 재고·납기 미확보</p>}
              <div className="inspection-cost-grid">
                <p><span>이번 정비 부품비</span><strong>{formatKrw(estimate.estimatedCostKrw)}</strong></p>
                <p><span>신규 발주</span><b>{formatKrw(estimate.estimatedOrderKrw)}</b></p>
                <p><span>전체 확보</span><b>{!selected.parts.length || estimate.available ? "즉시" : estimate.readyInDays === undefined ? "미확보" : `${number(estimate.readyInDays)}일 후`}</b></p>
              </div>
              {orderNow.length > 0 && !locked && <p className="inspection-compact-note" data-tone="wait">이상 부품 중 미발주분 있음 · 다음 사이클에 자동 발주</p>}
            </> : <p className="inspection-compact-note">추가 점검이 필요해 비용을 산정하지 않았습니다.</p>}
          {(options.actions.some(action => action.parts.length > 0) || Boolean(estimate && selected?.parts.length)) && <details className="maintenance-details">
            <summary>재고 기준 · 조치별 비용 비교</summary>
            {estimate && selected && selected.parts.length > 0 && <>
              <dl className="inspection-summary-values">
                <div><dt>기존 재고 사용 가치</dt><dd>{formatKrw(estimate.stockValueKrw)}</dd></div>
                <div><dt>입고 예정분 활용 가치</dt><dd>{formatKrw(estimate.inboundValueKrw)}</dd></div>
              </dl>
              <p className="sim-muted inspection-note">다음 정기점검 {estimate.days.fallback ? `${number(estimate.days.days)}일 후 (기본 설정값)` : inspectionWhen(run)} · {stockNote} · 공임·소모품비 별도</p>
              {estimate.parts.some(item => item.part.prestockRecommended) && <p className="sim-muted inspection-note">{spareParts.messages.prestock}</p>}
            </>}
            {options.actions.some(action => action.parts.length > 0) && <div className="ops-table-wrap"><table className="ops-table inspection-table">
              <thead><tr><th>비교 조치</th><th>이번 정비 부품비</th><th>신규 발주액 (예비 포함)</th><th>전체 부품 확보</th><th>적용 기준</th></tr></thead>
              <tbody>{options.actions.filter(action => action.id !== "review").map(action => {
                const quote = estimateAction(run, action, scenario);
                return <tr key={action.id} data-selected={selected?.id === action.id || undefined}><th scope="row">{action.name}</th><td>{formatKrw(quote.estimatedCostKrw)}</td>
                  <td>{formatKrw(quote.estimatedOrderKrw)}</td><td>{quote.readyInDays === undefined ? "미확보" : quote.readyInDays === 0 ? "즉시" : `${number(quote.readyInDays)}일 후`}</td>
                  <td>{selected?.id === action.id ? <span className="inspection-flag" data-tone="info">확정</span> : action.condition}</td></tr>;
              })}</tbody>
            </table></div>}
            {selected && selected.parts.length > 0 && <>
              <p className="sim-muted inspection-note">재고 정책별 비교(참고) · 시드 {run.seed} · 부품 대기 설비 정지시간 미모델링</p>
              <div className="ops-table-wrap"><table className="ops-table inspection-table">
                <thead><tr><th>재고 정책</th><th>부족 수량</th><th>전체 부품 확보</th><th>신규 발주액</th><th>이번 정비 부품비</th></tr></thead>
                <tbody>{spareParts.scenarios.map(item => {
                  const comparison = estimateAction(run, selected, item.id as StockScenario);
                  return <tr key={item.id}><th scope="row">{item.name}</th><td>{comparison.complete ? comparison.parts.reduce((qty, part) => qty + part.shortage, 0) : "미확보"}</td>
                    <td>{comparison.readyInDays === undefined ? "미확보" : comparison.readyInDays === 0 ? "즉시" : `${number(comparison.readyInDays)}일 후`}</td><td>{formatKrw(comparison.estimatedOrderKrw)}</td><td>{formatKrw(comparison.estimatedCostKrw)}</td></tr>;
                })}</tbody>
              </table></div>
            </>}
          </details>}
        </fieldset>

        {!scheduled && selected?.id !== "review" && <section className="inspection-recovery" aria-label="정비 수행·복구 확인">
          <h3 className="inspection-subhead">정비 수행 · 복구 확인</h3>
          <ol className="inspection-flow">
            <li data-state={partsReady ? "done" : "now"}><span>{partsReady ? "✓" : "1"}</span>부품 확보</li>
            <li data-state={latestWork || repaired ? "done" : partsReady ? "now" : "todo"}><span>{latestWork || repaired ? "✓" : "2"}</span>정비 수행</li>
            <li data-state={repaired ? "done" : latestWork ? "now" : "todo"}><span>{repaired ? "✓" : "3"}</span>복구 확인</li>
          </ol>
          <p className="inspection-compact-note" title={latestWork?.draft.performed ?? execution?.performed}>
            {latestWork ? `수행 · ${clock(latestWork.at)}` : `작업 · ${selected?.work ?? "작업 기록 없음"}`}</p>
          <div className="inspection-metric-chips" aria-label="복구 확인 지표">
            {componentIndicators[alert.part].primary.map(metric => <span key={metric}>{indicators[metric].name}</span>)}
            <span>구성품 판정</span>
          </div>
          {replenish.length > 0 && !locked && <p className="sim-muted inspection-note">완료 시 {replenish.map(item =>
            `${item.part.name} ${item.orderQty}${item.part.unit}`).join(", ")} 보충 발주</p>}
          {run.issue && !locked && <p className="sim-cycle-error" role="alert">{run.issue}</p>}
        </section>}
        {report.submissions.length > 0 && <RecoveryHistory report={report} run={run} />}
        {report.orders && report.orders.length > 0 && <section aria-label="부품 발주 내역">
          <h3 className="inspection-subhead">발주 내역</h3>
          <ul className="inspection-readiness">{report.orders.map(item => <li key={item.id} data-ready={run.observations.length >= item.arrivalCycle}>
            <span>{item.name} {item.qty}{item.unit} · {formatKrw(item.costKrw)}</span>
            <strong>{run.observations.length >= item.arrivalCycle ? "입고 완료" : `입고 예정 · ${inspectionWhen(run, item.arrivalCycle)}`}</strong>
          </li>)}</ul>
        </section>}
        {autoDone && <div className="inspection-callout inspection-auto-done" role="note">
          <b>{autoResultLabel(autoDone.trigger)} · 복구 확인 완료</b>
          <p>{autoDone.cycle.toLocaleString("ko-KR")} Cycle {autoResultLabel(autoDone.trigger)} 처리{autoDone.recovery && autoDone.recovery.repairCycle !== autoDone.cycle
            ? ` · ${autoDone.recovery.repairCycle.toLocaleString("ko-KR")} Cycle 부품 입고 후 정비` : ""}</p>
          {autoRecovery ? <p>복구 확인{"fallbackCycle" in autoRecovery ? ` (${autoRecovery.fallbackCycle.toLocaleString("ko-KR")} Cycle 운전 기준)` : ""} · 모델 판정 <b>{autoRecovery.predicted ? statusText[autoRecovery.predicted as keyof typeof statusText] ?? autoRecovery.predicted : "미확보"}</b>
            {autoRecovery.health !== undefined && ` · 건강지수 ${autoRecovery.health.toFixed(2)}`}</p>
            : <p>정비 이후 운전 기록이 아직 없어 복구 판정을 표시할 수 없습니다.</p>}
          {autoDone.note && <p>{autoDone.note}</p>}
        </div>}
        {locked && !autoDone && !report.submissions.length && <div className="inspection-callout" role="note">
          <b>{report.evidence.scheduled || alert.scheduled ? scheduledInspectionLabel : "수동 정비 확정 기록 없음"}</b>
          <p>{report.evidence.scheduled || alert.scheduled
            ? `정기점검 ${(report.evidence.nextInspection ?? run.nextInspection).toLocaleString("ko-KR")} Cycle에서 처리`
            : alert.resolvedAt !== undefined ? "수동 정비를 확정하기 전에 정기점검 등으로 알림이 해소됐습니다." : inspectionNote(draft.symptoms || "확인 증상 미입력")}</p>
        </div>}
      </section>
    </div>

    <footer className="inspection-dock" aria-label="점검 실행">
      <p className="inspection-dock-state"><span className="inspection-state" data-tone={!locked && !latestWork && (block || (estimate && !estimate.available)) ? "wait" : undefined}>{dockState}</span>
        {dockNote && <span>{dockNote}</span>}{!locked && lateWarning && <span className="inspection-dock-warn" role="alert">{lateWarning}</span>}</p>
      {locked ? <Link className="sim-button sim-primary maintenance-link" to="/" onClick={() => controller.select("")}>운전 제어</Link> : <>
        <Link className="sim-button maintenance-link" to={`/alerts#${alert.id}`}>임시 저장하고 나가기</Link>
        {canDefer && <button type="button" className="sim-button" disabled={verifying || batching}
          onClick={() => deferDialog.current?.showModal()}>정비 보류</button>}
        {!scheduled && <>
          {status === "복구 실패" && <button type="button" className="sim-button" disabled={verifying || controller.modelUnavailable}
            onClick={() => submit(true)}>기존 조치 복구 확인 재시도</button>}
          {pending && !batching && <button type="button" className="sim-button" onClick={() => controller.releaseHold(run.id, report.id)}>정비 대기 해제</button>}
          {batchMode ? othersOpen
            ? <button type="button" className="sim-button sim-primary" disabled={verifying || batching || pending} onClick={hold}>{pending ? "정비 대기 중" : "정비 대기"}</button>
            : <button type="button" className="sim-button sim-primary" disabled={verifying || batching || controller.modelUnavailable || !plan}
              onClick={runBatch}>{batching ? "빠른 진행 중" : "정비 완료 및 복구 확인"}</button>
          : <button type="button" className={`sim-button${cannotComplete ? "" : " sim-primary"}`} disabled={cannotComplete || batching}
            onClick={() => submit()}>{verifying ? "복구 확인 중" : "정비 완료 및 복구 확인"}</button>}
        </>}
      </>}
    </footer>
    {canDefer && <dialog ref={deferDialog} className="maintenance-defer-dialog" aria-label="정비 보류 확인">
      <h3>정비를 보류하시겠습니까?</h3>
      <p>현재 이상 상태를 해소하지 않고 선택한 배속으로 가상 운전을 계속합니다. 구성품 상태가 악화되면 긴급경보가 발생합니다.</p>
      <p>본 기능은 시뮬레이션 전용이며 실제 설비의 운전 안전성을 보장하지 않습니다.</p>
      <form method="dialog" className="sim-actions">
        <button className="sim-button" value="cancel" autoFocus>취소</button>
        <button className="sim-button sim-primary" value="defer" onClick={defer}>보류 후 가상 운전</button>
      </form>
    </dialog>}
  </div>;
}

/** 한 화면 점검의 진단 요약: LDA 판정·건강지수와 주요 센서를 정상 참고 범위 막대로 보인다(상세 표는 접힘 영역). */
function SensorOverview({ run, report, evidence, controller }: {
  run: MaintenanceRun; report: InspectionReport; evidence: InspectionEvidence; controller: MaintenanceController;
}) {
  const reading = evidence.frame?.models[report.part];
  const reference = controller.referenceFor(run, evidence.source, report.part, reading?.reference);
  const row = sourceRow(evidence.source);
  const primary = componentIndicators[report.part].primary;
  const rows = primary.map(metric => {
    const value = row?.features[metric];
    const stats = partSensorBaselines[report.part][metric];
    const valid = value !== undefined && Number.isFinite(value);
    const outside = stats && valid ? value < stats.min || value > stats.max : undefined;
    return { metric, value: valid ? value : undefined, stats, outside };
  });
  const outsideCount = rows.filter(item => item.outside).length;
  return <>
    <dl className="inspection-facts">
      <div><dt>LDA 판정</dt><dd data-level={reference?.predicted}>{reference ? statusText[reference.predicted] : "미확보"}</dd></div>
      <div><dt>건강지수</dt><dd>{reference ? `${reference.health.toFixed(2)} / 1.00` : "미확보"}</dd></div>
      <div><dt>주요 센서</dt><dd>{outsideCount ? `${rows.length}개 중 ${outsideCount}개 범위 밖` : `${rows.length}개 범위 안`}</dd></div>
    </dl>
    <ul className="inspection-sensors">{rows.map(({ metric, value, stats, outside }) => {
      const span = stats ? Math.max(stats.max - stats.min, 1e-9) : 1;
      const lo = stats ? stats.min - span * .45 : 0;
      const hi = stats ? stats.max + span * .45 : 1;
      const at = (x: number) => `${Math.min(100, Math.max(0, (x - lo) / (hi - lo) * 100))}%`;
      const delta = stats && value !== undefined ? value - stats.mean : undefined;
      return <li key={metric} data-outside={outside || undefined}>
        <span><b>{indicators[metric].name}</b><small>{metric}</small></span>
        <span className="inspection-sensor-value">{formatIndicator(metric, value)}
          <small>{delta === undefined ? "정상 평균 미확보" : `정상 평균 ${delta > 0 ? "+" : "−"}${formatIndicator(metric, Math.abs(delta))}`}</small></span>
        {stats && value !== undefined ? <span className="inspection-range" role="img"
          aria-label={`정상 참고 범위 ${number(stats.min)}~${number(stats.max)}, 현재 ${number(value)}${outside ? ", 범위 밖" : ""}`}>
          <i className="inspection-range-ok" style={{ left: at(stats.min), right: `calc(100% - ${at(stats.max)})` }} />
          <i className="inspection-range-pin" style={{ left: at(value) }} />
          <small style={{ left: at(stats.min) }}>{number(stats.min)}</small><small style={{ left: at(stats.max) }}>{number(stats.max)}</small>
        </span> : <span className="sim-muted">참고 범위 미확보</span>}
      </li>;
    })}</ul>
  </>;
}
