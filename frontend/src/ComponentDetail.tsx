import { Link } from "react-router";
import { Icon } from "./Icons";
import { detailSpecs, ldaTop, monitoringEvidence, rulGuide } from "./component-detail";
import { statusText } from "./monitoring";
import type { ComponentState, RigData } from "./monitoring";
import { stageText } from "./sensor-statistics";
import { getRigCycle } from "./uci-mapping";
import { activeMaintenanceAlerts, currentObservation, screenOrder } from "./maintenance-simulation";
import type { MaintenanceRun } from "./maintenance-simulation";
import { maintenanceConfig } from "./maintenance-dataset";
import { virtualDuration } from "./maintenance-monitoring";
import { isExperimentalLabelFeed, modelSource } from "./model-feed-service";
import type { ModelReading } from "./simulation-model-feed";

const hypothesis = {
  cooler: "H01 · 실험 등급별 냉각 효율(CE_mean) 차이 · ε² 0.888",
  valve: "H03 · PS1 5–10초 구간 평균 압력 · ε² 0.52",
  pump: "H02 · 내부 누설 등급별 FS1_mean(ε² 0.730)과 SE_mean(ε² 0.734) 차이",
  accumulator: "H04 · PS1_std와 유온(TS1_mean) · 유온 보정 효과는 상태별 회귀 기울기 가정 위반으로 해석에 주의가 필요합니다.",
};

function EvidencePanel({ item, rig, reading }: { item: ComponentState; rig: RigData; reading?: ModelReading }) {
  const source = getRigCycle(rig.rigId, rig.sourceCycleId + 1)!;
  const evidence = monitoringEvidence(item.id, source);
  const top = ldaTop(reading);
  return (
    <section className="panel ops-panel component-detail-panel" aria-label="판단 근거">
      <h2>판단 근거</h2>
      <p>{detailSpecs[item.id].evidenceNote}</p>
      {top.length ? <p className="detail-lda-top"><strong>모델 기여도 (LDA 상위 {top.length})</strong>
        {top.map(({ sensor, label, share, toward }) => <span key={sensor}>{label} {share}%{toward ? "" : " (반대 방향)"}</span>)}</p>
        : <p className="ops-panel-footnote">모델 기여도: 이 Cycle은 LDA 기여도 데이터가 없습니다 (판정 보류·정상 등).</p>}
      <p className="ops-panel-footnote">기여도 비중 = 센서별 |기여| ÷ 전체 합. 아래 표는 주요 모니터링 지표이고, 정상 기준은 안정 상태에서 네 구성품이 모두 정상인 표본의 평균입니다.</p>
      <table className="ops-table analysis-table component-evidence-table" aria-label="모니터링 지표와 정상 기준">
          <thead><tr><th scope="col">지표</th><th scope="col">현재 측정값</th><th scope="col">정상 기준</th><th scope="col">정상 대비</th></tr></thead>
          <tbody>{evidence.map(({ id, name, unit, decimals, current, baseline, minimum, maximum, count, unavailable }) => {
            const format = (value: number | undefined, fallback: string) =>
              value === undefined || !Number.isFinite(value) ? fallback : `${value.toFixed(decimals)} ${unit}`;
            const delta = current !== undefined && baseline !== undefined && Number.isFinite(current) ? current - baseline : undefined;
            return <tr key={id}><th scope="row">{name}{id !== "PS1_switch" && <small>{id}</small>}</th>
              <td>{format(current, unavailable)}</td>
              <td>{format(baseline, "미확보")}{count > 0 && <small>{format(minimum, "")} – {format(maximum, "")} · n={count}</small>}</td>
              <td>{delta === undefined ? "미산출" : delta === 0 ? "동일" : `${delta > 0 ? "증가 +" : "감소 −"}${format(Math.abs(delta), "")}`}</td>
            </tr>;
          })}</tbody>
      </table>
      {item.id === "valve" && <p className="ops-panel-footnote">전환 구간 평균은 5초 이상 10초 미만의 기존 1초 평균 표본이 확보된 Cycle에서만 계산합니다.</p>}
      {item.id === "accumulator" && <p className="ops-panel-footnote">온도 보정 압력은 미검증입니다. 측정 압력과 유온을 각각 표시합니다.</p>}
    </section>
  );
}

export function ComponentDetail({ item, rig, run, onSensors }: {
  item: ComponentState;
  rig: RigData;
  run: MaintenanceRun;
  onSensors: () => void;
}) {
  const event = activeMaintenanceAlerts(run).find(alert => alert.part === item.id);
  const reading = currentObservation(run)?.models[item.id];
  const hasModel = Boolean(run.modelVersion && !isExperimentalLabelFeed(run.modelVersion));
  const minutesPerCycle = run.timing?.minutesPerCycle ?? maintenanceConfig.minutesPerCycle;
  const inspectionDays = maintenanceConfig.inspectionInterval;
  const guide = rulGuide(item.id, reading, inspectionDays);
  // 대시보드·2주 리포트와 같은 화면 점검 순서 (12/12 방법 A)
  const screenRank = screenOrder(run).indexOf(item.id) + 1;
  // FR-31: 주의·위험 판정(보류 제외)에서 의심 원인과 확인 순서를 정비 지식 기반 참고로 보여 준다.
  const showChecks = hasModel && !reading?.held && (reading?.predicted === "caution" || reading?.predicted === "risk");

  return (
    <div className="page-content component-detail-page">
      <header className="detail-page-heading">
        <div>
          <Link className="text-link" to="/"><Icon name="back" size={16} />대시보드 돌아가기</Link>
          <h2>{item.name} <small>{item.english}</small></h2>
        </div>
        <button className="ops-text-link" onClick={onSensors}>센서 시계열 <Icon name="forward" size={15} /></button>
      </header>
      <div className="component-detail-grid live-component-detail">
        <section className="panel ops-panel component-detail-panel" aria-label="상태 요약">
          <h2>상태 요약</h2>
          <div className="detail-state-line">
            <span className={`ops-status ${item.severity}`}>{statusText[item.severity]}</span>
            <span>UCI 실험 등급 {stageText(item.value, item.unit)} · {item.description}</span>
          </div>
          <dl className="detail-stat-grid">
            <div><dt>점검 상태</dt><dd>{event ? event.deferred ? "작업자 보류" : event.scheduled ? "예정 점검" : "즉시점검" : "활성 점검 없음"}</dd></div>
            {event && <>
              <div><dt>이상 감지</dt><dd>가상 Cycle {event.cycle}</dd></div>
              <div><dt>감지 이후</dt><dd>{virtualDuration((rig.localCycle - event.cycle) * minutesPerCycle)}</dd></div>
            </>}
          </dl>
          <p className="ops-panel-footnote">{modelSource(run.modelVersion)}</p>
          {hasModel && <dl className="detail-stat-grid">
            <div><dt>모델 판정</dt><dd>{reading?.held ? "판정 보류" : reading?.predicted ? statusText[reading.predicted] : "미제공"}
              {reading?.lowConfidence && <small> · 신뢰도 낮음·참고</small>}</dd></div>
            {reading?.labelSeverity && <div><dt>실험 정답</dt><dd>{statusText[reading.labelSeverity]}
              {reading.label !== undefined && <small> · {stageText(reading.label, item.unit)}</small>}</dd></div>}
            {reading?.score !== undefined && <div><dt>이상 점수</dt><dd>{reading.score}</dd></div>}
            {reading?.health !== undefined && <div><dt>건강 지수</dt><dd>{reading.health}</dd></div>}
            {reading?.riskScore !== undefined && <div><dt>위험 점수</dt><dd>{reading.riskScore}<small> · 점검 {screenRank}위</small></dd></div>}
            {reading?.riskProbability !== undefined && !reading.held && <div><dt>위험 등급 확률</dt><dd>{Math.round(reading.riskProbability * 100)}%</dd></div>}
            {reading?.inspectionRecommended !== undefined && <div><dt>점검 권고</dt><dd>{reading.inspectionRecommended ? "권고" : "없음"}</dd></div>}
            <div><dt>잔여 수명</dt><dd>{guide.text}</dd></div>
            {guide.lower !== undefined && <div><dt>잔여 수명 하한</dt><dd>{guide.lower}일</dd></div>}
          </dl>}
          <dl className="detail-stat-grid">
            <div><dt>판정 신뢰도</dt><dd>{detailSpecs[item.id].confidence}</dd></div>
            <div><dt>점검 간격 제안</dt><dd>{guide.intervalText ?? "P-F 간격 미확보"}
              {guide.shorten && <small className="detail-shorten"> · 점검 주기 단축 권장 (현재 {inspectionDays}일)</small>}</dd></div>
          </dl>
          <p className="ops-panel-footnote">잔여 수명은 1 Cycle = 하루 1회 측정을 가정한 가상 일수입니다 (D13) · UCI 실험 장치 데이터 기반, 실제 설비 검증 전</p>
          {hasModel && reading?.held && <p className="ops-panel-footnote">냉각기가 위험으로 예측된 사이클이라 축압기 판정을 보류합니다. 냉각기를 먼저 점검합니다 (D12).</p>}
        </section>
        {showChecks && <section className="panel ops-panel component-detail-panel" aria-label="점검 체크리스트">
          <h2>점검 체크리스트 <small className="detail-checks-tag">정비 지식 기반 참고</small></h2>
          <p>{detailSpecs[item.id].reason}</p>
          <ol className="detail-checks">{detailSpecs[item.id].checks.map(check => <li key={check}>{check}</li>)}</ol>
          <p className="ops-panel-footnote">현장 확인 순서 예시입니다. 정비 담당자가 설비 상황에 맞게 확정합니다.</p>
        </section>}
        <EvidencePanel item={item} rig={rig} reading={hasModel ? reading : undefined} />
        <p className="detail-hypothesis-note">
          <strong>가설검증과 점검 근거</strong>
          <span>{hypothesis[item.id]}</span>
        </p>
      </div>
    </div>
  );
}
