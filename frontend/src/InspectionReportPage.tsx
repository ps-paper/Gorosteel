import { sensorLabel } from "./component-detail";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { equipment, statusText } from "./monitoring";
import type { MaintenanceRun } from "./maintenance-simulation";
import { reportApi, reportApiEnabled, ReportError } from "./report-api";
import type { ReportHistoryItem, ReportPreview } from "./report-api";
import { formatKrw, spareParts } from "./spare-parts";
import { decisionLabels, spareAdvice, spareMailNotes, spareSummary } from "./spare-summary";
import type { SpareRow, SpareSummary } from "./spare-summary";
import "./report-page.css";

/**
 * 2주 리포트 · 예비품 화면 (차별화 ①·②).
 * ① 정기점검 전에 팀장에게 가는 메일 리포트를 미리 보고 바로 보낸다 (FR-26~30, 백엔드가 만든 내용 그대로).
 * ② 다음 정기점검에 필요한 예비품의 재고·입고·납기를 보고 예약·발주·검토를 판단한다 (FR-32~36).
 */
const days = (value: number) => `${value.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}일`;
const clock = (at: number) => new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const partName = (id: string) => equipment.find(item => item.id === id)?.name ?? id;

export function SpareDecisionBadge({ row }: { row: Pick<SpareRow, "decision"> }) {
  return <span className="report-decision" data-decision={row.decision}>{decisionLabels[row.decision]}</span>;
}

const shortName = (name: string) => name.replace(/\s*\(.*\)$/, "");

/** 이번 점검에 필요한 예비품 하나: 왜 필요한지 → 재고 → 할 일(문장)을 위에서 아래로 읽게 한다. */
function SpareCard({ row }: { row: SpareRow }) {
  const advice = spareAdvice(row);
  return <article className="spare-card" data-decision={row.decision}>
    <header><SpareDecisionBadge row={row} /><strong>{row.name}</strong><small>{row.partNo}</small></header>
    <p className="spare-why">필요한 이유 · {advice.why} → 다음 점검 때 {row.needed}{row.unit} 사용</p>
    <dl className="spare-stock">
      <div><dt>필요</dt><dd>{row.needed}{row.unit}</dd></div>
      <div><dt>보유</dt><dd>{row.usable}{row.unit}</dd></div>
      <div><dt>입고 예정</dt><dd>{row.pendingQty ? `${row.pendingQty}${row.unit}` : "없음"}
        {row.nextArrivalDays !== undefined && <small>{days(row.nextArrivalDays)} 후</small>}</dd></div>
      <div data-short={row.shortage > 0 || undefined}><dt>부족</dt><dd>{row.shortage}{row.unit}</dd></div>
    </dl>
    <p className="spare-action"><b>{advice.action}</b>{row.orderQty > 0 && row.orderKrw !== undefined && <span> · 예상 {formatKrw(row.orderKrw)}</span>}</p>
    <p className="spare-detail">{advice.detail}</p>
    {row.lowConfidence && <p className="spare-detail">{spareParts.messages.lowConfidence}</p>}
  </article>;
}

function SparePlan({ summary }: { summary: SpareSummary }) {
  const needed = summary.rows.filter(row => row.needed);
  const urgent = needed.filter(row => row.decision === "order" || row.decision === "review");
  const first = urgent[0];
  const verdict = urgent.length
    ? { tone: "alert", title: `지금 발주·검토할 예비품 ${urgent.length}건`,
        text: `가장 급한 것: ${shortName(first.name)} — ${spareAdvice(first).action}`
          + (summary.orderKrw ? ` · 예상 발주액 합계 ${formatKrw(summary.orderKrw)}` : "") }
    : needed.length
      ? { tone: "ok", title: `재고로 준비할 수 있습니다 · 예약 ${needed.length}건`, text: "새로 주문할 부품은 없습니다. 아래 부품을 점검용으로 묶어 두세요." }
      : { tone: "calm", title: "다음 점검에 필요한 예비품이 없습니다",
          text: "지금 판정과 경보로는 교체할 부품이 없습니다. 아래 재고 현황만 확인하세요." };
  return <div className="spare-plan">
    <div className="spare-verdict" data-tone={verdict.tone} role="status"><strong>{verdict.title}</strong><span>{verdict.text}</span></div>
    {needed.length > 0 && <div className="spare-cards">{needed.map(row => <SpareCard key={row.partId} row={row} />)}</div>}
    {summary.heldNote && <p className="report-note" role="note">{summary.heldNote}</p>}
    <h3 className="spare-subtitle">예비품 재고 현황 <small>{summary.rows.length}종 · 가상 데이터</small></h3>
    <div className="ops-table-wrap"><table className="ops-table report-table spare-stock-table" aria-label="예비품 재고 현황">
      <thead><tr><th scope="col">예비품</th><th scope="col">보유</th><th scope="col">입고 예정</th><th scope="col">납기</th><th scope="col">비고</th></tr></thead>
      <tbody>{summary.rows.map(row => <tr key={row.partId} data-needed={row.needed > 0 || undefined}>
        <th scope="row">{shortName(row.name)}<small>{row.partNo}</small></th>
        <td data-empty={row.usable <= 0 || undefined}>{row.usable}{row.unit}</td>
        <td>{row.pendingQty ? <>{row.pendingQty}{row.unit}{row.nextArrivalDays !== undefined && <small>{days(row.nextArrivalDays)} 후 도착</small>}</> : "—"}</td>
        <td>{row.leadTimeDays}일</td>
        <td>{row.needed ? <SpareDecisionBadge row={row} /> : row.prestock ? <span className="spare-hint">재고 0 · 미리 1개 확보 권장</span> : "—"}</td>
      </tr>)}</tbody>
    </table></div>
    <details className="report-rule">
      <summary>판단 기준 보기</summary>
      <ul>
        <li><b>예약</b>: 보유 재고로 충분 → 점검용으로 묶어 둠</li>
        <li><b>발주</b>: 부족하지만 납기 안에 도착 → 준비 마감(점검까지 남은 날 − 납기) 전에 주문</li>
        <li><b>검토</b>: 지금 주문해도 점검보다 늦음 → 대체 재고 · 긴급 발주 · 점검 일정 조정</li>
        <li>발주 수량 = 필요 + 예비 1 − 보유 − 이미 발주한 수량</li>
        <li>재고·납기·품번은 가상 데이터(D10), 단가는 유사 부품 공개가 · {spareParts.messages.confirm}</li>
      </ul>
    </details>
  </div>;
}

function MailPreview({ preview }: { preview: ReportPreview }) {
  return <div className="report-mail" aria-label="메일 미리보기">
    <dl className="report-mail-head">
      <div><dt>제목</dt><dd>{preview.mailSubject}</dd></div>
      <div><dt>기준</dt><dd>가상 운전 {preview.cycle}일째 · 다음 정기점검 {preview.nextInspection}일째 ({preview.daysLeft}일 남음)</dd></div>
      <div><dt>순서</dt><dd>{preview.orderRule}</dd></div>
    </dl>
    <div className="ops-table-wrap"><table className="ops-table report-table" aria-label="점검 순서">
      <thead><tr><th scope="col">순서</th><th scope="col">부품</th><th scope="col">상태</th><th scope="col">건강 지수</th>
        <th scope="col">남은 수명</th><th scope="col">표시</th><th scope="col">판단 근거 상위 3<small>점수 차이 비중</small></th></tr></thead>
      <tbody>{preview.components.map(item => {
        const badges = [item.failsBeforeInspection && "점검 전 고장 가능", item.shortenInspection && "주기 단축 권장",
          item.held && "판정 보류", item.lowConfidence && "신뢰도 낮음·참고"].filter(Boolean) as string[];
        return <tr key={item.component} data-urgent={item.failsBeforeInspection || undefined}>
          <td className="report-rank">{item.reportRank}</td>
          <th scope="row"><Link className="text-link" to={`/equipment/${item.component}`}>{item.name}</Link></th>
          <td>{item.state ? <span className={`ops-status ${item.state}`}><i aria-hidden="true" />{statusText[item.state]}</span> : item.stateText}</td>
          <td>{item.health === null ? "—" : item.health.toFixed(2)}</td>
          <td>{item.rulText}</td>
          <td>{badges.length ? badges.map(text => <span key={text} className="report-badge">{text}</span>) : "—"}</td>
          <td className="report-evidence">{item.evidence.length
            ? item.evidence.map(entry => entry.share === undefined ? `${entry.label ?? sensorLabel(entry.sensor)} ${entry.value > 0 ? "+" : ""}${entry.value}`
              : `${entry.label ?? sensorLabel(entry.sensor)} ${entry.share}%`).join(" · ") : "—"}</td>
        </tr>;
      })}</tbody>
    </table></div>
    {preview.spareDecisions && <div className="report-mail-spares">
      <strong>예비품 발주 판단 (가상 재고)</strong>
      {preview.spareDecisions.length ? <ul>{preview.spareDecisions.map(item => <li key={item.partNo || item.name}>
        <span className="report-decision" data-decision={item.decision}>{decisionLabels[item.decision]}</span>
        <b>{item.name}</b> — {item.action}<small>{item.detail}</small></li>)}</ul>
        : <p>다음 점검에 필요한 예비품 없음</p>}
    </div>}
    {preview.spareLine && <p className="report-spare-line">{preview.spareLine}</p>}
    <p className="report-footnote">{preview.dayNote} · {preview.disclaimer}</p>
  </div>;
}

function HistoryTable({ items }: { items: ReportHistoryItem[] }) {
  if (!items.length) return <p className="report-empty">아직 발송 기록이 없습니다.</p>;
  return <div className="ops-table-wrap"><table className="ops-table report-table" aria-label="리포트 발송 이력">
    <thead><tr><th scope="col">시각</th><th scope="col">기준</th><th scope="col">방식</th><th scope="col">수신자</th>
      <th scope="col">결과</th><th scope="col">상세</th></tr></thead>
    <tbody>{items.map(item => <tr key={item.id}>
      <td>{clock(item.sentAt)}</td>
      <td>{item.cycle}일째<small>다음 점검 {item.nextInspection}일째</small></td>
      <td>{item.trigger === "auto" ? "자동" : "수동"}</td>
      <td>{item.recipients.length ? item.recipients.join(", ") : "—"}</td>
      <td><span className="report-result" data-success={item.success === null ? "pending" : String(item.success)}>
        {item.success === null ? "발송 중" : item.success ? "성공" : "실패"}</span></td>
      <td className="report-detail">{item.detail}</td>
    </tr>)}</tbody>
  </table></div>;
}

/** 2주 리포트 화면: 메일 미리보기(서버 계산) + 예비품 계획(화면 계산) + 발송 이력. */
export function InspectionReportPage({ run }: { run?: MaintenanceRun }) {
  const [preview, setPreview] = useState<ReportPreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [history, setHistory] = useState<ReportHistoryItem[]>();
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ ok: boolean; text: string }>();
  const [loading, setLoading] = useState(false);
  const summary = useMemo(() => run?.observations.length ? spareSummary(run) : undefined, [run]);
  const active = run?.observations.length ? run : undefined;
  const runId = active?.id;
  const screenCycle = active?.observations.length;
  // 요청에는 지금 화면의 운전 기록을 그대로 실어 보낸다(서버 저장 여부와 무관). 매 Cycle 새 함수를 만들지 않도록 ref로 읽는다.
  const current = useRef(active);
  current.current = active;
  const latest = useRef(0);
  const notes = (value?: MaintenanceRun) => value ? spareMailNotes(spareSummary(value)) : undefined;

  const load = useCallback(async () => {
    if (!reportApiEnabled) { setPreviewError("백엔드 주소가 설정되지 않아 리포트를 불러올 수 없습니다"); return; }
    const ticket = ++latest.current;
    setLoading(true);
    const [previewResult, historyResult] = await Promise.allSettled([reportApi.preview(current.current, notes(current.current)), reportApi.history()]);
    if (ticket !== latest.current) return;
    setLoading(false);
    if (previewResult.status === "fulfilled") { setPreview(previewResult.value); setPreviewError(undefined); }
    else {
      // 다시 불러오기에 실패해도 같은 운전의 직전 리포트는 그대로 두고 경고만 붙인다.
      const reason = previewResult.reason;
      setPreviewError(reason instanceof ReportError ? reason.message : "리포트를 불러오지 못했습니다");
      if (reason instanceof ReportError && reason.status === 404) setPreview(undefined);
      else setPreview(prior => prior && (!runId || prior.runId === runId) ? prior : undefined);
    }
    if (historyResult.status === "fulfilled") setHistory(historyResult.value);
  }, [runId]);

  // 처음 열 때와 운전이 바뀔 때 불러오고, 운전이 진행되면 3초 간격으로만 다시 불러온다(배속 재생 중 요청 폭주 방지).
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (screenCycle === undefined) return;
    const timer = window.setTimeout(() => void load(), 3000);
    return () => window.clearTimeout(timer);
  }, [screenCycle, load]);

  async function send() {
    setSending(true);
    setSendResult(undefined);
    try {
      const result = await reportApi.send(current.current, notes(current.current));
      setSendResult({ ok: true, text: `발송 완료 · 수신 ${result.recipients.join(", ")}` });
    } catch (error) {
      setSendResult({ ok: false, text: error instanceof ReportError ? error.message : "발송하지 못했습니다" });
    } finally {
      setSending(false);
      void load();
    }
  }

  const needed = summary?.rows.filter(row => row.needed) ?? [];
  return <div className="page-content report-page">
    <section className="panel ops-panel report-overview" aria-label="다음 정기점검 요약">
      <div><span>다음 정기점검</span><strong>{summary ? `${days(summary.days)} 후` : preview ? `${preview.daysLeft}일 후` : "—"}</strong>
        <small>{run?.observations.length ? `${run.nextInspection}일째 · 14일 주기` : preview ? `${preview.nextInspection}일째 · 14일 주기` : "14일 주기"}</small></div>
      <div><span>먼저 볼 부품</span><strong>{preview?.components[0]?.name ?? "—"}</strong>
        <small>{preview?.components[0] ? preview.components[0].failsBeforeInspection ? "점검 전 고장 가능" : `${preview.components[0].stateText} · 대시보드 순위와 같음` : "리포트 기준"}</small></div>
      <div data-alert={summary && summary.orderCount > 0 || undefined}><span>발주·검토 필요</span>
        <strong>{summary ? `${summary.orderCount}건` : "—"}</strong>
        <small>{summary ? `예약 ${summary.reserveCount}건 · 예상 발주액 ${formatKrw(summary.orderKrw)}` : "가상 운전 시작 후 계산"}</small></div>
      <div><span>필요 예비품</span><strong>{summary ? `${needed.length}종` : "—"}</strong>
        <small>{needed.length ? needed.map(row => row.name.replace(/\s*\(.*\)$/, "")).join(" · ") : summary ? "다음 점검에 필요한 부품 없음" : "—"}</small></div>
    </section>

    <div className="report-columns">
      <section className="panel ops-panel report-panel" aria-labelledby="report-mail-title">
        <div className="ops-panel-heading">
          <div><h2 id="report-mail-title">① 2주 점검 메일 리포트</h2>
            <p>정기점검 전에 팀장에게 가는 메일입니다. 아래 내용이 그대로 발송됩니다.</p></div>
          <div className="report-actions">
            <button type="button" className="sim-button" onClick={() => void load()} disabled={loading}>{loading ? "불러오는 중" : "새로 고침"}</button>
            <button type="button" className="primary-button" onClick={() => void send()} disabled={sending || !preview}>
              {sending ? "발송 중…" : "지금 발송"}</button>
          </div>
        </div>
        {sendResult && <p className="report-send-result" data-ok={sendResult.ok} role={sendResult.ok ? "status" : "alert"}>{sendResult.text}</p>}
        {preview && previewError && <p className="report-send-result" data-ok="false" role="status">최신 내용을 불러오지 못해 직전 리포트를 표시합니다 · {previewError}</p>}
        {preview ? <MailPreview preview={preview} />
          : <p className="report-empty" role="status">{previewError ?? "리포트를 불러오는 중입니다."}</p>}
      </section>

      <section className="panel ops-panel report-panel" aria-labelledby="report-spare-title">
        <div className="ops-panel-heading">
          <div><h2 id="report-spare-title">② 예비품 재고 · 발주 판단</h2>
            <p>{summary ? `다음 정기점검(${days(summary.days)} 후)에 쓸 부품이 재고로 충분한지, 언제까지 주문해야 하는지 알려 줍니다.${summary.fallback ? " (점검일 미정: 기본 8일 가정)" : ""}`
              : "가상 운전을 시작하면 현재 판정과 경보로 필요한 예비품을 계산합니다."}</p></div>
        </div>
        {summary ? <SparePlan summary={summary} /> : <p className="report-empty">대시보드에서 가상 운전을 시작하세요.</p>}
      </section>
    </div>

    <section className="panel ops-panel report-panel" aria-labelledby="report-history-title">
      <div className="ops-panel-heading"><div><h2 id="report-history-title">발송 이력</h2>
        <p>수동 발송과 정기점검 전 자동 발송 기록 · 수신자 주소는 가려서 표시합니다.</p></div></div>
      {history ? <HistoryTable items={history} /> : <p className="report-empty">{reportApiEnabled ? "불러오는 중입니다." : "백엔드 미연결"}</p>}
    </section>
  </div>;
}
