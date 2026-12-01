import { useState } from "react";
import { detailSpecs } from "./component-detail";
import { componentIndicators, formatIndicator } from "./component-sensors";
import { equipment } from "./monitoring";
import { inspectionAction, nextInspection } from "./reconstructed-simulation";
import type { RepairOutcome, ScenarioRun, SimulationIncident } from "./reconstructed-simulation";

export const inspectionText = { needed: "점검 필요", scheduled: "점검 예정", started: "점검 중", checked: "체크리스트 확인", complete: "점검 완료" };
export const recoveryText = { waiting: "재가동 대기", testing: "복구 확인 중", confirmed: "정상 복귀 확인", additional: "추가 점검 필요", unverified: "복구 미검증" };
export const outcomes = { ready: "정상 복구 조치 완료", unresolved: "이상 원인 미해결", deferred: "점검 보류" };
export const numberText = (value?: number) => value !== undefined && Number.isFinite(value) ? value.toFixed(3) : "미산출";

export function SimulationInspection({ run, event, update }: {
  run: ScenarioRun;
  event: SimulationIncident;
  update: (change: (run: ScenarioRun) => ScenarioRun) => void;
}) {
  const [assignedTo, setAssignedTo] = useState(event.assignedTo ?? "");
  const [orderReason, setOrderReason] = useState("");
  const [result, setResult] = useState(event.result ?? "");
  const [cause, setCause] = useState(event.cause ?? "");
  const [outcome, setOutcome] = useState<RepairOutcome | "">(event.outcome ?? "");
  const item = equipment.find(item => item.id === event.component)!;
  const checks = detailSpecs[event.component].checks;
  const initial = run.frames[event.cycle - 1];
  const next = nextInspection(run);
  const requiresReason = next && next.id !== event.id;
  const canStart = (event.inspection === "scheduled" || event.recovery === "additional" || event.recovery === "unverified") &&
    !run.incidents.some(item => item.recovery === "testing");
  const recorded = !!event.result && event.result === result.trim() && (event.cause ?? "") === cause.trim() && event.outcome === outcome;
  const apply = (action: Parameters<typeof inspectionAction>[2], input?: Parameters<typeof inspectionAction>[3]) =>
    update(current => inspectionAction(current, event.id, action, input));
  return <>
    <p>{item.name} · {event.origin === "scenario-caution" && event.type === "early" ? "시나리오 주의 알림" : event.type === "risk" ? "위험 알림" : "예방점검 조기경보"} · {inspectionText[event.inspection]}
      {event.recovery && ` · ${recoveryText[event.recovery]}`}</p>
    <p className="sim-muted">최초 감지 {event.origin === "scenario-caution" ? "미산출" : event.detected} · 경보 {event.cycle} · 원본 Cycle {event.source}
      {event.riskSource && event.earlyCycle && ` · 위험 상향 ${event.riskCycle} / 원본 ${event.riskSource}`}
      {event.resolved && ` · 경보 해제 Cycle ${event.resolved}`}</p>
    <p className="sim-muted">우선순위 근거 · 심각도, 비교 가능한 정규화 이상도 {numberText(event.latest?.normalizedScore)}, 연속 이상 {event.sustained ?? "미산출"}</p>
    <p className="sim-muted">발생 점수 {numberText(event.score)} · 발생 HI {numberText(event.initialHealth)} · 현재 점수 {numberText(event.latest?.score)} · 현재 HI {numberText(event.latest?.health)}</p>
    <p className="sim-muted">{event.evidence ?? "모델 경보 조건 충족"} · 진단 신뢰도 {numberText(event.confidence)} · 최초 권장 {event.initialRank ?? "—"}순위</p>
    <ul className="replay-evidence">{componentIndicators[item.id].primary.map(id => <li key={id}>{id} {formatIndicator(id, initial?.row.features[id])}</li>)}</ul>
    <div className="sim-actions">
      <button className="sim-button" disabled={event.acknowledged} onClick={() => apply("ack")}>{event.acknowledged ? "경보 확인됨" : "경보 확인"}</button>
      {!event.resolved && event.inspection === "needed" && <button className="sim-button" onClick={() => apply("schedule")}>점검 예정 등록</button>}
    </div>
    {!event.resolved && canStart && <>
      <label className="sim-finding">점검 담당자<input value={assignedTo} onChange={e => setAssignedTo(e.target.value)} /></label>
      {requiresReason && <label className="sim-finding">점검 순서 변경 사유<input value={orderReason} onChange={e => setOrderReason(e.target.value)} /></label>}
      <button className="sim-button" disabled={!assignedTo.trim() || !!requiresReason && !orderReason.trim()}
        onClick={() => { apply("start", { assignedTo, orderReason }); setResult(""); setCause(""); setOutcome(""); }}>점검 시작</button>
    </>}
    {event.assignedTo && <p className="sim-muted">담당자 {event.assignedTo} · 실제 점검 순서 {event.order} · {event.orderReason || "권장 순서 적용"}</p>}
    <p className="sim-muted">체크리스트 {event.checks?.length ?? 0}/{checks.length} · 정비 지식 기반 참고 안내 · 기본 정기점검 14일</p>
    <ul className="replay-checks">{checks.map(check => <li key={check}><label>
      <input type="checkbox" disabled={event.inspection !== "started"} checked={event.checks?.includes(check) ?? false}
        onChange={e => apply("checklist", { check: { name: check, checked: e.target.checked } })} /> {check}
    </label></li>)}</ul>
    {event.inspection === "started" && <button className="sim-button" disabled={event.checks?.length !== checks.length} onClick={() => apply("check")}>체크리스트 확인</button>}
    {event.inspection === "checked" && <>
      <label className="sim-finding">확인된 원인<input value={cause} onChange={e => setCause(e.target.value)} /></label>
      <label className="sim-finding">정비 조치 내용<textarea value={result} onChange={e => setResult(e.target.value)} /></label>
      <label className="sim-finding">정비 결과<select value={outcome} onChange={e => setOutcome(e.target.value as RepairOutcome | "")}>
        <option value="">결과 선택</option>{Object.entries(outcomes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <div className="sim-actions">
        <button className="sim-button" disabled={!result.trim() || !outcome || recorded} onClick={() => outcome && apply("result", { result, cause, outcome })}>조치 결과 기록</button>
        <button className="sim-button" disabled={!recorded} onClick={() => apply("complete")}>점검 완료</button>
      </div>
    </>}
    {event.inspection === "complete" && <p>조치 {event.result} · 원인 {event.cause || "미기록"}{event.outcome && ` · ${outcomes[event.outcome]}`}</p>}
    <p className="sim-muted">실제 점검은 제조사 정비 매뉴얼과 현장 안전 절차에 따라 수행하세요.</p>
  </>;
}
