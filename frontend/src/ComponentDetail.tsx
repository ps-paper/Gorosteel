import { useState } from "react";
import { Link } from "react-router";
import { Icon } from "./Icons";
import { detailSpecs, healthIndex, monitoringEvidence } from "./component-detail";
import { classify, statusText } from "./monitoring";
import type { ComponentState, RigData } from "./monitoring";
import { stageText } from "./sensor-statistics";
import { severityColors } from "./severity-colors";
import { getRigCycle, replayCycles } from "./uci-mapping";

type Limits = NonNullable<(typeof detailSpecs)[keyof typeof detailSpecs]["limits"]>;
const healthText = (value: number | undefined) => value === undefined ? "미산출" : value.toFixed(3);
const healthY = (value: number) => 128 - value * 108;

function ThresholdLines({ limits, right }: { limits: Limits | null; right: number }) {
  return limits && (["p", "f"] as const).map(key => (
    <g key={key}>
      <line x1="48" x2={right} y1={healthY(limits[key])} y2={healthY(limits[key])}
        stroke={severityColors[key === "p" ? "caution" : "risk"]} strokeDasharray="5 4" />
      <text x={right + 5} y={healthY(limits[key]) + 4}>{key.toUpperCase()} {limits[key]}</text>
    </g>
  ));
}

function HealthAxis({ right }: { right: number }) {
  return [0, .5, 1].map(value => (
    <g key={value}>
      <line x1="48" x2={right} y1={healthY(value)} y2={healthY(value)} className="sim-gridline" />
      <text x="41" y={healthY(value) + 4} textAnchor="end">{value}</text>
    </g>
  ));
}

function StatusPill({ item }: { item: ComponentState }) {
  return <span className={`ops-status ${item.severity}`}><i aria-hidden="true" />{item.description ? statusText[item.severity] : "미확보"}</span>;
}

function PhasePanel({ item, rul }: { item: ComponentState; rul: string }) {
  const { limits, levels } = detailSpecs[item.id];
  const x = (index: number) => 56 + (index + .5) * (322 / levels.length);
  return (
    <section className="panel ops-panel component-detail-panel" aria-label={limits ? "P-F 곡선" : "냉각기 실험 열화 단계"}>
      <h2>{limits ? "P-F 기준과 현재 위치" : "냉각기 실험 열화 단계"}</h2>
      <p className="ops-panel-footnote">{limits ? "설계 기준선 · X축은 시간 대신 UCI 실험 등급" : "잔여 수명 미검증"}</p>
      <svg className="detail-health-plot" viewBox="0 0 470 164" role="img" aria-label="실험 등급별 건강 지수 및 현재 위치">
        <HealthAxis right={380} />
        {levels.map((label, index) => {
          const severity = classify(item, label);
          const current = label === item.value;
          const color = severityColors[severity];
          const value = healthIndex(item.id, label)!;
          return <g key={label}>
            <rect x={x(index) - 32} y="20" width="64" height="108" fill={color} opacity={current ? ".28" : ".11"} rx="5" />
            <circle cx={x(index)} cy={healthY(value)} r={current ? 6 : 3} fill={current ? "var(--blue-text)" : "var(--muted)"} />
            <text x={x(index)} y="145" textAnchor="middle">{stageText(label, item.unit)}</text>
            <text x={x(index)} y="159" textAnchor="middle">{current ? `${statusText[severity]} · 현재` : statusText[severity]}</text>
          </g>;
        })}
        {limits && <polyline points={levels.map((label, index) => `${x(index)},${healthY(healthIndex(item.id, label)!)}`).join(" ")}
          fill="none" stroke="var(--blue-text)" strokeWidth="1.5" opacity=".65" />}
        <ThresholdLines limits={limits} right={380} />
      </svg>
      <dl className="detail-stat-grid">
        {limits && <div><dt>예상 잔여 Cycle</dt><dd>{rul}</dd></div>}
        <div><dt>설계 점검 주기</dt><dd>14일</dd></div>
        <div><dt>다음 점검까지 남은 기간</dt><dd>미산출</dd></div>
        {limits && <div><dt>다음 점검 전 F 도달</dt><dd>판단 보류</dd></div>}
      </dl>
      {limits && <p className="ops-panel-footnote">
        설계 메모상 검토 궤적 {limits.trajectories}개{item.id === "accumulator" && " · 참고용"}.
        F는 프로젝트의 열화 위험 기준입니다. 파란 선은 실험 등급의 건강 지수를 연결합니다. 운전 일수 환산과 예측 궤적은 미검증입니다.
      </p>}
    </section>
  );
}

function HealthTrend({ item, rig }: { item: ComponentState; rig: RigData }) {
  const [width, setWidth] = useState(60);
  const [hover, setHover] = useState<number | null>(null);
  const { limits } = detailSpecs[item.id];
  const start = Math.max(1, rig.localCycle - width + 1);
  const index = rig.components.findIndex(part => part.id === item.id);
  const values = replayCycles.slice(start - 1, rig.localCycle).map(row => {
    const label = row.labels[index];
    const health = healthIndex(item.id, label);
    return { cycle: row.id + 1, health, severity: health === undefined ? undefined : classify(item, label) };
  });
  const x = (cycle: number) => start === rig.localCycle ? 222 : 48 + (cycle - start) / (rig.localCycle - start) * 348;
  const current = values.at(-1);
  const inspected = (hover === null ? undefined : values[hover - start]) ?? current;
  return (
    <section className="panel ops-panel component-detail-panel" aria-label="건강 지수 추세">
      <div className="ops-panel-heading"><div>
        <h2>건강 지수 추세</h2>
        <p>실험 상태 기반 건강 지수 · 원본 Cycle 순서</p>
      </div>
        <label className="analysis-select">조회 범위
          <select value={width} onChange={event => { setWidth(Number(event.target.value)); setHover(null); }}>
            {[15, 30, 60, 120].map(count => <option key={count} value={count}>최근 {count}개</option>)}
          </select>
        </label>
      </div>
      <svg className="detail-health-plot" viewBox="0 0 480 161" role="img" aria-label={`건강 지수 Cycle ${start}–${rig.localCycle}`}>
        <HealthAxis right={396} />
        <ThresholdLines limits={limits} right={396} />
        {values.map(({ cycle, health, severity }, i) => {
          const previous = values[i - 1];
          const size = 348 / Math.max(1, values.length - 1);
          return <g key={cycle}>
            {severity && <rect x={Math.max(48, x(cycle) - size / 2)} y="132" width={Math.min(396, x(cycle) + size / 2) - Math.max(48, x(cycle) - size / 2)} height="6" fill={severityColors[severity]} />}
            {health !== undefined && previous?.health !== undefined && <line x1={x(previous.cycle)} y1={healthY(previous.health)}
              x2={x(cycle)} y2={healthY(health)} stroke="var(--blue-text)" strokeWidth="1.5" />}
          </g>;
        })}
        <line x1={x(rig.localCycle)} x2={x(rig.localCycle)} y1="20" y2="138" stroke="var(--blue-text)" strokeDasharray="3 3" />
        {current?.health !== undefined && <circle cx={x(current.cycle)} cy={healthY(current.health)} r="4" fill="var(--blue-text)" />}
        {inspected && inspected.cycle !== rig.localCycle && <line x1={x(inspected.cycle)} x2={x(inspected.cycle)} y1="20" y2="128" stroke="var(--muted)" />}
        <text x={start === rig.localCycle ? 222 : 48} y="156" textAnchor={start === rig.localCycle ? "middle" : "start"}>Cycle {start}</text>
        {start !== rig.localCycle && <text x="396" y="156" textAnchor="end">Cycle {rig.localCycle}</text>}
        <rect x="48" y="20" width="348" height="118" fill="transparent" className="indicator-inspect-area"
          onPointerMove={event => {
            const bounds = event.currentTarget.getBoundingClientRect();
            const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
            setHover(start + Math.round(fraction * (rig.localCycle - start)));
          }} onPointerLeave={() => setHover(null)} />
      </svg>
      <p className="detail-trend-value">{inspected?.cycle === rig.localCycle ? "현재 " : ""}Cycle {inspected?.cycle} · {healthText(inspected?.health)}</p>
      <p className="ops-panel-footnote">색 띠는 원본 실험 상태를 표시합니다. 변화는 시험 조건을 바꾼 기록으로 해석합니다.</p>
    </section>
  );
}

function EvidencePanel({ item, rig }: { item: ComponentState; rig: RigData }) {
  const source = getRigCycle(rig.rigId, rig.localCycle)!;
  const evidence = monitoringEvidence(item.id, source);
  return (
    <section className="panel ops-panel component-detail-panel" aria-label="판단 근거">
      <h2>판단 근거</h2>
      <p>{detailSpecs[item.id].evidenceNote}</p>
      <p className="ops-panel-footnote">주요 모니터링 지표 · 모델 기여도 미산출. 정상 기준은 안정 상태이며 네 구성품이 모두 정상인 표본의 평균입니다.</p>
      <div className="analysis-table-scroll" role="region" tabIndex={0} aria-label="모니터링 지표와 정상 기준">
        <table className="ops-table analysis-table">
          <thead><tr><th scope="col">지표</th><th scope="col">현재 측정값</th><th scope="col">정상 기준</th><th scope="col">정상 대비</th></tr></thead>
          <tbody>{evidence.map(({ id, name, unit, decimals, current, baseline, count, unavailable }) => {
            const format = (value: number | undefined, fallback: string) =>
              value === undefined || !Number.isFinite(value) ? fallback : `${value.toFixed(decimals)} ${unit}`;
            const delta = current !== undefined && baseline !== undefined && Number.isFinite(current) ? current - baseline : undefined;
            return <tr key={id}><th scope="row">{name}{id !== "PS1_switch" && <small>{id}</small>}</th>
              <td>{format(current, unavailable)}</td>
              <td>{format(baseline, "미확보")}{count > 0 && <small>n={count}</small>}</td>
              <td>{delta === undefined ? "미산출" : delta === 0 ? "동일" : `${delta > 0 ? "증가 +" : "감소 −"}${format(Math.abs(delta), "")}`}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {item.id === "valve" && <p className="ops-panel-footnote">전환 구간 평균은 5초 이상 10초 미만의 기존 1초 평균 표본이 확보된 Cycle에서만 계산합니다.</p>}
      {item.id === "accumulator" && <p className="ops-panel-footnote">온도 보정 압력은 미검증입니다. 측정 압력과 유온을 각각 표시합니다.</p>}
    </section>
  );
}

export function ComponentDetail({ item, rig, onSensors }: {
  item: ComponentState;
  rig: RigData;
  onSensors: () => void;
}) {
  const spec = detailSpecs[item.id];
  const health = healthIndex(item.id, item.value);
  const coolerRisk = item.id === "accumulator" && rig.components.some(part => part.id === "cooler" && part.severity === "risk");
  const rul = coolerRisk ? "판단 보류" : "미산출";
  return (
    <div className="page-content component-detail-page">
      <header className="detail-page-heading">
        <div>
          <Link className="text-link" to="/equipment"><Icon name="back" size={16} />전체 회로 돌아가기</Link>
          <h2>{item.name} <small>{item.english}</small></h2>
        </div>
        <div className="detail-confidence">
          <strong>문서상 진단 신뢰도 · {spec.confidence}</strong>
          <span>개별 모델 예측 확률 · 미산출</span>
        </div>
      </header>
      <div className="component-detail-grid">
        <section className="panel ops-panel component-detail-panel" aria-label="상태 요약">
          <h2>상태 요약</h2>
          <div className="detail-state-line"><Icon name={item.id} size={21} /><strong>{item.name}</strong><StatusPill item={item} /></div>
          <p className="ops-panel-footnote">{rig.rigId} · Cycle {rig.localCycle} / {rig.totalCycles}</p>
          <p>{item.description ?? "실험 상태 미확보"}{health !== undefined && ` · ${stageText(item.value, item.unit)}`}</p>
          <div className="detail-health-meter">
            <label htmlFor="detail-health-meter">실험 상태 기반 건강 지수 <strong>{healthText(health)}</strong></label>
            {health !== undefined && <progress id="detail-health-meter" max="1" value={health} />}
            <p className="ops-panel-footnote">0은 실험 최저 등급, 1은 정상 등급입니다.</p>
          </div>
          <dl className="detail-stat-grid">
            {spec.limits && <div><dt>예상 잔여 수명</dt><dd>{rul}</dd></div>}
            <div><dt>문서상 진단 신뢰도</dt><dd>{spec.confidence}</dd></div>
          </dl>
          {!spec.limits && <p className="ops-panel-footnote">잔여 수명 미검증</p>}
          {item.id === "accumulator" && <p className="detail-review-note"><strong>신뢰도 낮음, 직접 측정 권장</strong>
            {coolerRisk && <span>RUL 판단 보류 · 냉각기 열화에 따른 유온 변화 영향 가능성</span>}
          </p>}
        </section>
        <PhasePanel item={item} rul={rul} />
        <EvidencePanel item={item} rig={rig} />
        <HealthTrend key={item.id} item={item} rig={rig} />
        <section className="panel ops-panel component-detail-panel detail-checklist" aria-label="점검 체크리스트">
          <div className="ops-panel-heading">
            <div><h2>점검 체크리스트</h2><p>정비 지식 기반 참고 안내</p></div>
            <button className="ops-text-link" onClick={onSensors}>센서 시계열 분석 <Icon name="forward" size={15} /></button>
          </div>
          {item.severity !== "normal" && health !== undefined ? <>
            <p>{spec.reason}</p>
            <ol>{spec.checks.map(check => <li key={check}>{check}</li>)}</ol>
          </> : <p>{health === undefined ? "실험 상태를 확인한 뒤 점검 항목을 검토하세요." : "정기 점검을 유지합니다."}</p>}
          <p className="ops-panel-footnote">실제 점검은 설비 제조사의 정비 매뉴얼과 현장 안전 절차에 따라 수행하세요.</p>
        </section>
      </div>
    </div>
  );
}
