import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  createBrowserRouter,
  Link,
  Navigate,
  NavLink,
  Outlet,
  redirect,
  RouterProvider,
  useLocation,
  useMatches,
  useNavigate,
  useOutletContext,
  useParams,
} from "react-router";
import { Asset, Icon } from "./Icons";
import { DashboardOverview } from "./DashboardOverview";
import { ComponentDetail } from "./ComponentDetail";
import { componentDetailPath } from "./component-detail";

import MaintenanceConsole, { MaintenanceAlerts, MaintenanceQueue, MaintenanceTrend } from "./MaintenanceConsole";
import { useMaintenance } from "./use-maintenance";
import type { MaintenanceController } from "./use-maintenance";
import { activeMaintenanceAlerts, currentObservation, requiresMaintenance } from "./maintenance-simulation";
import "./rig.css";
import "./simulation.css";

import { useRigPlayback } from "./rig-playback";
import { maintenanceConfig } from "./maintenance-dataset";
import { monitoringRig, operatingStatus, virtualDuration } from "./maintenance-monitoring";
import { RigCycleChart } from "./RigCycleChart";
import { rigId } from "./uci-mapping";
import {
  equipment,
  loadRigData,
  sourceUrl,
  statusText,
} from "./monitoring";
import type {
  ComponentId,
  ComponentState,
  Severity,
  RigData,
  RigId,
} from "./monitoring";

const AlertRigAnalysis = lazy(() => import("./AlertRigAnalysis"));
const FactoryViewport = lazy(() =>
  import("./FactoryViewport").then((module) => ({ default: module.FactoryViewport })),
);

const navigation = [
  {
    id: "overview",
    name: "대시보드",
    path: "/",
    icon: "home",
    description: "가상 유압 설비의 상태와 점검 대상을 확인합니다.",
  },
  {
    id: "simulation",
    name: "시뮬레이션",
    path: "/simulation",
    icon: "shield",
    description: "가상 운전을 시작하고 정비 이력을 확인합니다.",
  },
  {
    id: "rig",
    name: "설비 3D 모니터링",
    path: "/rig",
    icon: "cube",
    description: "리그를 회전하고 구성품을 선택해 상태와 내부 부품을 확인하세요.",
  },
  {
    id: "equipment",
    name: "구성품 상태",
    path: "/equipment",
    icon: "components",
    description: "구성품별 운전 상태와 센서 근거를 확인합니다.",
  },
  {
    id: "sensors",
    name: "센서 시계열",
    path: "/sensors",
    icon: "chart",
    description: "현재 가상 운전의 센서 이력과 정비 전후를 비교합니다.",
  },
  {
    id: "alerts",
    name: "알림 센터",
    path: "/alerts",
    icon: "alerts",
    description: "현재 운전의 점검 요청과 완료 이력을 확인합니다.",
  },
] as const;

type Section = (typeof navigation)[number]["id"] | "rigDetail" | "rigAlert" | "componentDetail" | "source";

class ThreeDErrorBoundary extends Component<
  { children: React.ReactNode; onEquipment: () => void },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  retry = () => this.setState((state) => ({ failed: false, attempt: state.attempt + 1 }));

  render() {
    if (this.state.failed) {
      return (
        <section className="viewer-error" role="alert">
          <div>
            <h2>3D 설비 화면을 불러오지 못했습니다</h2>
            <p>재시도하거나 구성품 상태 목록에서 진단 결과를 확인할 수 있습니다.</p>
          </div>
          <div className="viewer-error-actions">
            <button className="primary-button" onClick={this.retry}>
              3D 화면 재시도
            </button>
            <button className="secondary-button" onClick={this.props.onEquipment}>
              구성품 상태 목록 보기
            </button>
          </div>
        </section>
      );
    }
    return <div key={this.state.attempt}>{this.props.children}</div>;
  }
}

function Badge({ severity }: { severity: Severity }) {
  return (
    <span className={`status-badge ${severity}`}>
      <i />
      {statusText[severity]}
    </span>
  );
}

function Sidebar({
  pathFor,
  alerts,
  openInfo,
}: {
  pathFor: (section: Section) => string;
  alerts: number;
  openInfo: () => void;
}) {
  return (
    <aside className="sidebar">
      <NavLink className="brand" to={pathFor("overview")} aria-label="Gorosteel 대시보드">
        <Asset name="logo" />
        <span>Gorosteel</span>
      </NavLink>
      <p className="sidebar-caption">EQUIPMENT MONITORING</p>
      <nav className="side-navigation" aria-label="주 메뉴">
        {[
          { label: "운전 관리", items: navigation.slice(0, 2) },
          { label: "설비 모니터링", items: navigation.slice(2, 3) },
          { label: "이상 진단·정비", items: navigation.slice(3) },
        ].map(({ label, items }) => (
          <div className="nav-group" key={label}>
            <p className="nav-label">{label}</p>
            {items.map(({ id, name, icon }) => (
              <NavLink
                key={id}
                className={({ isActive }) => `nav-item ${isActive ? "nav-active" : ""}`}
                to={pathFor(id)}
                end={id !== "rig"}
                title={name}
                aria-label={name}
              >
                {icon === "shield" ? <span className="nav-layered-icon">
                  <Asset name="shield" />
                  <Asset name="shieldCheck" className="shield-check" />
                </span> : icon === "cube" ? <Icon name="cube" size={21} /> : <Asset name={icon} />}
                <span>{name}</span>
                {id === "alerts" && alerts > 0 && <small className="nav-count">{alerts}</small>}
              </NavLink>
            ))}
          </div>
        ))}
        <div className="nav-group">
          <p className="nav-label">실험 데이터</p>
          <NavLink className={({ isActive }) => `nav-item ${isActive ? "nav-active" : ""}`} to="/source" aria-label="UCI 원본 분석">
            <Icon name="database" size={19} /><span>UCI 원본 분석</span>
          </NavLink>
        </div>
      </nav>
      <div className="sidebar-footer">
        <div className="device-label">
          <span className="device-icon">
            <Icon name="activity" size={16} />
          </span>
          <div>
            <strong>유압 시험장치</strong>
            <span>UCI Hydraulic Systems</span>
          </div>
        </div>
        <button className="nav-item footer-link" onClick={openInfo} title="데이터 안내">
          <Asset name="settings" />
          <span>데이터 안내</span>
        </button>
      </div>
    </aside>
  );
}

function ComponentCard({ item, selected, onOpen }: { item: ComponentState; selected: boolean; onOpen: () => void }) {
  return (
    <button
      className={`panel component-card circuit-card ${item.severity}`}
      data-selected={selected}
      onClick={onOpen}
      aria-label={`${item.name}, ${statusText[item.severity]}, 상세 보기`}
    >
      <div className="component-card-top">
        <span className={`component-icon tone-${item.tone}`}>
          <Icon name={item.id} size={21} />
        </span>
        <Badge severity={item.severity} />
      </div>
      <div className="component-name">
        <h3>{item.name}</h3>
        <span>{item.english}</span>
      </div>
      <div className="component-card-bottom">
        <div>
          <span className="metric-label">{item.metric}</span>
          <p>
            {item.value}
            <small>{item.unit}</small>
          </p>
        </div>
        <span className="detail-chevron">
          <Asset name="arrow" />
        </span>
      </div>
    </button>
  );
}

function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="modal"
      onClose={onClose}
      aria-labelledby="modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div className="modal-inner">
        <div className="panel-heading">
          <h2 id="modal-title">{title}</h2>
          <button className="icon-button" onClick={() => dialog.current?.close()} aria-label="닫기">
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

type PageContext = {
  maintenance: MaintenanceController;
  selectedRig?: RigData;
  trendComponent: ComponentId;
  setTrendComponent: (component: ComponentId) => void;
  openComponentDetail: (id: ComponentId) => void;
  pathFor: (section: Section) => string;
  goTo: (section: Section) => void;
  goToRig: (id: RigId) => void;
};

function RigOverview() {
  const { selectedRig, goToRig, goTo, maintenance, trendComponent, setTrendComponent, openComponentDetail } = useOutletContext<PageContext>();
  const { rigId: routeRigId } = useParams();
  if (routeRigId && routeRigId !== rigId) return <Navigate to="/rig" replace />;
  if (!selectedRig) return <OperatingWait />;
  const run = maintenance.current;
  const sample = run && currentObservation(run);
  const pumpReference = run && sample?.source === selectedRig.sourceCycleId
    ? maintenance.referenceFor(run, sample.source, "pump", sample.models.pump?.reference) : undefined;
  return (
    <ThreeDErrorBoundary onEquipment={() => goTo("equipment")}>
      <Suspense
        fallback={
          <div className="panel rig-loading" role="status">
            공장 3D 장면 불러오는 중…
          </div>
        }
      >
        <FactoryViewport
          rig={selectedRig}
          pumpReference={pumpReference}
          retrospective={!!run && !run.referenceVersion}
          running={maintenance.current?.status === "RUNNING"}
          onSelect={goToRig}
          selectedId={routeRigId ? rigId : undefined}
          onOverview={() => goTo("rig")}
          onEquipment={() => goTo("equipment")}
          activePart={trendComponent}
          onPartSelect={setTrendComponent}
          onPartDetail={openComponentDetail}
        />
      </Suspense>
    </ThreeDErrorBoundary>
  );
}

function OperatingWait() {
  const { maintenance } = useOutletContext<PageContext>();
  return <section className="page-content panel ops-panel operating-wait">
    <h2>{maintenance.restoring ? "운전 상태 확인 중" : "운전 대기"}</h2>
    <p>가상 운전을 시작하면 현재 구성품 상태와 센서값이 표시됩니다.</p>
  </section>;
}

function RigAlertPage() {
  const { goTo } = useOutletContext<PageContext>();
  return <ThreeDErrorBoundary onEquipment={() => goTo("equipment")}>
    <Suspense fallback={<div className="page-content" role="status">알림 3D 분석 불러오는 중…</div>}>
      <AlertRigAnalysis />
    </Suspense>
  </ThreeDErrorBoundary>;
}

function DashboardHome() {
  const { selectedRig, goTo, trendComponent, setTrendComponent, openComponentDetail, maintenance } = useOutletContext<PageContext>();
  return <DashboardOverview rig={selectedRig} maintenance={maintenance} onAlerts={() => goTo("alerts")}
    trendComponent={trendComponent} onTrendComponent={component => { setTrendComponent(component); goTo("sensors"); }}
    onDetail={openComponentDetail} />;
}

function EquipmentPage() {
  const { selectedRig, maintenance, openComponentDetail, goTo, trendComponent } = useOutletContext<PageContext>();
  if (!selectedRig) return <OperatingWait />;
  return (
    <div className="page-content">
      <section aria-label="구성품별 상태">
        <div className="section-heading"><h2>전체 유압 회로</h2></div>
        <div className="component-grid">
          {selectedRig.components.map(item => <ComponentCard key={item.id} item={item}
            selected={trendComponent === item.id} onOpen={() => openComponentDetail(item.id)} />)}
        </div>
      </section>
      <section className="panel ops-panel equipment-analysis">
        <div className="ops-panel-heading"><h2>점검 우선순위</h2>
          <button className="ops-text-link" onClick={() => goTo("alerts")}>알림 센터 <Icon name="forward" size={15} /></button>
        </div>
        <MaintenanceQueue controller={maintenance} readOnly showAlertLink />
      </section>
    </div>
  );
}

function ComponentDetailPage() {
  const { componentId } = useParams();
  const { selectedRig, setTrendComponent, goTo, maintenance } = useOutletContext<PageContext>();
  const valid = equipment.some(item => item.id === componentId);
  const item = selectedRig?.components.find(component => component.id === componentId);
  useEffect(() => {
    if (valid) setTrendComponent(componentId as ComponentId);
  }, [componentId, valid, setTrendComponent]);
  if (!valid) return <Navigate to="/equipment" replace />;
  if (!item || !selectedRig || !maintenance.current) return <OperatingWait />;
  const hasMaintenanceAlert = activeMaintenanceAlerts(maintenance.current).some(event => event.part === item.id);
  return <>
    <ComponentDetail item={item} rig={selectedRig} run={maintenance.current} onSensors={() => goTo("sensors")} />
    {hasMaintenanceAlert && <div className="page-content"><section className="panel ops-panel">
      <h2>예방점검</h2>
      <MaintenanceQueue controller={maintenance} part={item.id} readOnly showAlertLink />
    </section></div>}
  </>;
}

function SensorPage() {
  const { maintenance, trendComponent, setTrendComponent } = useOutletContext<PageContext>();
  if (!maintenance.current?.observations.length) return <OperatingWait />;
  return <div className="page-content sensor-page sim-console">
    <div className="component-trend-tabs" role="group" aria-label="센서 추이 구성품">
      {equipment.map(item => <button key={item.id} aria-pressed={item.id === trendComponent}
        onClick={() => setTrendComponent(item.id)}>{item.name}</button>)}
    </div>
    <MaintenanceTrend key={maintenance.current.id} run={maintenance.current} part={trendComponent} referenceFor={maintenance.referenceFor} />
  </div>;
}

function SourcePage() {
  const playback = useRigPlayback(30);
  const [component, setComponent] = useState<ComponentId>("cooler");
  const cycle = playback.run.frames.at(-1)?.cycle ?? 1;
  const rig = useMemo(() => loadRigData(cycle), [cycle]);
  return <div className="page-content sensor-page">
    <RigCycleChart rig={rig} component={component} onComponent={setComponent} playback={playback} />
  </div>;
}

function AlertsPage() {
  const { maintenance } = useOutletContext<PageContext>();
  return <MaintenanceAlerts controller={maintenance} />;
}

function SimulationPage() {
  const { maintenance, goTo } = useOutletContext<PageContext>();
  return <MaintenanceConsole controller={maintenance} onAlerts={() => goTo("alerts")} />;
}

function Workspace() {
  const location = useLocation();
  const navigate = useNavigate();
  const matches = useMatches();
  const section = matches[matches.length - 1].id as Section;
  const page = navigation.find(({ id }) => id === section) ??
    navigation.find(({ id }) => id === (section === "componentDetail" ? "equipment" : "rig") &&
      (section === "rigDetail" || section === "rigAlert" || section === "componentDetail"));
  const maintenance = useMaintenance(section === "overview");
  const displayedRun = section === "overview" ? maintenance.dashboardRun : maintenance.current;
  const selectedRig = useMemo(() => monitoringRig(displayedRun), [displayedRun]);
  const [trendComponent, setTrendComponent] = useState<ComponentId>("cooler");
  const [infoOpen, setInfoOpen] = useState(false);
  const rigRoute = section === "rigDetail";
  const active = activeMaintenanceAlerts(maintenance.current);
  const alerts = active.length;
  const pending = active.filter(requiresMaintenance).length;
  const run = displayedRun;
  const showingHistory = Boolean(run && !maintenance.current);
  const observation = run && currentObservation(run);
  const total = run?.timing?.totalCycles ?? maintenanceConfig.cycles;
  const elapsed = (observation?.cycle ?? 0) * (run?.timing?.minutesPerCycle ?? maintenanceConfig.minutesPerCycle);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  function pathFor(target: Section) {
    if (target === "source") return "/source";
    return navigation.find(({ id }) => id === target)?.path ?? "/";
  }

  function goTo(target: Section) {
    void navigate(target === "rig" ? "/rig" : pathFor(target));
  }

  function goToRig(id: RigId) {
    void navigate(`/rig/${id}`);
  }

  function openComponentDetail(id: ComponentId) {
    setTrendComponent(id);
    void navigate(componentDetailPath(id));
  }

  return (
    <div className={`dashboard ${section === "rig" || rigRoute ? "dashboard-rig" : ""}`}>
      <Sidebar pathFor={pathFor} alerts={alerts} openInfo={() => setInfoOpen(true)} />
      <main className="workspace">
        <header className="topbar">
          <div className="topbar-title">
            <h1>{section === "overview" ? "유압 설비 상태" : section === "source" ? "UCI 원본 분석" : page?.name ?? "시뮬레이션"}</h1>
            {section === "source" ? <p>원본 실험 Cycle을 탐색합니다. 현재 가상 운전은 그대로 진행됩니다.</p>
              : section !== "simulation" && <p>{page?.description}</p>}
          </div>
          <div className="header-actions">
            {section !== "simulation" && <Link className="primary-button" to="/simulation">
              운전 제어 <Icon name="forward" size={16} />
            </Link>}
            <button
              className="icon-button notification-button"
              aria-label={`알림 센터, 활성 경보 ${alerts}건`}
              onClick={() => goTo("alerts")}
            >
              <Asset name="notification" />
              {alerts > 0 && <span className="maintenance-unread-count" aria-hidden="true">{alerts}</span>}
            </button>
            <div className="profile">
              <Asset name="avatar" />
              <div>
                <strong>설비 관리자</strong>
                <span>Maintenance</span>
              </div>
            </div>
          </div>
        </header>

        {section !== "rigAlert" && section !== "simulation" && <div className="workspace-operation" aria-label="현재 가상 운전">
          <strong role="status">{maintenance.restoring || (section === "overview" && maintenance.historyLoading)
            ? "운전 기록 확인 중" : showingHistory ? "이전 운전 기록" : operatingStatus[run?.status ?? "IDLE"]}</strong>
          {observation ? <>
            <span>HYD-01 · 가상 Cycle {observation.cycle} / {total}</span>
            <progress aria-label="가상 운전 진행률" value={observation.cycle} max={total} />
            <span>경과 {virtualDuration(elapsed)}</span>
            <span>UCI 원본 Cycle {observation.source + 1}</span>
          </> : <span>가상 Cycle 미설정</span>}
          {pending > 0 && <Link className="text-link" to="/alerts">즉시점검 {pending}건</Link>}
        </div>}

        <Outlet
          context={
            {
              maintenance, selectedRig,
              trendComponent, setTrendComponent, openComponentDetail, pathFor, goTo, goToRig,
            } satisfies PageContext
          }
        />

        <footer className="workspace-footer">
          <span>
            Gorosteel <i /> 설비 상태 모니터링
          </span>
          <a href={sourceUrl} target="_blank" rel="noreferrer">
            UCI 데이터셋 원본 <Icon name="external" size={14} />
          </a>
        </footer>
      </main>
      {infoOpen && (
        <Modal title="데이터 안내" onClose={() => setInfoOpen(false)}>
          <p>
            원본 <em>Condition Monitoring of Hydraulic Systems</em> 데이터에는 2,205개 운전 사이클이
            있습니다. UCI 원본 분석에서 전체 실험을 원본 순서대로 탐색할 수 있습니다.
          </p>
          <p>
            가상 운전은 UCI 안정 표본을 재구성합니다. 가상 Cycle 1개는 하루 1회 측정한 대표 Cycle(1일)이며, 해당 원본 Cycle의 실제 측정 구간은 60초입니다. 화면은 같은 원본의 센서값을 공유하고, 가상 운전 정책에 따라 점검 알림을 생성합니다.
          </p>
          <p>
            HYD-01은 UCI 실험 사이클을 표시합니다. 3D 화면은 설비와 내부
            구조를 설명하는 개념 모델이며, 실제 현장 설비나 측정된 손상 위치·치수·건강
            지수를 나타내지 않습니다.
          </p>
          <a className="text-link" href={sourceUrl} target="_blank" rel="noreferrer">
            UCI 데이터셋 열기 <Icon name="external" size={16} />
          </a>
        </Modal>
      )}
    </div>
  );
}

const router = createBrowserRouter([
  {
    loader: ({ request }) => {
      const url = new URL(request.url);
      return url.pathname !== "/simulation" && url.searchParams.get("source") === "simulation"
        ? redirect("/simulation") : null;
    },
    Component: Workspace,
    children: [
      { index: true, id: "overview", Component: DashboardHome },
      { path: "rig", id: "rig", Component: RigOverview },
      { path: "rig/:rigId", id: "rigDetail", Component: RigOverview },
      { path: "rig/:rigId/alerts/:componentId", id: "rigAlert", Component: RigAlertPage },
      { path: "equipment", id: "equipment", Component: EquipmentPage },
      { path: "equipment/:componentId", id: "componentDetail", Component: ComponentDetailPage },
      { path: "source", id: "source", Component: SourcePage },
      { path: "sensors", id: "sensors", Component: SensorPage },
      { path: "alerts", id: "alerts", Component: AlertsPage },
      { path: "simulation", id: "simulation", Component: SimulationPage },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
