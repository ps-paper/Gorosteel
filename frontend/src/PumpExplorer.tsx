import { useMemo, useRef, useState } from "react";
import { PumpViewport, pumpElapsed } from "./PumpViewport";
import type { PumpCameraLink, PumpClock } from "./PumpViewport";
import { pumpParts } from "./pump-model";
import { ModelEvidenceCharts, ModelReference } from "./ModelReference";
import type { ReferenceReading } from "./simulation-model-feed";
import { formatIndicator } from "./component-sensors";
import { equipment, statusText } from "./monitoring";
import type { ComponentState, RigData } from "./monitoring";
import { getRigCycle, replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";
import { summarize } from "./sensor-statistics";
import fs1Saturation from "./uci-fs1-saturation.json";

const coreSensors = [
  { id: "FS1_mean", label: "유량 평균", group: [6.60, 5.79, 5.61], drops: [12.3, 15.0], effect: "0.730" },
  { id: "SE_mean", label: "효율 계수", group: [68.26, 59.39, 57.12], drops: [13.0, 16.3], effect: "0.734" },
] as const;
const auxiliary = [
  { id: "PS1_mean", label: "시스템 압력" },
  { id: "EPS1_mean", label: "모터 전력" },
  { id: "TS1_mean", label: "유온 (TS1)" },
] as const;
const pumpIndex = equipment.findIndex(item => item.id === "pump");
const stableNormalPump = replayCycles.filter(row => row.labels[equipment.length] === 0 && row.labels[pumpIndex] === 0);

function compareSensors(row: ReplayCycle | undefined) {
  const matched = row ? stableNormalPump.filter(sample => sample.id !== row.id &&
    equipment.every((_, index) => index === pumpIndex || sample.labels[index] === row.labels[index])) : [];
  return coreSensors.map(sensor => {
    const { count = 0, mean, min, max } = summarize(matched.map(sample => sample.features[sensor.id])) ?? {};
    const current = row?.features[sensor.id];
    const delta = Number.isFinite(current) && current !== undefined && mean !== undefined ? current - mean : undefined;
    const position = min === undefined || max === undefined || current === undefined || !Number.isFinite(current)
      ? "범위 비교 미산출"
      : current < min ? "참조 범위 하회" : current > max ? "참조 범위 상회" : "참조 범위 이내";
    return { ...sensor, current, mean, delta, min, max, count, position };
  });
}

function SensorEvidence({ row, item, reference, retrospective }: {
  row: ReplayCycle | undefined; item: ComponentState; reference?: ReferenceReading; retrospective?: boolean;
}) {
  const evidence = useMemo(() => compareSensors(row), [row]);
  const saturation = row ? fs1Saturation[row.id] : undefined;
  const observed = auxiliary.filter(({ id }) => Number.isFinite(row?.features[id]))
    .map(({ id, label }) => `${label} ${formatIndicator(id, row?.features[id])}`);
  if (saturation !== undefined) observed.push(`FS1 포화 ${saturation}회`);
  return <div className="pump-evidence">
    <h3>열화 판단 근거</h3>
    <ModelReference reference={reference} retrospective={retrospective} />
    <ModelEvidenceCharts reference={reference} />
    <p className="ops-panel-footnote">원본 Cycle {row ? row.id + 1 : "미확보"} · UCI 재생 데이터의 센서 관측값. 정상 참조는 냉각기·밸브·축압기 등급이 같은 안정 표본 중 펌프 등급이 0인 표본입니다. 현재 사이클은 비교 집단에서 제외합니다.</p>
    <div className="pump-metrics">
      {evidence.map(({ id, label, current, mean, delta, min, max, count, position }) =>
        <article key={id} className="pump-metric">
          <h4>{label} <small>{id}</small></h4>
          <dl>
            <div><dt>현재 관측값</dt><dd>{formatIndicator(id, current)}</dd></div>
            <div><dt>정상 참조 평균</dt><dd>{mean === undefined ? "참조 미확보" : formatIndicator(id, mean)}</dd></div>
            <div><dt>정상 대비 편차</dt><dd>{delta === undefined ? "미산출" : Math.abs(delta) < 0.005 ? "0.00 (표시 정밀도)" : `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)} ${id === "SE_mean" ? "%p" : "L/min"}`}</dd></div>
          </dl>
          <p>{position}</p>
          <details><summary>정상 참조 범위 및 표본 수</summary>
            <p>{count ? `${formatIndicator(id, min)} ~ ${formatIndicator(id, max)} · n=${count}` : "참조 표본 없음 · n=0"}</p>
            <p>참조 표본에서 관측한 최솟값~최댓값입니다. 고장 판정 임계값은 미설정입니다.</p>
          </details>
        </article>)}
    </div>
    <p>{evidence.map(({ label, delta, position }) =>
      `${label}: ${delta === undefined ? "평균 비교 미산출" : Math.abs(delta) < 0.005 ? "정상 참조 평균과 비슷함" : delta < 0 ? "정상 참조 평균보다 낮음" : "정상 참조 평균보다 높음"} (${position})`).join(" · ")}</p>
    {row && row.labels[pumpIndex] > 0 && evidence.some(({ delta }) => delta !== undefined && delta >= -0.005) &&
      <p>누설 실험 등급과 별개로, 정상 참조 평균 수준을 유지하거나 이를 웃도는 지표가 있습니다.</p>}
    {row?.labels[pumpIndex] === 0 && evidence.some(({ position }) => position === "참조 범위 하회" || position === "참조 범위 상회") &&
      <p>정상 실험 등급에서 참조 범위를 벗어난 관측값이 있습니다.</p>}
    {observed.length > 0 && <p className="ops-panel-footnote">보조 지표 · {observed.join(" · ")}</p>}
    <div className="pump-hypothesis">
      <h4>가설검증 H02 · 누설이 심해지면 유량과 효율이 떨어질까?</h4>
      <p>정상, 약한 누설, 심한 누설의 실험 데이터를 비교했습니다. 누설이 심한 그룹일수록 유량과 효율 계수의 평균이 낮았습니다. 그래서 펌프 경보를 확인할 때 두 지표를 먼저 봅니다.</p>
      <p className="ops-panel-footnote">아래 표는 그룹별 실험 평균입니다. 위 센서 카드는 화면에 표시된 Cycle의 측정값을 같은 조건의 정상 표본과 비교합니다.</p>
      <div className="analysis-table-scroll">
        <table className="ops-table">
          <thead><tr><th scope="col">지표</th><th scope="col">정상</th><th scope="col">약한 누설</th><th scope="col">심한 누설</th></tr></thead>
          <tbody>{coreSensors.map(({ id, label, group, drops }) => <tr key={id}>
            <th scope="row">{label} <small>{id}</small></th>
            {group.map((value, index) => <td key={index}>{formatIndicator(id, value)}{index > 0 && <small>정상 대비 −{drops[index - 1].toFixed(1)}%</small>}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <details><summary>검정 통계 및 보조 가설</summary>
        <p><strong>H02 · 유량과 효율의 차이가 뚜렷했나요?</strong> 두 지표 모두 누설 등급에 따른 차이가 컸습니다. 정상 1,221건, 약한 누설 492건, 심한 누설 492건을 비교했습니다. 표의 평균은 실험 결과를 요약한 값입니다.</p>
        <p className="ops-panel-footnote">Kruskal–Wallis 검정, Holm 보정 후 두 지표 모두 p &lt; 0.001. 그룹 차이의 크기(ε²)는 유량 0.730, 효율 0.734입니다.</p>
        <p><strong>H12 · 유량 센서가 최댓값에 닿는 횟수도 도움이 되나요?</strong> 펌프 누설 등급에 따른 차이는 작았습니다(ε² = 0.031). 누설 판단에는 유량 평균을 먼저 확인합니다.</p>
        <p><strong>H13 · 모터 전력의 반복 패턴은 어떤가요?</strong> 누설 등급에 따른 차이가 작았습니다(ε² = 0.008~0.019). 모터 전력은 유량과 효율을 확인한 뒤 보조로 살펴봅니다.</p>
      </details>
    </div>
    {item.severity !== "normal" && item.description && <p>점검 안내 · {item.severity === "risk" ? "우선 점검" : "예방 점검"} · {item.action}</p>}
  </div>;
}

export function PumpExplorer({ rig, item, alertComparison, reference, retrospective, hideStructure }: {
  rig: RigData; item: ComponentState; alertComparison?: 1 | 2; reference?: ReferenceReading; retrospective?: boolean; hideStructure?: boolean;
}) {
  const [selected, setSelected] = useState<number>();
  const [exploded, setExploded] = useState(false);
  const [framing, setFraming] = useState<"auto" | "whole" | "manual">(alertComparison ? "whole" : "auto");
  const [cameraRevision, setCameraRevision] = useState(0);
  const [comparison, setComparison] = useState<0 | 1 | 2>(alertComparison ?? 0);
  const [analysisExploded, setAnalysisExploded] = useState(false);
  const [clock, setClock] = useState<PumpClock>(() => ({
    anchor: performance.now(), elapsed: 0, rate: 1,
    playing: true,
  }));
  const cameraLink = useRef<PumpCameraLink>({});

  function updateClock(update: Partial<PumpClock>) {
    const now = performance.now();
    setClock(previous => ({ ...previous, elapsed: pumpElapsed(previous, now), anchor: now, ...update }));
  }
  function frameView(view: typeof framing) {
    cameraLink.current.pose = undefined;
    cameraLink.current.owner = undefined;
    setFraming(view);
    setCameraRevision(previous => previous + 1);
  }
  const row = getRigCycle(rig.rigId, rig.sourceCycleId + 1);
  const grade = row?.labels[pumpIndex];
  const comparisonGrade = comparison || grade;
  const compare = comparisonGrade === 1 || comparisonGrade === 2;
  const analysisView = {
    mode: "sequence" as const, clock, exploded: analysisExploded, framing, resetCamera: cameraRevision,
    cameraLink: compare ? cameraLink.current : undefined,
    onManualCamera: () => setFraming("manual"),
  };
  return <div className="pump-explorer">
    {!alertComparison && !hideStructure && <section className="pump-grid" aria-label="유압 펌프 내부 구조">
      <figure className="pump-figure">
        <PumpViewport selected={selected} onSelect={setSelected} exploded={exploded} />
        <figcaption className="pump-structure-caption">
          {selected === undefined
            ? "외접 기어 펌프 교육용 개념 모델 · 드래그 또는 방향키로 이동 · 휠로 확대"
            : <strong><i aria-hidden="true" />선택 부품 · {pumpParts[selected].name}</strong>}
        </figcaption>
      </figure>
      <div className="panel ops-panel pump-parts">
        <h3>내부 구성품</h3>
        <div className="pump-actions" role="group" aria-label="펌프 구조 보기">
          <button type="button" className="secondary-button" aria-pressed={exploded} onClick={() => setExploded(!exploded)}>분해 보기</button>
        </div>
        <ul className="factory-part-list">{pumpParts.map(({ name }, index) => <li key={name}>
          <button className="factory-part-option" aria-pressed={selected === index} onClick={() => setSelected(index)}>
            {name}
          </button>
        </li>)}</ul>
        <div aria-live="polite" className="pump-part-description">
          {selected === undefined
            ? <p>상단 파란 포트는 저압 흡입구, 하단 붉은 포트는 고압 토출구입니다.</p>
            : <><strong>{pumpParts[selected].name}</strong><p>{pumpParts[selected].desc}</p></>}
        </div>
        {selected !== undefined && <button className="secondary-button" onClick={() => setSelected(undefined)}>전체 구조 보기</button>}
      </div>
    </section>}
    <section className="panel ops-panel pump-analysis" aria-labelledby="pump-analysis-heading">
      <header className="ops-panel-heading">
        <div><h2 id="pump-analysis-heading">내부 누설 열화 분석</h2>
          <p>기어 및 하우징 사이의 내부 누설 발생 원리와 센서 데이터 기반 판단 근거</p>
        </div>
        <span className={`ops-status ${item.description ? item.severity : "observe"}`}>
          <i aria-hidden="true" />{item.description ? statusText[item.severity] : "미확보"}
        </span>
      </header>
      <p>{alertComparison ? "알림 시점 · " : ""}UCI 원본 Cycle {rig.sourceCycleId + 1} · 실험 라벨 {grade ?? "미확보"}{item.description && ` · ${item.description}`}</p>
      <div className="pump-actions pump-playback" role="group" aria-label="누설 애니메이션 제어">
        <button className="secondary-button" onClick={() => updateClock({ playing: !clock.playing })}>{clock.playing ? "일시정지" : "재생"}</button>
        <button className="secondary-button" onClick={() => { updateClock({ elapsed: 0, playing: true }); frameView(compare ? "whole" : "auto"); }}>처음부터 재생</button>
        <label className="analysis-select">배속
          <select value={clock.rate} onChange={event => updateClock({ rate: Number(event.target.value) })}>
            {[0.5, 1, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
          </select>
        </label>
        {!alertComparison && <label className="analysis-select">비교 보기
          <select value={comparison} onChange={event => {
            const value = event.target.value;
            setComparison(value === "1" ? 1 : value === "2" ? 2 : 0);
            frameView(value === "0" && grade !== 1 && grade !== 2 ? "auto" : "whole");
          }}>
            <option value="0">현재 사이클</option>
            <option value="1">정상–주의</option>
            <option value="2">정상–위험</option>
          </select>
        </label>}
        <button type="button" className="secondary-button" aria-pressed={analysisExploded} onClick={() => {
          setAnalysisExploded(previous => !previous);
          frameView(compare ? "whole" : "auto");
        }}>분해 보기</button>
      </div>
      <div className={compare ? "pump-analysis-grid pump-comparison" : "pump-grid pump-analysis-grid"}>
        <div>
          <div className={compare ? "pump-compare-views" : undefined}>
            <figure className="pump-figure">
              <PumpViewport {...analysisView} grade={0} />
              <figcaption>정상 유압 흐름 · 흡입구 → 토출구</figcaption>
            </figure>
            {compare && <figure className="pump-figure">
              <PumpViewport {...analysisView} grade={comparisonGrade} />
              <figcaption>{alertComparison ? "알림 상태 · " : comparison === 0 ? "현재 사이클 · " : ""}
                {comparisonGrade === 1 ? "주의 · 노란색 역류 · 얇은 유막" : "위험 · 빨간색 역류 · 두꺼운 유막"}</figcaption>
            </figure>}
          </div>
          {compare ? <p className="ops-panel-footnote">파란색은 흡입구에서 토출구로 가는 정상 흐름입니다. {comparisonGrade === 1 ? "노란색" : "빨간색"}은 반대 방향으로 흐르는 내부 역류입니다.</p>
            : <p className="pump-animation-caption">{grade === undefined
              ? "현재 사이클의 누설 등급을 확인할 수 없어 정상 유압 흐름을 보여줍니다."
              : "파란색 알갱이는 위쪽 저압 흡입구에서 아래쪽 고압 토출구로 이동합니다."}</p>}
          {compare &&
            <small>역류와 유막 축적의 정도를 비교할 수 있도록 시각적으로 과장했습니다.</small>}
        </div>
        <div className="pump-mechanism">
          <h3>내부 누설 발생 원리</h3>
          <p>내부 누설은 고압측 작동유가 펌프 내부의 간극을 통해 저압측으로 되돌아가는 현상입니다. 정상 설계 간극에서도 소량의 역류가 생길 수 있습니다.</p>
          <p className="ops-panel-footnote">움직이는 알갱이는 작동유를, 내부 표면에 남은 색은 역류로 쌓인 유막을 나타냅니다.</p>
          <h4>누설의 원인과 영향</h4>
          <p><strong>원인</strong> · 부품이 마모되어 틈이 넓어지면 작동유가 그 틈으로 더 많이 되돌아갈 수 있습니다. 오일 오염이나 윤활 부족은 마모를 키울 수 있습니다.</p>
          <p><strong>영향</strong> · 펌프 밖으로 보내는 오일이 줄어들어 효율이 떨어지고 오일 온도가 올라갈 수 있습니다.</p>
        </div>
      </div>
      <SensorEvidence row={row} item={item} reference={reference} retrospective={retrospective} />
      <p className="ops-panel-footnote">본 애니메이션은 유압 펌프 내부 누설의 발생 원리와 상태별 차이를 설명하기 위한 교육용 3D 시각화입니다. 실제 누설량, 마모 위치 및 간극 크기를 측정한 결과는 아닙니다.</p>
    </section>
  </div>;
}
