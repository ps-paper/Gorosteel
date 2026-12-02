import { useState } from "react";
import { Icon } from "./Icons";
import { formatIndicator, indicators, linePath, representativeIndicators } from "./component-sensors";
import { recentCycleCount, recentRange } from "./sensor-statistics";
import { replayCycles } from "./uci-mapping";
import { RigPlaybackControls } from "./RigPlaybackControls";
import type { RigPlayback } from "./rig-playback";
import { equipment, sourceUrl, statusText } from "./monitoring";
import type { ComponentId, RigData, Severity } from "./monitoring";
import { actionableIncidents, rankedIncidents, scenarioLabels } from "./reconstructed-simulation";
import type { SimulationIncident } from "./reconstructed-simulation";

import { inspectionText, numberText, recoveryText } from "./SimulationInspection";
import { MaintenanceQueue } from "./MaintenanceConsole";
import { activeMaintenanceAlerts } from "./maintenance-simulation";
import type { MaintenanceController } from "./use-maintenance";

export function SimulationAlertList({ incidents, onIncident, filterable = false }: {
  incidents: SimulationIncident[]; onIncident: (event: SimulationIncident) => void; filterable?: boolean;
}) {
  const [sort, setSort] = useState("priority");
  const [component, setComponent] = useState("");
  const [status, setStatus] = useState("");
  const ranks = actionableIncidents(incidents);
  const ordered = rankedIncidents(incidents).filter(event => (!component || component === event.component) &&
    (!status || (status === "closed" ? !!event.resolved : status === "active" ? !event.resolved : event.inspection === status)));
  if (sort === "time") ordered.sort((a, b) => (b.raisedAt ?? 0) - (a.raisedAt ?? 0));
  if (sort === "severity") ordered.sort((a, b) => Number(b.type === "risk") - Number(a.type === "risk"));
  return <>{filterable && <div className="sim-actions">
    <label>정렬 <select value={sort} onChange={e => setSort(e.target.value)}>
      <option value="priority">점검 우선순위</option><option value="severity">경보 심각도</option><option value="time">발생 시간</option>
    </select></label>
    <label>구성품 <select value={component} onChange={e => setComponent(e.target.value)}>
      <option value="">전체</option>{equipment.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <label>처리 상태 <select value={status} onChange={e => setStatus(e.target.value)}>
      <option value="">전체</option><option value="active">활성</option><option value="closed">해제</option>
      {Object.entries(inspectionText).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
  </div>}<div className="ops-table-wrap" role="region" tabIndex={0} aria-label="시뮬레이션 경보 이력">
    <table className="ops-table">
      <thead><tr><th>순위 / 경보 유형</th><th>구성품</th><th>발생 Cycle</th><th>시나리오 및 실행 ID</th><th>경보·점검 상태</th></tr></thead>
      <tbody>{ordered.map(event => <tr key={event.id}>
        <td>{ranks.includes(event) && `${ranks.indexOf(event) + 1} · `}<span className={event.type === "risk" ? "replay-risk" : "replay-warning"}>{event.origin === "scenario-caution" && event.type === "early" ? "시나리오 주의 알림" : event.type === "risk" ? "위험 알림" : "조기경보"}</span></td>
        <td><button className="ops-table-link" onClick={() => onIncident(event)}>{equipment.find(item => item.id === event.component)?.name}</button></td>
        <td>시뮬레이션 {event.cycle} · 원본 {event.source}
          {event.earlyCycle && event.riskCycle && <small>위험 상향 {event.riskCycle} · 원본 {event.riskSource}</small>}</td>
        <td>{scenarioLabels[event.scenario]}<small>{event.runId}</small></td>
        <td>{event.acknowledged ? "확인됨" : "미확인"} · {event.resolved ? "조건 해소" : "조건 지속"} · {inspectionText[event.inspection]}{event.recovery && <small>{recoveryText[event.recovery]}</small>}{filterable && <small>발생 점수 {numberText(event.score)} · 현재 {numberText(event.latest?.score)}</small>}</td>
      </tr>)}
      {!ordered.length && <tr><td colSpan={5}>시뮬레이션에서 발생한 경보가 없습니다.</td></tr>}</tbody>
    </table>
  </div></>;
}

function StatusBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`ops-status ${severity}`}>
      <i aria-hidden="true" />
      {statusText[severity]}
    </span>
  );
}

function KeySensorCard({ item, cycle, onOpen }: {
  item: RigData["components"][number];
  cycle: number;
  onOpen: () => void;
}) {
  const indicator = representativeIndicators[item.id];
  const { start, end } = recentRange(cycle);
  const values = replayCycles.slice(start - 1, end).map(row => row.features[indicator]);
  const observed = values.filter(Number.isFinite);
  const current = values.at(-1);
  const low = Math.min(...observed);
  const high = Math.max(...observed);
  const x = (index: number) => 5 + index / Math.max(1, values.length - 1) * 170;
  const y = (value: number) => high === low ? 20 : 34 - (value - low) / (high - low) * 28;
  const label = item.id === "pump" ? "효율 계수" : indicators[indicator].name;
  return (
    <button type="button" className="key-sensor-card" onClick={onOpen} aria-label={`${item.name} ${label} 상세 분석`}>
      <span className="ops-metric-label"><Icon name={item.id} size={16} />{item.name}</span>
      <span className="key-sensor-title">{label} · {indicator}</span>
      <strong>{formatIndicator(indicator, current)}</strong>
      <svg viewBox="0 0 180 40" role="img" aria-label={`Cycle ${start}–${end} 추이`}>
        <path d={linePath(values, x, y)} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        {current !== undefined && Number.isFinite(current) && <circle cx={x(values.length - 1)} cy={y(current)} r="2.8" fill="currentColor" />}
      </svg>
      <span className="key-sensor-range">Cycle {start}–{end} <Icon name="right" size={14} /></span>
    </button>
  );
}

export function DashboardOverview({
  rig: selectedRig,
  playback,
  onAlerts,
  maintenance,
  incidents,
  onIncident,
  trendComponent,
  onTrendComponent,
  onDetail,
}: {
  rig: RigData;
  playback: RigPlayback;
  onAlerts: () => void;
  maintenance: MaintenanceController;
  incidents: SimulationIncident[];
  onIncident: (event: SimulationIncident) => void;
  trendComponent: ComponentId;
  onTrendComponent: (id: ComponentId) => void;
  onDetail: (id: ComponentId) => void;
}) {
  const active = activeMaintenanceAlerts(maintenance.current);
  const reconstructedAlerts = incidents.filter(event => event.resolved === undefined);

  return (
    <div className="page-content home-content ops-overview">
      <section className="ops-summary" aria-label="설비 현황 요약">
        <div className="ops-equipment-brief">
          <span className="ops-equipment-mark" aria-hidden="true">
            <Icon name="cube" size={28} />
          </span>
          <div className="ops-brief-copy">
            <h2>유압 설비 <span>/ UCI 실험 데이터</span></h2>
            <dl>
              <div><dt>설비</dt><dd>{selectedRig.rigId} · Cycle {selectedRig.localCycle} / {selectedRig.totalCycles}</dd></div>
              <div><dt>데이터 구분</dt><dd>60초 실험 사이클</dd></div>
            </dl>
          </div>
          <a className="ops-source-link" href={sourceUrl} target="_blank" rel="noreferrer">
            UCI 출처 <Icon name="external" size={14} />
          </a>
        </div>
        <section className="ops-metrics ops-component-metrics" aria-labelledby="ops-component-title">
          <h2 id="ops-component-title">구성품별 상태 모니터링</h2>
          {selectedRig.components.map(item => (
            <button type="button" key={item.id}
              className={`ops-metric ops-component-metric ${item.severity}`}
              aria-pressed={item.id === trendComponent}
              onClick={() => onDetail(item.id)}>
              <span className="ops-metric-label"><Icon name={item.id} size={18} />{item.name}</span>
              <StatusBadge severity={item.severity} />
              <span className="ops-metric-value">{item.value}<small>{item.unit}</small></span>
              <span className="ops-metric-detail">{item.metric} · {item.description}</span>
            </button>
          ))}
          <p className="ops-panel-footnote">현재 UCI 실험 열화 단계입니다. 구성품을 선택하면 건강 지수와 점검 내용을 확인할 수 있습니다.</p>
        </section>
      </section>

      <div className="sim-rig-controls sim-actions">
        <RigPlaybackControls rig={selectedRig.rigId} playback={playback} />
      </div>
      <section className="panel ops-panel" aria-labelledby="key-sensors-title">
        <div className="ops-panel-heading"><div>
          <h2 id="key-sensors-title">핵심 센서 모니터링</h2>
          <p>현재 Cycle까지 최근 {recentCycleCount}개 · 구성품 등급은 UCI 실험 라벨 기준</p>
        </div></div>
        <div className="key-sensor-grid">
          {selectedRig.components.map(item => (
            <KeySensorCard key={item.id} item={item} cycle={selectedRig.localCycle} onOpen={() => onTrendComponent(item.id)} />
          ))}
        </div>
      </section>
        <section className="panel ops-panel ops-events" aria-labelledby="ops-events-title">
          <div className="ops-panel-heading">
            <div>
              <h2 id="ops-events-title">시뮬레이션 경보 요약</h2>
              <p>점검 필요 {active.length}건 · 미확인 {active.filter(event => !event.acknowledged).length}건</p>
            </div>
            <button className="ops-text-link" onClick={onAlerts}>알림 센터 <Icon name="forward" size={15} /></button>
          </div>
          <MaintenanceQueue controller={maintenance} limit={3} readOnly />
          {reconstructedAlerts.length > 0 && <div>
            <h3>재구성 조기경보</h3>
            <SimulationAlertList incidents={reconstructedAlerts} onIncident={onIncident} />
          </div>}
        </section>
    </div>
  );
}
