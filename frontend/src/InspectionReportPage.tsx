import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { equipment, statusText } from "./monitoring";
import type { MaintenanceRun } from "./maintenance-simulation";
import { reportApi, reportApiEnabled, ReportError } from "./report-api";
import type { ReportHistoryItem, ReportPreview } from "./report-api";
import { formatKrw, spareParts } from "./spare-parts";
import { decisionLabels, spareSummary } from "./spare-summary";
import type { SpareRow, SpareSummary } from "./spare-summary";
import "./report-page.css";

/**
 * 2주 예방정비 화면 (차별화 ①·②).
 * ① 정기점검 전에 팀장에게 가는 메일 리포트를 미리 보고 바로 보낸다 (FR-26~30, 백엔드가 만든 내용 그대로).
 * ② 다음 정기점검에 필요한 예비품의 재고·입고·납기를 보고 예약·발주·검토를 판단한다 (FR-32~36).
 */
const days = (value: number) => `${value.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}일`;
const clock = (at: number) => new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const partName = (id: string) => equipment.find(item => item.id === id)?.name ?? id;

export function SpareDecisionBadge({ row }: { row: Pick<SpareRow, "decision"> }) {
  return <span className="report-decision" data-decision={row.decision}>{decisionLabels[row.decision]}</span>;
}

function SpareTable({ summary }: { summary: SpareSummary }) {
  return <>
    <div className="ops-table-wrap"><table className="ops-table report-table report-spare-table" aria-label="예비품별 재고와 발주 판단">
      <thead><tr>
        <th scope="col">예비품</th><th scope="col">필요</th><th scope="col">가용 재고</th><th scope="col">입고 예정</th>
        <th scope="col">부족</th><th scope="col">준비 마감</th><th scope="col">판단</th><th scope="col">발주 수량 · 금액</th>
      </tr></thead>
      <tbody>{summary.rows.map(row => <tr key={row.partId} data-needed={row.needed > 0 || undefined}>
        <th scope="row">{row.name}<small>{row.partNo}</small></th>
        <td>{row.needed ? <>{row.needed}{row.unit}<small>{row.neededBy.map(partName).join(" · ")}</small></> : "—"}</td>
        <td>{row.usable}{row.unit}</td>
        <td>{row.pendingQty ? <>{row.pendingQty}{row.unit}<small>{row.nextArrivalDays === undefined ? "" : `${days(row.nextArrivalDays)} 후 도착`}</small></> : "—"}</td>
        <td>{row.needed ? (row.shortage ? <strong>{row.shortage}{row.unit}</strong> : "0") : "—"}</td>
        <td>{row.needed && row.shortage ? (row.slackDays >= 0 ? <>D-{row.slackDays}<small>납기 {row.leadTimeDays}일</small></>
          : <strong>{Math.abs(row.slackDays)}일 늦음<small>납기 {row.leadTimeDays}일</small></strong>) : "—"}</td>
        <td><SpareDecisionBadge row={row} />{row.lowConfidence && <small>{spareParts.messages.lowConfidence}</small>}
          {row.prestock && <small>재고 0 · 사전 확보 권장</small>}</td>
        <td>{row.orderQty ? <>{row.orderQty}{row.unit}<small>{formatKrw(row.orderKrw)}</small></> : "—"}</td>
      </tr>)}</tbody>
    </table></div>
    {summary.heldNote && <p className="report-note" role="note">{summary.heldNote}</p>}
    <p className="report-footnote">
      판단 = 재고로 충분하면 <b>예약</b>, 부족하지만 납기 안에 오면 <b>발주</b>, 납기가 점검보다 늦으면 <b>검토</b>(대체 재고·조기 발주·일정 조정).
      발주 수량 = 필요 + 예비 1 − 가용 재고 − 이미 발주한 수량 · 준비 마감 = 점검까지 남은 날 − 납기 ·
      재고·납기·품번은 가상 데이터(D10), 단가는 유사 부품 공개가 · {spareParts.messages.confirm}
    </p>
  </>;
}

function MailPreview({ preview, screenCycle }: { preview: ReportPreview; screenCycle?: number }) {
  return <div className="report-mail" aria-label="메일 미리보기">
    <dl className="report-mail-head">
      <div><dt>제목</dt><dd>{preview.mailSubject}</dd></div>
      <div><dt>기준</dt><dd>가상 운전 {preview.cycle}일째 · 다음 정기점검 {preview.nextInspection}일째 ({preview.daysLeft}일 남음)
        {screenCycle !== undefined && screenCycle > preview.cycle && <small> · 화면은 {screenCycle}일째 (서버 저장 후 반영)</small>}</dd></div>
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
            ? item.evidence.map(entry => entry.share === undefined ? `${entry.sensor} ${entry.value > 0 ? "+" : ""}${entry.value}`
              : `${entry.sensor} ${entry.share}%`).join(" · ") : "—"}</td>
        </tr>;
      })}</tbody>
    </table></div>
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

export function InspectionReportPage({ run }: { run?: MaintenanceRun }) {
  const [preview, setPreview] = useState<ReportPreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [history, setHistory] = useState<ReportHistoryItem[]>();
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ ok: boolean; text: string }>();
  const [loading, setLoading] = useState(false);
  const summary = useMemo(() => run?.observations.length ? spareSummary(run) : undefined, [run]);
  const runId = run?.observations.length ? run.id : undefined;
  const screenCycle = run?.observations.length;
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!reportApiEnabled) { setPreviewError("백엔드 주소가 설정되지 않아 리포트를 불러올 수 없습니다"); return; }
    const ticket = ++latest.current;
    setLoading(true);
    const [previewResult, historyResult] = await Promise.allSettled([reportApi.preview(runId), reportApi.history()]);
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
      const result = await reportApi.send(preview?.runId ?? runId);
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
        <small>{preview?.components[0] ? preview.components[0].failsBeforeInspection ? "점검 전 고장 가능" : `${preview.components[0].stateText} · 위험 점수 순` : "리포트 기준"}</small></div>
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
        {preview ? <MailPreview preview={preview} screenCycle={screenCycle} />
          : <p className="report-empty" role="status">{previewError ?? "리포트를 불러오는 중입니다."}</p>}
      </section>

      <section className="panel ops-panel report-panel" aria-labelledby="report-spare-title">
        <div className="ops-panel-heading">
          <div><h2 id="report-spare-title">② 예비품 재고 · 발주 판단</h2>
            <p>{summary ? `다음 정기점검(${days(summary.days)} 후)에 필요한 예비품을 지금 재고·입고·납기로 확인합니다.${summary.fallback ? " (점검일 미정: 기본 8일 가정)" : ""}`
              : "가상 운전을 시작하면 현재 판정과 경보로 필요한 예비품을 계산합니다."}</p></div>
        </div>
        {summary ? <SpareTable summary={summary} /> : <p className="report-empty">대시보드에서 가상 운전을 시작하세요.</p>}
      </section>
    </div>

    <section className="panel ops-panel report-panel" aria-labelledby="report-history-title">
      <div className="ops-panel-heading"><div><h2 id="report-history-title">발송 이력</h2>
        <p>수동 발송과 정기점검 전 자동 발송 기록 · 수신자 주소는 가려서 표시합니다.</p></div></div>
      {history ? <HistoryTable items={history} /> : <p className="report-empty">{reportApiEnabled ? "불러오는 중입니다." : "백엔드 미연결"}</p>}
    </section>
  </div>;
}
