﻿import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { componentIndicators, formatIndicator, indicators } from "./component-sensors";
import { detailSpecs, monitoringEvidence } from "./component-detail";
import { ModelEvidenceCharts } from "./ModelReference";
import { PfEvidence } from "./PfEvidence";
import { maintenanceConfig, partSensorBaselines, sourceRow } from "./maintenance-dataset";
import { isExperimentalLabelFeed } from "./model-feed-service";
import { equipment, statusText } from "./monitoring";
import { observationHealth } from "./simulation-model-feed";
import { automaticInspection, estimateAction, inspectionBlock, inspectionOptions, inspectionStatus, inspectionStockScenario, inspectionWorkSummary, reportEvidence } from "./inspection-report";
import type { CheckResult, InspectionDraft, InspectionEvidence, InspectionReport } from "./inspection-report";
import type { MaintenanceAlert, MaintenanceRun, Observation, Repair } from "./maintenance-simulation";
import { rankMaintenance, scheduledInspectionLabel } from "./maintenance-simulation";
import { defaultStockScenario, emptyStockScenario, formatKrw, sparePart, spareParts } from "./spare-parts";
import type { StockScenario } from "./spare-parts";
import type { MaintenanceController } from "./use-maintenance";
import { rigId } from "./uci-mapping";

const stepLabels = (modelOrigin: boolean) => [modelOrigin ? "AI 진단 근거" : "진단 근거", "현장점검", "정비 조치·비용", "완료·복구 확인"];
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

export function MaintenanceReport({ run, alert, report, controller, historical = false }: {
  run: MaintenanceRun; alert: MaintenanceAlert; report: InspectionReport; controller: MaintenanceController; historical?: boolean;
}) {
  const step = report.draft.step;
  const topic = useRef<HTMLHeadingElement>(null);
  const locked = historical || alert.resolvedAt !== undefined || run.status === "STOPPED" || run.status === "COMPLETED";
  const draft = locked ? report.draft : { ...report.draft, ...automaticInspection(run, alert) };
  const status = inspectionStatus(run, { ...report, draft });
  const verifying = run.verifying === alert.id;
  const evidence = reportEvidence(run, alert, report.evidence.rank);
  const steps = stepLabels(isModelAlert(run, alert));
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
  const orderLabel = orderNow.length === 1 ? `${orderNow[0].part.name} ${orderNow[0].orderQty}${orderNow[0].part.unit} 발주` : `부족 부품 ${orderNow.length}종 발주`;
  const cannotComplete = verifying || !!block || controller.modelUnavailable;
  const patch = (value: Partial<InspectionDraft>) => controller.updateInspection(run.id, report.id, value);
  const submit = (retry = false) => controller.confirmInspection(run.id, report.id, retry);
  const order = () => controller.orderInspection(run.id, report.id);
  function nextStep() {
    patch(step === 0 ? { step: 1, reviewedCycle: evidence.cycle, reviewedLevel: evidence.level } : { step: step + 1 });
  }
  useEffect(() => { topic.current?.focus({ preventScroll: true }); }, [step]);
  return <div className="page-content sim-console">
    <section className="panel sim-panel inspection-report">
      <Link className="text-link" to={historical ? "/" : `/alerts#${alert.id}`}>
        {historical ? "← 실행 이력으로 돌아가기" : "← 알림센터로 돌아가기"}
      </Link>
      <header className="inspection-head">
        <h2 className="inspection-title">{componentName(alert.part)}
          <span className={`ops-status ${alert.level}`}>{statusText[alert.level]}</span></h2>
        <p>{rigId}{currentRank || evidence.rank ? ` · 점검 ${currentRank || evidence.rank}순위` : ""} · {status}</p>
      </header>
      {options.lowConfidence && <p className="inspection-callout">{spareParts.messages.lowConfidence}</p>}
      {options.held && <p className="inspection-callout" role="status">{spareParts.messages.heldByCoolerRisk}</p>}
      {!locked && <ol className="inspection-steps" aria-label="점검 리포트 단계">{steps.map((label, index) =>
        <li key={label}><button type="button" className="sim-button" aria-current={index === step ? "step" : undefined}
          data-done={index < step || undefined}
          disabled={verifying || index > step} onClick={() => patch({ step: index })}>{index + 1}. {label}</button></li>)}</ol>}
      <div className="inspection-layout">
        <div className="inspection-main">
          <h2 className="inspection-step-title" ref={topic} tabIndex={-1}>{locked ? "저장된 점검 결과" : steps[step]}</h2>
          {(step === 0 || locked) && <DiagnosticEvidence report={report} evidence={locked ? report.submissions.at(-1)?.evidence ?? report.evidence : evidence}
            run={run} alert={alert} controller={controller} />}
          {!locked && evidence.level !== report.evidence.level && <p className="inspection-callout" role="status">경보가 위험으로 승격됐습니다. 기존 입력은 보존됩니다. 위험 근거와 조치 조건을 다시 확인하세요.</p>}
          {!locked && step === 1 && <section className="inspection-brief" aria-label="현장점검 결과">
            <section className="inspection-verdict">
              <span className="inspection-kicker">권장 조치</span>
              {recommended && <h3>{recommended.name}</h3>}
              <p>{draft.recommendation}</p>
              {recommendedQuote && recommendedQuote.parts.length > 0 && <p className="sim-muted">
                {recommendedQuote.available ? "필요 부품은 재고로 확보 가능" : "필요 부품 일부는 발주가 필요합니다 · 비용과 납기는 오른쪽 요약과 3단계에서 확인"}</p>}
            </section>
            <section>
              <h3>경보 당시 측정·진단</h3>
              <p>{draft.symptoms}</p>
            </section>
            <section>
              <h3>현장 점검 결과 <small>시연용</small></h3>
              <p>{draft.fieldFinding ?? "현장 점검 결과를 불러올 수 없습니다."}</p>
            </section>
            <section aria-labelledby="field-inspection-evidence-heading">
              <h3 id="field-inspection-evidence-heading">항목별 점검 근거</h3>
              <FieldInspectionEvidence part={alert.part} sourceId={evidence.source} checklist={options.checklist} checks={draft.checks} />
            </section>
          </section>}
          {!locked && step === 2 && <fieldset disabled={verifying}>
            {selected && <section className="inspection-verdict">
              <span className="inspection-kicker">확정 조치</span>
              <h3>{selected.name}</h3>
              <p>{draft.reason}</p>
              {selected.id === "scheduled" && <p>다음 정기점검 · {inspectionWhen(run)}</p>}
              {selected.id !== "review" && selected.id !== "scheduled" && <p><b>작업 내용</b> {selected.work}</p>}
            </section>}
            {selected && selected.parts.length > 0 && <section>
              <h3 className="inspection-subhead">예비품 확보 판단</h3>
              <p className="sim-muted inspection-note">다음 정기점검 {estimate?.days.fallback ? `${number(estimate.days.days)}일 후 (기본 설정값)` : inspectionWhen(run)} · {stockNote}</p>
              <PartsTable parts={estimate?.parts ?? []} complete={estimate?.complete} />
              {orderNow.length > 0 && <div className="inspection-action-bar">
                <p>부족한 부품을 지금 발주하면 <strong>{estimate?.readyInDays === undefined ? "납기 미확보" : `${number(estimate.readyInDays)}일 후`}</strong> 모두 확보됩니다.
                  <small>발주 수량에는 사용 후 보충할 예비품이 포함됩니다.</small></p>
                <button type="button" className="sim-button sim-primary" disabled={verifying} onClick={order}>{orderLabel}</button>
              </div>}
              {estimate?.parts.some(item => item.part.prestockRecommended) && <p className="sim-muted inspection-note">{spareParts.messages.prestock}</p>}
            </section>}
            {options.actions.some(action => action.parts.length > 0) && <details className="maintenance-details">
              <summary>조치별 비용과 납기 비교</summary>
              <div className="ops-table-wrap"><table className="ops-table inspection-table">
                <thead><tr><th>비교 조치</th><th>이번 정비 부품비</th><th>신규 발주액 (예비 포함)</th><th>전체 부품 확보</th><th>적용 기준</th></tr></thead>
                <tbody>{options.actions.filter(action => action.id !== "review").map(action => {
                  const quote = estimateAction(run, action, scenario);
                  return <tr key={action.id} data-selected={selected?.id === action.id || undefined}><th scope="row">{action.name}</th><td>{formatKrw(quote.estimatedCostKrw)}</td>
                    <td>{formatKrw(quote.estimatedOrderKrw)}</td><td>{quote.readyInDays === undefined ? "미확보" : quote.readyInDays === 0 ? "즉시" : `${number(quote.readyInDays)}일 후`}</td>
                    <td>{selected?.id === action.id ? <span className="inspection-flag" data-tone="info">확정</span> : action.condition}</td></tr>;
                })}</tbody>
              </table></div>
            </details>}
            {selected && selected.parts.length > 0 && <details className="maintenance-details"><summary>재고 정책별 비교 (참고)</summary>
              <p className="sim-muted inspection-note">시드 {run.seed} · 동일 조치·수량·점검 시점 · 부품 대기 설비 정지시간 미모델링</p>
              <div className="ops-table-wrap"><table className="ops-table inspection-table">
                <thead><tr><th>재고 정책</th><th>부족 수량</th><th>전체 부품 확보</th><th>신규 발주액</th><th>이번 정비 부품비</th></tr></thead>
                <tbody>{spareParts.scenarios.map(item => {
                  const comparison = estimateAction(run, selected, item.id as StockScenario);
                  return <tr key={item.id}><th scope="row">{item.name}</th><td>{comparison.complete ? comparison.parts.reduce((qty, part) => qty + part.shortage, 0) : "미확보"}</td>
                    <td>{comparison.readyInDays === undefined ? "미확보" : comparison.readyInDays === 0 ? "즉시" : `${number(comparison.readyInDays)}일 후`}</td><td>{formatKrw(comparison.estimatedOrderKrw)}</td><td>{formatKrw(comparison.estimatedCostKrw)}</td></tr>;
                })}</tbody>
              </table></div>
            </details>}
          </fieldset>}
          {!locked && step === 3 && scheduled && <section className="inspection-verdict">
            <span className="inspection-kicker">운전 유지</span>
            <h3>{scheduledInspectionLabel}</h3>
            <p>{draft.reason}</p>
            <p>다음 정기점검 · {inspectionWhen(run)} · 그때까지 재생 중 RUL과 위험 경보를 계속 확인합니다.</p>
          </section>}
          {!locked && step === 3 && !scheduled && <fieldset disabled={verifying}>
            <section className="inspection-verdict" aria-label="작업 기록">
              <div className="inspection-verdict-head">
                <div><span className="inspection-kicker">정비 수행 확인</span><h3>{selected?.name ?? "조치 미선택"}</h3></div>
                <span className="inspection-state" data-tone={latestWork ? undefined : block ? "wait" : undefined}>{latestWork ? status : selected?.id === "review" ? "추가 점검 필요" :
                  estimate && !estimate.available ? "부품 확보 대기" : block ? "정비 조건 확인 필요" : "정비 실행 대기"}</span>
              </div>
              {draft.cause && <p><b>원인</b> {inspectionNote(draft.cause)}</p>}
              <p><b>작업</b> {latestWork?.draft.performed ?? execution?.performed ?? "작업 기록이 없습니다."}</p>
              {selected?.id !== "review" && <p className="sim-muted">복구 확인 지표 · {verifyMetrics} · 구성품 판정</p>}
            </section>
            <PartsReadiness parts={estimate?.parts ?? []} complete={estimate?.complete} />
            {replenish.length > 0 && <p className="sim-muted inspection-note">정비를 확정하면 재고를 사용하고 {replenish.map(item =>
              `${item.part.name} ${item.orderQty}${item.part.unit}`).join(", ")}을(를) 보충 발주합니다.</p>}
            {run.issue && <p className="sim-cycle-error" role="alert">{run.issue}</p>}
            {verifying && <p role="status">복구 표본 확인 중…</p>}
          </fieldset>}
          {(locked || step === 3) && report.submissions.length > 0 && <RecoveryHistory report={report} run={run} />}
          {report.orders && report.orders.length > 0 && <section aria-label="부품 발주 내역">
            <h3 className="inspection-subhead">발주 내역</h3>
            <ul className="inspection-readiness">{report.orders.map(item => <li key={item.id} data-ready={run.observations.length >= item.arrivalCycle}>
              <span>{item.name} {item.qty}{item.unit} · {formatKrw(item.costKrw)}</span>
              <strong>{run.observations.length >= item.arrivalCycle ? "입고 완료" : `입고 예정 · ${inspectionWhen(run, item.arrivalCycle)}`}</strong>
            </li>)}</ul>
          </section>}
          {locked && !report.submissions.length && <div className="inspection-callout" role="note">
            <b>{report.evidence.scheduled || alert.scheduled ? scheduledInspectionLabel : "수동 정비 확정 기록 없음"}</b>
            <p>{report.evidence.scheduled || alert.scheduled
              ? `정기점검 ${(report.evidence.nextInspection ?? run.nextInspection).toLocaleString("ko-KR")} Cycle에서 처리`
              : alert.resolvedAt !== undefined ? "수동 정비를 확정하기 전에 정기점검 등으로 알림이 해소됐습니다." : inspectionNote(draft.symptoms || "확인 증상 미입력")}</p>
          </div>}
          {!locked && step === 3 && !scheduled && (block || controller.modelUnavailable) && <p className="inspection-callout" data-tone="wait" role="status">
            <b>정비 완료를 아직 확인할 수 없습니다</b>
            {block ?? "기록과 일치하는 모델 피드를 불러온 뒤 복구를 확인할 수 있습니다."}
            {orderNow.length > 0 && " 부족한 부품을 먼저 발주하세요."}</p>}
          {!locked && <footer className="sim-actions inspection-footer">
            {step > 0 && <button className="sim-button" disabled={verifying} onClick={() => patch({ step: step - 1 })}>이전 단계</button>}
            <Link className="sim-button maintenance-link" to={`/alerts#${alert.id}`}>임시 저장하고 나가기</Link>
            {step < 3 ? <button className="sim-button sim-primary" disabled={verifying}
              onClick={nextStep}>다음 단계</button> : !scheduled && <>
              {orderNow.length > 0 && <button className={`sim-button${cannotComplete ? " sim-primary" : ""}`} disabled={verifying}
                onClick={order}>{orderLabel}</button>}
              {status === "복구 실패" && <button className="sim-button" disabled={verifying || controller.modelUnavailable}
                onClick={() => submit(true)}>기존 조치 복구 확인 재시도</button>}
              <button className={`sim-button${cannotComplete && orderNow.length > 0 ? "" : " sim-primary"}`} disabled={cannotComplete}
                onClick={() => submit()}>{verifying ? "복구 확인 중" : "정비 완료 및 복구 확인"}</button>
            </>}
          </footer>}
        </div>
        <aside className="inspection-aside">
          <section className="model-evidence-panel inspection-side"><h3>운전 유지 판단</h3>
            <p className="inspection-side-lead" data-level={alert.level}>{evidence.decision || "운전 판단 미확보"}</p>
            <dl className="inspection-summary-values">
              {waitingNames && !locked && <div><dt>입고 대기 부품</dt><dd>{waitingNames}</dd></div>}
              {evidence.decisionRulLowerMinutes !== undefined && <div><dt>위험 진입 RUL 하한</dt><dd>{number(evidence.decisionRulLowerMinutes / 1440)}일</dd></div>}
              {evidence.safetyMarginMinutes !== undefined && <div><dt>안전 여유</dt><dd>{number(evidence.safetyMarginMinutes / 1440)}일</dd></div>}
              {evidence.margin !== undefined && <div><dt>정비 여유</dt><dd>{number(evidence.margin / 1440)}일</dd></div>}
              {evidence.nextInspection !== undefined && <div><dt>다음 정기점검</dt><dd>{locked ? `${evidence.nextInspection.toLocaleString("ko-KR")} Cycle` : inspectionWhen(run, evidence.nextInspection)}</dd></div>}
            </dl>
            {evidence.safetyMarginReason && <p className="ops-panel-footnote">{evidence.safetyMarginReason}</p>}
          </section>
          <section className="model-evidence-panel inspection-side"><h3>조치 비용 요약</h3>
            {scheduled ? <p>지금 사용하는 부품이나 발주할 부품이 없습니다.</p> : locked ? report.submissions.length ? <p className="inspection-cost-total"><span>확정 사용 부품비</span><strong>{formatKrw(report.submissions.at(-1)?.estimatedCostKrw)}</strong></p>
              : <p>확정된 수동 정비가 없어 사용한 부품비가 없습니다.</p> : selected && estimate && selected.id !== "review" ?
              <><p className="inspection-side-lead">{selected.name}<small>{selected.parts.length ? `필요 부품 ${estimate.parts.length}종` : "부품 없이 진행하는 조치"}</small></p>
                {selected.parts.length ? <CostSummary estimate={estimate} />
                  : <><p className="inspection-cost-total"><span>이번 정비 부품비</span><strong>0원</strong></p>
                    <p className="ops-panel-footnote">사용·발주할 부품 없음 · 공임·소모품비 별도 산정</p></>}</> : <p>추가 점검이 필요해 정비 비용을 산정하지 않았습니다.</p>}
          </section>
        </aside>
      </div>
      {locked && <footer className="sim-actions inspection-footer">
        <Link className="sim-button sim-primary maintenance-link" to="/" onClick={() => controller.select("")}>
          운전 제어
        </Link>
      </footer>}
    </section>
  </div>;
}
