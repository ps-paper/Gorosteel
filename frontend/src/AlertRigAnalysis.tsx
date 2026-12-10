import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useOutletContext, useParams, useSearchParams } from "react-router";
import { alertSnapshot } from "./alert-rig-path";
import { ModelEvidenceCharts, ModelReference } from "./ModelReference";
import type { ReferenceReading } from "./simulation-model-feed";
import type { MaintenanceController } from "./use-maintenance";
import type { MaintenanceAlert } from "./maintenance-simulation";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { detailSpecs, monitoringEvidence } from "./component-detail";
import { addFactoryLighting, createFactoryEnvironment, useFactoryTone } from "./factory-scene-lighting";
import { equipment, loadRigData, statusText } from "./monitoring";
import type { ComponentState, Severity } from "./monitoring";
import { PumpExplorer } from "./PumpExplorer";
import { createRig } from "./rig-model";
import { coolerAlertNotes, createCoolerInternals } from "./cooler-model";
import { cleanValve, valveComparisonEmphasis, valveComparisonPlaybackRate } from "./valve-degradation";
import type { ValveInspectionVisual } from "./valve-degradation";
import { valveAlertVisual } from "./valve-inspection";
import { getRigCycle, rigId } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";
import H01 from "../../가설검증/results/H01.json";
import H03 from "../../가설검증/results/H03.json";
import H04 from "../../가설검증/results/H04.json";
import H09 from "../../가설검증/results/H09.json";
import H11 from "../../가설검증/results/H11.json";
import H12 from "../../가설검증/results/H12.json";
import H14 from "../../가설검증/results/H14.json";

const analysis = {
  cooler: { title: "냉각 성능 열화 분석", id: "H01", primary: H01,
    question: "냉각기 상태가 나빠지면 냉각 효율도 달라질까?",
    note: "냉각기 실험 등급별로 냉각 효율을 비교했더니 그룹 간 차이가 컸습니다. 알림이 뜨면 냉각 효율과 온도를 함께 확인합니다.",
    support: [{ id: "H11", result: H11, explanation: "압력 센서 PS4에 비정상적인 값이 기록되는 양상이 냉각기 등급에 따라 달랐습니다. 센서값의 품질도 함께 확인할 근거입니다." }] },
  valve: { title: "밸브 전환 열화 분석", id: "H03", primary: H03,
    question: "밸브 상태가 나빠지면 어느 순간의 압력이 달라질까?",
    note: "60초를 여러 구간으로 나눠 비교했더니 밸브가 전환되는 5~10초의 압력 차이가 가장 뚜렷했습니다.",
    support: [
      { id: "H09", result: H09, explanation: "밸브 상태에 따라 실험에서 안정 상태로 기록된 비율이 달랐습니다. 압력값을 비교할 때는 표본의 운전 조건도 확인할 필요가 있습니다." },
      { id: "H12", result: H12, explanation: "유량 센서가 최댓값에 닿는 횟수도 밸브 등급에 따라 달랐습니다. 전환 구간의 압력과 함께 참고할 수 있습니다." },
    ] },
  accumulator: { title: "축압기 예충전 열화 분석", id: "H04", primary: H04,
    question: "오일 온도를 고려해도 축압기 등급에 따른 차이가 남을까?",
    note: "오일 온도의 영향을 고려한 뒤에도 축압기 등급에 따른 차이가 관찰됐습니다. 등급마다 온도의 영향이 같다는 검정 가정이 맞지 않아, 차이가 얼마나 큰지는 신중하게 해석해야 합니다.",
    support: [{ id: "H14", result: H14, explanation: "전체 실험에서 일부 구성품 상태는 함께 나타나는 경향이 있었습니다. 압력 변화가 보이면 다른 구성품 상태도 함께 확인합니다." }] },
} as const;

type ComparedPart = keyof typeof analysis;
type AlertLevel = "caution" | "risk";
type TestResult = { title: string; test: string; stat: string; p: number; effect: string };

function testStats(id: string, result: TestResult) {
  return <p key={id}><strong>{id} · {result.title}</strong><br />
    <small>검정 방법 및 수치 · {result.test} · {result.stat} · {result.p < 0.001 ? "p < 0.001" : `p = ${result.p.toPrecision(3)}`} · {result.effect}</small>
  </p>;
}

function ComponentComparison({ part, level, valveVisual = cleanValve }: {
  part: ComparedPart; level: AlertLevel; valveVisual?: ValveInspectionVisual;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [playing, setPlaying] = useState(true);
  const playback = useRef(playing);
  playback.current = playing;
  const { strength, scenario } = valveVisual;
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let renderer: T.WebGLRenderer;
    try { renderer = new T.WebGLRenderer({ antialias: true }); }
    catch { setUnavailable(true); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    useFactoryTone(renderer);
    const environment = createFactoryEnvironment(renderer);
    node.append(renderer.domElement);

    const bounds = new T.Box3();
    const scenes = (["normal", level] as const).map(severity => {
      const scene = new T.Scene();
      addFactoryLighting(scene);
      scene.environment = environment.texture;
      if (part === "cooler") {
        // 냉각기는 현장 냉각기를 기준으로 재구성한 내부 모델로 비교한다.
        const cooler = createCoolerInternals({ housing: true });
        scene.add(cooler.root);
        cooler.animate(0, severity);
        cooler.root.updateWorldMatrix(true, true);
        bounds.expandByObject(cooler.root);
        return { scene, cooler, severity, valve: undefined };
      }
      const rig = createRig(scene);
      const states: Record<keyof typeof rig.components, Severity> = {
        cooler: "normal", valve: "normal", pump: "normal", accumulator: "normal",
      };
      states[part] = severity;
      rig.update("inside", part, 0, states);
      rig.components[part].root.updateWorldMatrix(true, true);
      rig.components[part].root.traverseVisible(object => {
        if (object instanceof T.Mesh) bounds.expandByObject(object);
      });
      return { scene, valve: rig.components.valve, severity, cooler: undefined };
    });
    const center = bounds.getCenter(new T.Vector3());
    const radius = bounds.getBoundingSphere(new T.Sphere()).radius;
    const camera = new T.PerspectiveCamera(38, 1, 0.04, radius * 40);
    const direction = new T.Vector3(-0.85, 0.45, 1).normalize();
    camera.position.copy(center).addScaledVector(direction, radius * 3.5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    controls.minDistance = radius * 0.8;
    controls.maxDistance = radius * 12;
    controls.listenToKeyEvents(node);
    controls.update();
    let width = 0;
    let height = 0;
    let fitted = false;
    function render() {
      if (width < 2 || !height) return;
      const left = Math.floor(width / 2);
      renderer.setScissorTest(true);
      scenes.forEach(({ scene }, index) => {
        const x = index === 0 ? 0 : left;
        const pane = index === 0 ? left : width - left;
        camera.aspect = pane / height;
        camera.updateProjectionMatrix();
        renderer.setViewport(x, 0, pane, height);
        renderer.setScissor(x, 0, pane, height);
        renderer.render(scene, camera);
      });
    }
    const resize = new ResizeObserver(() => {
      width = node.clientWidth;
      height = node.clientHeight;
      if (width < 2 || !height) return;
      renderer.setSize(width, height);
      if (!fitted) {
        const halfFov = T.MathUtils.degToRad(camera.fov / 2);
        const horizontal = Math.atan(Math.tan(halfFov) * width / (2 * height));
        camera.position.copy(center).addScaledVector(direction, radius * 1.06 / Math.sin(Math.min(halfFov, horizontal)));
        controls.update();
        fitted = true;
      }
      render();
    });
    controls.addEventListener("change", render);
    resize.observe(node);
    // Drive both valves with the same command clock. Only the alert-side mechanics differ.
    let animationFrame = 0;
    let previousFrame: number | undefined;
    let previousDraw = 0;
    let elapsed = 0;
    function animate(now: number) {
      const delta = previousFrame === undefined ? 0 : Math.min(.1, (now - previousFrame) / 1000);
      previousFrame = now;
      if (playback.current) {
        elapsed += delta * valveComparisonPlaybackRate;
        if (now - previousDraw >= 32) {
          previousDraw = now;
          scenes[0].valve?.animate(elapsed, cleanValve.strength, cleanValve.scenario);
          scenes[1].valve?.animate(elapsed, strength, scenario, false, valveComparisonEmphasis);
          scenes.forEach(({ cooler, severity }) => cooler?.animate(elapsed, severity));
          render();
        }
      }
      animationFrame = requestAnimationFrame(animate);
    }
    if (part === "valve" || part === "cooler") animationFrame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(animationFrame);
      scenes.forEach(({ cooler }) => cooler?.dispose());
      resize.disconnect();
      controls.dispose();
      const geometries = new Set<T.BufferGeometry>();
      const materials = new Set<T.Material>();
      for (const { scene } of scenes) scene.traverse(object => {
        if (object instanceof T.InstancedMesh) object.dispose();
        if (object instanceof T.Mesh || object instanceof T.Line) {
          geometries.add(object.geometry);
          for (const material of [object.material].flat()) materials.add(material);
        }
      });
      geometries.forEach(geometry => geometry.dispose());
      materials.forEach(material => material.dispose());
      renderer.dispose();
      environment.dispose();
      renderer.domElement.remove();
    };
  }, [part, level, strength, scenario]);
  return <figure className="pump-figure">
    <div className="pump-canvas" ref={host} tabIndex={0} role="region" aria-label="정상 및 알림 상태 3D 비교">
      {unavailable && <p role="status">3D 비교를 표시하려면 WebGL이 필요합니다.</p>}
    </div>
    <figcaption className="alert-rig-captions"><strong>정상</strong><strong>알림 상태 · {statusText[level]}</strong></figcaption>
    {part === "cooler" && !unavailable && <div className="alert-valve-playback">
      <button type="button" className="secondary-button" onClick={() => setPlaying(value => !value)}>
        {playing ? "애니메이션 일시정지" : "애니메이션 재생"}
      </button>
      <p>현장 근거 · {coolerAlertNotes[level]}</p>
    </div>}
    {part === "valve" && !unavailable && <div className="alert-valve-playback">
      <button type="button" className="secondary-button" onClick={() => setPlaying(value => !value)}>
        {playing ? "애니메이션 일시정지" : "애니메이션 재생"} · 2배속
      </button>
      <p>{valveVisual.note ? `현장점검 근거 · ${valveVisual.note}` : "해당 알림에서 확인된 밸브 열화 근거 없음"}</p>
    </div>}
  </figure>;
}

function ComponentEvidence({ part, row, reference, retrospective }: {
  part: ComparedPart; row: ReplayCycle; reference?: ReferenceReading; retrospective?: boolean;
}) {
  const evidence = useMemo(() => monitoringEvidence(part, row), [part, row]);
  const hypothesis = analysis[part];
  return <div className="pump-evidence">
    <h3>열화 판단 근거</h3>
    <ModelReference reference={reference} retrospective={retrospective} />
    <ModelEvidenceCharts reference={reference} />
    <p>{detailSpecs[part].evidenceNote} 정상 참조는 모든 구성품이 정상인 UCI 안정 표본입니다.</p>
    <div className="ops-table-wrap"><table className="ops-table">
      <thead><tr><th scope="col">센서</th><th scope="col">알림 시점</th><th scope="col">정상 평균</th><th scope="col">정상 표본 수</th></tr></thead>
      <tbody>{evidence.map(({ id, name, unit, decimals, current, baseline, count, unavailable }) => {
        const format = (value: number | undefined, missing: string) =>
          value === undefined || !Number.isFinite(value) ? missing : `${value.toFixed(decimals)} ${unit}`;
        return <tr key={id}><th scope="row">{name}<small>{id}</small></th>
          <td>{format(current, unavailable)}</td><td>{format(baseline, "참조 미확보")}</td><td>{count}</td>
        </tr>;
      })}</tbody>
    </table></div>
    <div className="pump-hypothesis">
      <h4>가설검증 {hypothesis.id} · {hypothesis.question}</h4>
      <p>{hypothesis.note}</p>
      <details><summary>검정 통계 및 보조 가설</summary>
        {testStats(hypothesis.id, hypothesis.primary)}
        {hypothesis.support.map(({ id, result, explanation }) => <div key={id}>
          {testStats(id, result)}
          <p>{explanation}</p>
        </div>)}
      </details>
    </div>
  </div>;
}

export default function AlertRigAnalysis() {
  const { maintenance } = useOutletContext<{ maintenance: MaintenanceController }>();
  const { rigId: routeRig, componentId } = useParams();
  const [query] = useSearchParams();
  const source = Number(query.get("sourceCycle"));
  const cycle = Number(query.get("cycle"));
  const level = query.get("level");
  const part = equipment.find(item => item.id === componentId)?.id;
  const row = Number.isInteger(source) && getRigCycle(rigId, source);
  if (routeRig !== rigId || !part || !row || !Number.isInteger(cycle) || cycle < 1 ||
    (level !== "caution" && level !== "risk")) return <Navigate to="/rig" replace />;
  const alertRig = loadRigData(source);
  const run = [maintenance.current, ...maintenance.records, maintenance.remote.detail].find(item => item?.id === query.get("runId"));
  const recordedAlert = run?.alerts.find(item => item.id === query.get("alertId") && item.part === part);
  const alert: MaintenanceAlert | undefined = recordedAlert && { ...recordedAlert, level };
  const snapshot = run && alert ? alertSnapshot(run, alert) : undefined;
  const reference = run && snapshot?.source === row.id && snapshot.cycle === cycle
    ? maintenance.referenceFor(run, row.id, part, snapshot.frame?.models[part]?.reference) : undefined;
  const valveVisual = part === "valve" && run && alert && snapshot?.source === row.id && snapshot.cycle === cycle
    ? valveAlertVisual(run, alert) : cleanValve;
  const retrospective = !!run && !run.referenceVersion;
  const sourceItem = alertRig.components.find(item => item.id === part)!;
  const alertItem: ComponentState = { ...sourceItem, severity: level };
  return <div className="page-content">
    <div className="ops-panel-heading">
      <div><h2>{alertItem.name} · {alertItem.id === "pump" ? "알림 비교" : analysis[alertItem.id].title}</h2>
        <p>알림 상태 {statusText[level]} · 가상 Cycle {cycle} · UCI 원본 Cycle {source}</p></div>
      <Link className="secondary-button" to="/alerts">알림 센터로 돌아가기</Link>
    </div>
    {alertItem.id === "pump"
      ? <PumpExplorer key={`${cycle}:${source}:${level}`} rig={alertRig} item={alertItem} alertComparison={level === "risk" ? 2 : 1}
        reference={reference} retrospective={retrospective} />
      : <section className="panel ops-panel pump-analysis">
        <ComponentComparison part={alertItem.id} level={level} valveVisual={valveVisual} />
        <p className="ops-panel-footnote">{part === "valve"
          ? "같은 전환 명령을 기준으로 스풀 응답과 유로 전환을 비교합니다. 동작 시간은 가상 시각화 값입니다."
          : "강조 부위는 점검할 내부 구조를 나타냅니다. 실제 손상 위치는 측정되지 않았습니다."}</p>
        <ComponentEvidence part={alertItem.id} row={row} reference={reference} retrospective={retrospective} />
      </section>}
  </div>;
}
