import { useEffect, useState } from "react";
import { componentIndicators, formatIndicator, indicators, linePath } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { detailSpecs, healthIndex } from "./component-detail";
import { equipment, getComponents, sampleSeries, sourceUrl, statusText } from "./monitoring";
import type { ComponentId } from "./monitoring";
import { summarize } from "./sensor-statistics";
import { actionableIncidents, advanceScenario, buildScenario, endScenario, evaluateScenario, inspectionBlocksPlayback, nextScenarioRow, rankedIncidents, recoveryRows, recoverySummary, replayPath, scenarioComponents, scenarioLabels, startRecovery } from "./reconstructed-simulation";
import type { ScenarioId, ScenarioRun } from "./reconstructed-simulation";
import { parseSimulationModelFeed } from "./simulation-model-feed";
import { SimulationInspection, inspectionText, numberText, outcomes, recoveryText } from "./SimulationInspection";

const validIds = Object.keys(scenarioLabels) as ScenarioId[];
const available = new Set(validIds.filter(id => buildScenario(id).rows.length));
const modelArtifactUrl = import.meta.env.VITE_SIMULATION_MODEL_ARTIFACT_URL as string | undefined;
const speeds = [1, 2, 5, 10, 30];
const normalRows = buildScenario("normal").rows;
const statuses = { idle: "대기", running: "재생 중", paused: "일시정지", ended: "종료" };
type Metric = Indicator | "PS1_switch";

function reading(row: ScenarioRun["frames"][number]["row"], metric: Metric) {
  if (metric !== "PS1_switch") return row.features[metric];
  const window = sampleSeries(row.id)?.PS1.slice(5, 10);
  return window?.length === 5 && window.every(Number.isFinite) ? summarize(window)?.mean : undefined;
}

function formatReading(metric: Metric, value?: number) {
  if (metric === "PS1_switch") return Number.isFinite(value) ? `${value!.toFixed(2)} bar` : "미확보";
  return formatIndicator(metric, value);
}

function Trend({ run, part, feed }: { run: ScenarioRun; part: ComponentId; feed?: ReturnType<typeof parseSimulationModelFeed> }) {
  const [view, setView] = useState<"primary" | "related" | "health" | "score" | "compare">("primary");
  const [selectedMetric, setMetric] = useState<Metric>();
  const { primary, related } = componentIndicators[part];
  const metrics: Metric[] = view === "related" ? related : part === "valve" ? ["PS1_switch", ...primary] : primary;
  const metric = selectedMetric && metrics.includes(selectedMetric) ? selectedMetric : metrics[0];
  const sensorView = view === "primary" || view === "related";
  const [compareScore, setCompareScore] = useState(false);
  const index = equipment.findIndex(item => item.id === part);
  const values = run.frames.map(({ row, models }) => view === "compare" ? undefined : sensorView ? reading(row, metric) :
    view === "health" ? models[part]?.health : models[part]?.score);
  const comparison = view === "health" ? run.frames.map(({ row }) => healthIndex(part, row.labels[index])) : [];
  const threshold = view === "score" ? run.frames.map(({ models }) => models[part]?.threshold) : [];
  const reference = sensorView
    ? summarize(normalRows.map(row => reading(row, metric) ?? NaN))?.mean :
      view === "score" ? run.frames.at(-1)?.models[part]?.normalBaseline : undefined;
  const limits = view === "health" ? detailSpecs[part].limits : null;
  const colors = ["var(--blue-text)", "#ae541a", "#15805a", "#7753af"];
  const series = view === "compare" ? equipment.map((item, index) => ({
    name: item.name, color: colors[index], values: run.frames.map(({ row, models }) =>
      compareScore ? models[item.id]?.normalizedScore : healthIndex(item.id, row.labels[index])),
  })) : [];
  const branch = run.recoveries?.[0]?.start;
  const [showReference, setShowReference] = useState(false);
  const canShowReference = !!branch && run.status === "ended" && view !== "compare";
  const referencePath = canShowReference && showReference ? run.scenario.rows.map((row, index) =>
    index < branch - 2 ? undefined : sensorView ? reading(row, metric) :
      view === "health" ? healthIndex(part, row.labels[equipment.findIndex(item => item.id === part)]) :
        feed?.version === run.modelVersion ? feed?.frames.get(row.id)?.[part]?.score : undefined) : [];
  const observed = [...referencePath, ...series.flatMap(item => item.values), ...values, ...threshold, ...comparison, reference, limits?.p, limits?.f]
    .filter((value): value is number => value !== undefined && Number.isFinite(value));
  const low = observed.length ? Math.min(...observed) : 0;
  const high = observed.length ? Math.max(...observed) : 1;
  const x = (n: number) => 40 + n / Math.max(1, values.length - 1, referencePath.length - 1) * 540;
  const y = (n: number) => low === high ? 81 : 145 - (n - low) / (high - low) * 126;
  const evaluation = evaluateScenario(run, part);
  const markers = [
    { cycle: evaluation.firstDetection, label: "이상 감지", color: "var(--blue-text)" },
    { cycle: evaluation.firstEarly, label: "조기경보", color: "#ae541a" },
    { cycle: evaluation.riskCycle, label: "실험 위험", color: "var(--red)" },
    ...run.incidents.filter(event => event.component === part).flatMap(event => [
      { cycle: event.interventionCycle, label: "정비 개입", color: "var(--muted)" },
      { cycle: event.resolved, label: "정상 복귀·해제", color: "var(--green)" },
    ]),
    ...(run.recoveries ?? []).filter(recovery => recovery.start <= run.frames.length)
      .map(recovery => ({ cycle: recovery.start, label: "재가동", color: "var(--green)" })),
  ];
  const current = values.at(-1);
  const path = (series: (number | undefined)[]) => linePath(series.map(value => value ?? NaN), x, y);
  return <section className="panel sim-panel">
    <div className="sim-head"><h2>센서 추이 및 이상 탐지</h2></div>
    <div className="sim-actions" aria-label="추이 보기">
      {([["primary", "주요 센서"], ["related", "연관 센서"], ["score", "이상 점수"], ["health", "건강 지수"], ["compare", "구성품 비교"]] as const).map(([id, label]) =>
        <button type="button" className="sim-button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
    </div>
    {sensorView && <label className="analysis-select">센서 지표 <select value={metric} onChange={event => setMetric(event.target.value as Metric)}>
      {metrics.map(id => <option key={id} value={id}>{id === "PS1_switch" ? "PS1 전환 구간 5–10초" : `${id} · ${indicators[id].name}`}</option>)}
    </select></label>}
    {view === "compare" && <label className="analysis-select">비교 지표 <select value={compareScore ? "score" : "health"} onChange={e => setCompareScore(e.target.value === "score")}>
      <option value="health">실험 라벨 건강 지수</option><option value="score">정규화 모델 이상 점수</option>
    </select></label>}
    {canShowReference && <label><input type="checkbox" checked={showReference} onChange={e => setShowReference(e.target.checked)} /> 정비 미개입 기준 경로</label>}
    {referencePath.length > 0 && <p className="sim-muted">빨간 점선 · UCI 기준 시나리오 재생{view === "health" ? " · 실험 라벨 건강 지수" : ""}{referencePath.some(Number.isFinite) ? "" : " · 분석값 미확보"}</p>}
    {view !== "compare" && <p className="sim-muted">{sensorView
      ? `현재 ${formatReading(metric, current)} · 정상 표본 평균 ${formatReading(metric, reference)} · 직전 Cycle 대비 ${formatReading(metric, current !== undefined && values.at(-2) !== undefined ? current - values.at(-2)! : undefined)}`
      : view === "health" ? "실선 · 모델 건강 지수 / 점선 · 실험 라벨 환산값 / P·F · 프로젝트 설계 기준" :
        `현재 ${numberText(current)} · 정상 기준 ${numberText(reference)} · 임계값 ${numberText(threshold.at(-1))} · ${current === undefined || threshold.at(-1) === undefined ? "판정 미산출" : current > threshold.at(-1)! ? "임계값 초과" : "임계값 이하"}`}</p>}
    {values.length > 0 && (values.some(Number.isFinite) || comparison.some(Number.isFinite) || series.some(item => item.values.some(Number.isFinite)) || referencePath.some(Number.isFinite)) ? <svg className="replay-trend" viewBox="0 0 610 170" role="img" aria-label="관측된 Cycle의 추이">
      <path d="M40 19V145H580" fill="none" stroke="var(--line)" />
      {[reference, limits?.p, limits?.f].map((value, i) => value !== undefined && <g key={i}>
        <line x1="40" x2="580" y1={y(value)} y2={y(value)} stroke={i === 2 ? "var(--red)" : "var(--muted)"} strokeDasharray="4 4" />
        <text x="584" y={y(value) + 3}>{["평균", "P", "F"][i]}</text>
      </g>)}
      <path d={path(comparison)} fill="none" stroke="var(--muted)" strokeDasharray="5 3" />
      <path d={path(threshold)} fill="none" stroke="var(--red)" strokeDasharray="5 3" />
      <path d={path(values.map((value, index) => !branch || index < branch - 1 ? value : undefined))} fill="none" stroke="var(--blue-text)" strokeWidth="2" />
      {branch && <path d={path(values.map((value, index) => index >= branch - 1 ? value : undefined))} fill="none" stroke="var(--green)" strokeWidth="2" />}
      <path d={path(referencePath)} fill="none" stroke="var(--red)" strokeDasharray="5 3" />
      {series.map(item => <path key={item.name} d={path(item.values)} fill="none" stroke={item.color} strokeWidth="2" />)}
      {current !== undefined && Number.isFinite(current) && <circle cx={x(values.length - 1)} cy={y(current)} r="3.5" fill="var(--blue-text)" />}
      {markers.map(({ cycle, label, color }, index) => Boolean(cycle) && <line key={index} x1={x(cycle! - 1)} x2={x(cycle! - 1)}
        y1="19" y2="145" stroke={color} strokeDasharray="3 3"><title>{`${label} Cycle ${cycle}`}</title></line>)}
      <text x="40" y="162">1</text><text x="580" y="162" textAnchor="end">{Math.max(values.length, referencePath.length)} Cycle</text>
      <text x="2" y="22">{high.toFixed(2)}</text><text x="2" y="145">{low.toFixed(2)}</text>
    </svg> : <p className="empty-state">{run.frames.length ? "선택한 지표의 관측 결과가 없습니다." : "시작하면 관측된 Cycle부터 표시합니다."}</p>}
    {series.length > 0 && <div className="sim-actions">{series.map(item => <span key={item.name} style={{ color: item.color }}>{item.name} {numberText(item.values.at(-1))}</span>)}</div>}
    {branch && view !== "compare" && <p className="sim-muted">초록 실선 · 복구 원본 표본. 정비 중 센서 관측은 일시 중단됩니다.</p>}
    {!!run.frames.length && <p className="sim-muted">{markers.map(marker => `${marker.label} ${marker.cycle || "—"}`).join(" · ")}</p>}
    {sensorView && <p className="sim-muted">기준선은 안정·전 구성품 정상 표본 평균입니다. 센서 변화는 간접 영향의 단서입니다.</p>}
    {sensorView && part === "accumulator" && <p className="sim-muted">온도 보정 압력 특징 · 미검증</p>}
    {sensorView && part === "cooler" && <p className="sim-muted">TS3·TS4 Cycle 특징 · 미확보</p>}
  </section>;
}

function Inspection({ run, selected, onSelect, update, onAlerts }: {
  run: ScenarioRun; selected?: string; onSelect: (id: string) => void;
  update: React.Dispatch<React.SetStateAction<ScenarioRun>>; onAlerts: () => void;
}) {
  const ordered = rankedIncidents(run.incidents);
  const event = ordered.find(item => item.id === selected) ?? ordered[0];
  const waiting = ordered.filter(item => item.recovery === "waiting").map(item => item.id);
  const restartBlocked = ordered.some(item => item.inspection === "started" || item.inspection === "checked" || item.recovery === "testing");
  const groups = waiting.length > 1 && event?.recovery === "waiting" ? [[event.id], waiting] : waiting.length ? [waiting] : [];
  return <section className="panel sim-panel">
    <div className="sim-head"><h2>작업자 대응 및 예방점검</h2>
      <button className="sim-button" onClick={onAlerts}>알림센터에서 대응하기</button></div>
    <p className="sim-muted">점검 순서 · {actionableIncidents(ordered).map(item =>
      equipment.find(part => part.id === item.component)?.name).join(" → ") || "활성 점검 대상 없음"}</p>
    {event && <>
      <label className="analysis-select">점검 사건 <select value={event.id} onChange={e => onSelect(e.target.value)}>
        {ordered.map(entry => <option key={entry.id} value={entry.id}>
          {equipment.find(component => component.id === entry.component)?.name} · Cycle {entry.cycle}
        </option>)}
      </select></label>
      <SimulationInspection key={event.id} run={run} event={event} update={update} />
    </>}
    {groups.map(ids => {
      const count = recoveryRows(run, ids).length;
      return <div className="sim-actions" key={ids.join(",")}>
        <button className="sim-button sim-primary" disabled={!count || restartBlocked || run.status === "running"}
          onClick={() => update(current => startRecovery(current, ids))}>
          {ids.length > 1 ? "복구 대기 구성품 함께 재가동" : "재가동 및 정상 복귀 확인"}
        </button>
        <span>{count ? `일치 표본 ${count}개` : "복구 조건과 일치하는 원본 데이터 미확보"}</span>
      </div>;
    })}
  </section>;
}

function RepairSummary({ run }: { run: ScenarioRun }) {
  const recovery = recoverySummary(run);
  const remaining = actionableIncidents(run.incidents);
  const recoveryStatus = recovery?.allNormal ? "전체 정상 복귀 확인" :
    recovery?.confirmed.length ? "일부 구성품 정상 복귀 확인" :
    run.incidents.some(event => event.recovery === "testing" || event.recovery === "waiting") ? "복구 확인 대기 또는 진행 중" :
    recovery ? "복구 미확인" : "복구 실행 전";
  const nameOf = (id: ComponentId) => equipment.find(item => item.id === id)!.name;
  const work = run.incidents.flatMap(event => [
    ...(event.attempts ?? []).map(attempt => ({ ...attempt, incident: event })),
    ...(event.startedAt ? [{ ...event, incident: event }] : []),
  ]).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return <>
    <p className="sim-muted">경보 사건 {run.incidents.length}건 · 조기경보 {run.incidents.filter(event => event.earlyCycle).length}건
      · 위험 알림 {run.incidents.filter(event => event.riskCycle).length}건 · 미처리 {run.incidents.filter(event => !event.resolved && event.inspection !== "complete").length}건</p>
    <p className="sim-muted">{recoveryStatus} · 활성 경보 {run.incidents.filter(event => !event.resolved).length}건
      · 남은 점검 {remaining.map(event => nameOf(event.component)).join(" → ") || "없음"}</p>
    {work.length > 0 && <div className="ops-table-wrap"><table className="ops-table">
      <thead><tr><th>구성품 및 순서</th><th>점검 및 조치</th><th>원본 Cycle과 복귀</th><th>개입 전 → 재진단</th></tr></thead>
      <tbody>{work.map(({ incident, assignedTo, result, cause, order, orderReason, checks, startedAt, completedAt, interventionCycle, outcome }) => {
        const segment = run.recoveries?.find(item => item.start === (interventionCycle ?? 0) + 1 && item.ids.includes(incident.id));
        const before = interventionCycle ? run.frames[interventionCycle - 1] : undefined;
        const after = segment ? run.frames[Math.min(run.frames.length, segment.end) - 1] : undefined;
        const meaningfulAfter = segment && run.frames.length >= segment.start ? after : undefined;
        const primary = componentIndicators[incident.component].primary[0];
        const rowRecoveryStatus = completedAt === incident.completedAt ? incident.recovery : undefined;
        return <tr key={`${incident.id}:${order}`}>
          <th scope="row">{nameOf(incident.component)}<small>최초 권장 {incident.initialRank ?? "—"} · 실제 {order ?? "—"}{orderReason && ` · ${orderReason}`}</small></th>
          <td>{assignedTo} · 체크 {checks?.length ?? 0}/{detailSpecs[incident.component].checks.length}
            <small>{result || "조치 기록 대기"}{cause && ` · ${cause}`}{outcome && ` · ${outcomes[outcome]}`}</small>
            {completedAt && startedAt && <small>작업 시간 {Math.round((completedAt - startedAt) / 1000)}초</small>}</td>
          <td>개입 {interventionCycle ?? "—"} · 재가동 {segment?.start ?? "—"}
            <small>원본 {before ? before.row.id + 1 : "—"} → {meaningfulAfter ? meaningfulAfter.row.id + 1 : "—"}</small>
            {rowRecoveryStatus && <small>{recoveryText[rowRecoveryStatus]}{incident.resolved && ` · 해제 ${incident.resolved} Cycle`}</small>}</td>
          <td>{primary} {formatIndicator(primary, before?.row.features[primary])} → {formatIndicator(primary, meaningfulAfter?.row.features[primary])}
            <small>점수 {numberText(before?.models[incident.component]?.score)} → {numberText(meaningfulAfter?.models[incident.component]?.score)}</small>
            <small>모델 HI {numberText(before?.models[incident.component]?.health)} → {numberText(meaningfulAfter?.models[incident.component]?.health)}</small></td>
        </tr>;
      })}</tbody>
    </table></div>}
  </>;
}

export default function SimulationConsole({ run, update, replace, selectedIncident, onSelectIncident, onAlerts }: {
  run: ScenarioRun;
  update: React.Dispatch<React.SetStateAction<ScenarioRun>>;
  replace: (id: ScenarioId) => void;
  selectedIncident?: string;
  onSelectIncident: (id: string) => void;
  onAlerts: () => void;
}) {
  const [feed, setFeed] = useState<ReturnType<typeof parseSimulationModelFeed>>();
  const [modelStatus, setModelStatus] = useState<"loading" | "missing" | "loaded" | "error">(modelArtifactUrl ? "loading" : "missing");
  useEffect(() => {
    if (!modelArtifactUrl) return;
    const controller = new AbortController();
    fetch(modelArtifactUrl, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Model artifact unavailable");
      const artifact = parseSimulationModelFeed(await response.json());
      if (controller.signal.aborted) return;
      setFeed(artifact);
      setModelStatus("loaded");
    }).catch(() => { if (!controller.signal.aborted) setModelStatus("error"); });
    return () => controller.abort();
  }, []);
  const [rate, setRate] = useState(1);
  const [focus, setFocus] = useState<ComponentId | null>(null);
  const { scenario, status, frames } = run;
  const frame = frames.at(-1);
  const control = run.control ?? { mode: "monitor" as const, pauseEarly: false, pauseRisk: false };
  const priorities = actionableIncidents(run.incidents);
  const blocked = inspectionBlocksPlayback(run) && !run.incidents.some(event => event.recovery === "testing");
  const setControl = (patch: Partial<NonNullable<ScenarioRun["control"]>>) =>
    update(current => ({ ...current, control: { ...control, ...current.control, ...patch } }));
  const parts = scenarioComponents(scenario.id);
  const part = focus ?? parts[0] ?? "cooler";
  const observed = frame ? getComponents(frame.row.labels) : [];
  useEffect(() => {
    if (status !== "running" || control.mode === "manual" || modelStatus === "loading") return;
    const timer = window.setInterval(() => update(current => {
      const source = nextScenarioRow(current);
      return advanceScenario(current, source && current.modelVersion === feed?.version ? feed?.frames.get(source.id) : undefined);
    }), 1000 / rate);
    return () => window.clearInterval(timer);
  }, [status, rate, update, feed, control.mode, modelStatus]);

  function toggle() {
    const id = globalThis.crypto?.randomUUID?.() ?? `run-${Date.now()}`;
    update(current => {
      if (current.status === "running") return { ...current, status: "paused" };
      if (current.status === "paused" && !blocked) return { ...current, status: "running" };
      if (current.status === "idle" && current.scenario.rows.length) {
        return advanceScenario({ ...current, id, modelVersion: feed?.version, status: control.mode === "manual" ? "paused" : "running" }, feed?.frames.get(current.scenario.rows[0].id), true);
      }
      return current;
    });
  }

  return <div className="sim-console replay-console">
    <section className="panel sim-panel">
      <div className="sim-head"><div><h2>운전 제어</h2><p>HYD-01 · UCI 원본 실험 기반 재구성 시나리오</p></div>
        <a className="text-link" href={sourceUrl} target="_blank" rel="noreferrer">UCI 데이터 출처</a></div>
      <div className="sim-config replay-config">
        <label>시나리오<select value={scenario.id} onChange={e => { setFocus(null); replace(e.target.value as ScenarioId); }}>
          <optgroup label="단일 열화">{validIds.slice(0, 4).map(id => <option value={id} key={id}>{scenarioLabels[id]}</option>)}</optgroup>
          <optgroup label="복합 열화">{validIds.filter(id => scenarioComponents(id).length > 1).map(id => <option value={id} key={id} disabled={!available.has(id)}>{scenarioLabels[id]}{available.has(id) ? "" : " · 표본 부족"}</option>)}</optgroup>
          <optgroup label="정상 검증"><option value="normal">{scenarioLabels.normal}</option></optgroup>
        </select></label>
        <label>실행 방식<select value={control.mode} disabled={status === "running"} onChange={e => setControl({ mode: e.target.value as typeof control.mode })}>
          <option value="monitor">자동 감시</option><option value="operator">작업자 대응</option><option value="manual">수동 진행</option>
        </select></label>
        <label>배속<select value={rate} onChange={e => setRate(Number(e.target.value))}>
          {speeds.map(speed => <option key={speed} value={speed}>{speed}×</option>)}
        </select></label>
      </div>
      <p className="sim-muted">{parts.length ? `열화 대상 · ${parts.map(id => equipment.find(item => item.id === id)?.name).join(", ")} / 나머지 구성품 정상 라벨` : "전 구성품 정상 라벨"} · 안정 표본만 사용</p>
      <p className="sim-muted">단계별 표본 · {scenario.groups.map(group => `${group.labels.join("/")} (${group.rows.length}개)`).join(" → ")} · 순서 기준 냉각기/밸브/펌프/축압기</p>
      <p className="sim-muted">대표 목표 원본 Cycle {scenario.target ? scenario.target.id + 1 : "미확보"}{run.id && ` · 실행 ID ${run.id}`}</p>
      <div className="sim-actions">
        <label><input type="checkbox" checked={control.pauseEarly} onChange={e => setControl({ pauseEarly: e.target.checked })} /> 주의 단계 알림 시 정지</label>
        <label><input type="checkbox" checked={control.pauseRisk} onChange={e => setControl({ pauseRisk: e.target.checked })} /> 위험 알림 시 정지</label>
      </div>
      {!scenario.rows.length && <p className="sim-cycle-error" role="status">필수 실험 단계의 표본이 부족해 실행할 수 없습니다.</p>}
      <div className="sim-control-footer">
        <div className="sim-status"><strong>{frames.length} / {replayPath(run).length} Cycle</strong><span>{statuses[status]}</span>
          {frame && <small>원본 Cycle {frame.row.id + 1}</small>}</div>
        <div className="sim-actions">
          <button className="sim-button sim-primary" disabled={modelStatus === "loading" || !scenario.rows.length || status === "ended" || (status === "paused" && (blocked || control.mode === "manual"))} onClick={toggle}>
            {status === "idle" ? "시작" : status === "running" ? "일시정지" : "재개"}
          </button>
          <button className="sim-button" disabled={modelStatus === "loading" || status !== "paused" || blocked} onClick={() => update(current => {
            const source = nextScenarioRow(current);
            return advanceScenario(current, source && current.modelVersion === feed?.version ? feed?.frames.get(source.id) : undefined, true);
          })}>1 Cycle 진행</button>
          <button className="sim-button" disabled={status === "idle"} onClick={() => replace(scenario.id)}>초기화</button>
          <button className="sim-button" disabled={status === "idle" || status === "ended"} onClick={() => update(endScenario)}>종료</button>
        </div>
      </div>
      <p className="sim-muted">재배열한 실험 조건입니다. 자연 열화 속도와 고장 전파는 이 순서로 판단할 수 없습니다.</p>
    </section>
    <section className="panel sim-panel">
      <div className="sim-head"><div><h2>구성품 상태</h2><p>실험 정답과 모델 진단을 별도로 표시합니다.</p></div></div>
      <div className="replay-component-grid">{equipment.map((item, i) => {
        const actual = observed[i];
        const model = frame?.models[item.id];
        const event = run.incidents.find(incident => incident.component === item.id && !incident.resolved);
        return <button key={item.id} type="button" className="replay-part" aria-pressed={part === item.id} onClick={() => setFocus(item.id)}>
          <strong>{item.name}{parts.includes(item.id) ? " · 열화 대상" : ""}</strong>
          <span>AI 진단 {model?.predicted ? statusText[model.predicted] : "미연동"}</span>
          <span>모델 건강 지수 {numberText(model?.health)} · 이상 점수 {numberText(model?.score)}</span>
          <span>진단 신뢰도 {numberText(model?.confidence)} · 이상 지속 {event?.sustained ?? "—"}</span>
          {event && <span>{priorities.includes(event) ? `${priorities.indexOf(event) + 1}순위 · ` : ""}{inspectionText[event.inspection]}{event.recovery && ` · ${recoveryText[event.recovery]}`}</span>}
          <span className={event ? event.type === "risk" ? "replay-risk" : "replay-warning" : undefined}>{event ? event.type === "risk" ? "위험 알림" : event.origin === "scenario-caution" ? "시나리오 주의 알림" : "조기경보" : "현재 경보 없음"}</span>
          {actual && <span className={`replay-grade ${actual.severity}`}>실험 정답 {statusText[actual.severity]} · {actual.value} {actual.unit} · HI {numberText(healthIndex(item.id, actual.value))}</span>}
          {item.id === "accumulator" && <span>문서상 신뢰도 낮음 · 직접 예충전 압력 측정 권장{observed[0]?.severity === "risk" ? " · RUL 판단 보류" : ""}</span>}
        </button>;
      })}</div>
    </section>
    <div className="replay-body">
      <Trend key={`${run.id}:${part}`} run={run} part={part} feed={feed} />
      <Inspection run={run} selected={selectedIncident} onSelect={onSelectIncident} update={update} onAlerts={onAlerts} />
    </div>
    <section className="panel sim-panel sim-events">
      <div className="sim-head"><h2>이벤트 타임라인</h2></div>
      {run.events.length ? <ol>{run.events.map((event, index) => <li key={index}>
        <span>시뮬레이션 {event.cycle}</span><span>원본 Cycle {event.source ?? "—"}</span><strong>{event.message}{event.at && <small> · {new Date(event.at).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul" })}</small>}</strong>
      </li>)}</ol> : <p className="sim-muted">실행 후 이벤트가 기록됩니다.</p>}
    </section>
    {frames.length > 0 && <section className="panel sim-panel">
      <div className="sim-head"><div><h2>{status === "ended" ? "시뮬레이션 결과" : "시뮬레이션 중간 결과"}</h2><p>재구성 실험 시연 · 관측 {frames.length} / {replayPath(run).length} Cycle · 독립 평가 여부 미확인</p></div></div>
      <div className="ops-table-wrap"><table className="ops-table"><thead><tr>
        <th>구성품</th><th>이상 감지</th><th>최초 조기경보</th><th>실험 위험</th><th>모델 F 도달</th><th>결과 / 선행</th><th>오경보 / 오진 / 이상 미탐 / 위험 미탐</th>
      </tr></thead><tbody>{equipment.map(item => {
        const m = evaluateScenario(run, item.id);
        const result = !m.riskCycle ? m.referenceRiskCycle ? `위험 미관측 · 미개입 기준 Cycle ${m.referenceRiskCycle}` :
          scenario.id === "normal" ? "해당 없음" : status === "ended" ? "위험 단계 미관측" : "평가 대기" :
          m.lead !== undefined ? `성공 · ${m.lead} Cycle` :
          m.firstAlarm && m.firstAlarm >= m.riskCycle ? "늦은 탐지" : m.earlyEvaluated ? "조기경보 실패" : "미평가";
        return <tr key={item.id}><th scope="row">{item.name}</th><td>{m.firstDetection || "—"}</td>
          <td>{m.firstEarly || "—"}</td><td>{m.riskCycle || "—"}</td><td>{m.fCycle || "—"}</td><td>{result}</td>
          <td>{m.evaluated ? <>
            {m.falseAlerts} / {m.predictionCount ? m.misdiagnoses : "—"} / {m.scoreCount ? m.missedAnomaly : "—"} / {m.predictionCount ? m.missedRisk : "—"}
            <small>점수 {m.scoreCount}/{frames.length} · 분류 {m.predictionCount}/{frames.length}</small>
          </> : "미평가"}</td></tr>;
      })}</tbody></table></div>
      <p className="sim-muted">점검 대상 {run.incidents.length}건 · 확인 {run.incidents.filter(event => event.acknowledged).length}건 · 점검 완료 {run.incidents.filter(event => event.inspection === "complete").length}건 · 정상 표본 {normalRows.length}개</p>
      <RepairSummary run={run} />
      <p className="sim-muted">선행 Cycle은 재구성 순서의 간격입니다. 프로젝트 F 기준과 실제 기능고장 시점은 별도입니다.</p>
    </section>}
    <p className="sim-muted">UCI는 실험 조건별 관측 데이터입니다. 재구성한 표본으로 실제 정비 효과나 고장 예방 시간을 산정할 수 없습니다.</p>
    <p className="sim-muted">팀 모델 {modelStatus === "loading" ? "불러오는 중" : modelStatus === "error" ? "파일 조회 또는 검증 실패" : feed && (!run.id || run.modelVersion === feed.version) ? feed.version : "미연동"} · 모델 주의 판정 또는 5 Cycle 연속 임계값 초과와 최근 10 Cycle 건강 지수 하락 시 조기경보가 발생합니다. 모델 미연동 실행에서 정지 옵션을 켜면 원본 실험 조건의 주의 진입을 시나리오 알림으로 표시합니다.</p>
  </div>;
}
