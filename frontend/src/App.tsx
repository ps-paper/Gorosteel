import { lazy, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { FactorySuspense, LazyFactoryViewport, preloadRigView } from "./factory-loader";

import { MaintenanceAlerts, MaintenanceRecordPicker, MaintenanceTrend } from "./MaintenanceConsole";
import { useMaintenance } from "./use-maintenance";
import type { MaintenanceController } from "./use-maintenance";
import { activeMaintenanceAlerts, currentObservation, requiresMaintenance } from "./maintenance-simulation";
import "./rig.css";
import { InspectionReportPage } from "./InspectionReportPage";
import { useNormalFeed } from "./normal-feed";
import type { NormalFeed } from "./normal-feed";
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
} from "./monitoring";
import type {
  ComponentId,
  RigData,
  RigId,
} from "./monitoring";

/*
 * 앱 뼈대: 왼쪽 메뉴(navigation)와 화면 경로(router).
 * 대시보드(/) · 센서 시계열(/sensors) · 알림 센터(/alerts, ?inspection=으로 점검 리포트) · 2주 리포트·예비품(/report)
 * · 3D 리그(/rig/...) · 부품 상세(/equipment/:id). 모든 화면은 Workspace 안에서 정비 컨트롤러(useMaintenance) 하나를 나눠 쓴다.
 */

// 3D 경보 분석 화면은 무거워서 필요할 때만 불러온다.
const AlertRigAnalysis = lazy(() => import("./AlertRigAnalysis"));

const navigation = [
  {
    id: "overview",
    name: "대시보드",
    path: "/",
    icon: "home",
    description: "가상 유압 설비의 3D 상태와 운전·점검 대상을 확인합니다.",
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
    description: "현재 운전에서 처리할 점검 요청을 확인합니다.",
  },
  {
    id: "report",
    name: "2주 리포트 · 예비품",
    path: "/report",
    icon: "shieldCheck",
    description: "정기점검 전에 보내는 메일 리포트와 예비품 재고·발주 판단을 확인합니다.",
  },
] as const;

type Section = (typeof navigation)[number]["id"] | "rig" | "rigDetail" | "rigAlert" | "componentDetail" | "source";

function FloatingNav({
  pathFor,
  alerts,
  openInfo,
  pathname,
}: {
  pathFor: (section: Section) => string;
  alerts: number;
  openInfo: () => void;
  pathname: string;
}) {
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);

  function cancelClose() {
    if (closeTimer.current !== undefined) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
    }
  }

  function openMenu() {
    cancelClose();
    setOpen(true);
    preloadRigView();
  }

  function closeNow() {
    cancelClose();
    setOpen(false);
  }

  function scheduleClose() {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined;
      setOpen(false);
    }, 140);
  }

  useEffect(() => {
    closeNow();
  }, [pathname]);

  useEffect(() => () => cancelClose(), []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeNow();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        closeNow();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="floating-nav">
      {!open && (
        <div
          className="floating-nav-hotspot"
          aria-hidden="true"
          onMouseEnter={openMenu}
          onMouseLeave={scheduleClose}
        />
      )}
      <button
        type="button"
        className="nav-orb-button"
        title="메뉴 열기"
        aria-label={`메뉴 열기${alerts > 0 ? `, 활성 경보 ${alerts}건` : ""}`}
        aria-expanded={open}
        aria-controls={drawerId}
        aria-haspopup="true"
        onMouseEnter={openMenu}
        onMouseLeave={scheduleClose}
        onFocus={openMenu}
        onClick={() => (open ? closeNow() : openMenu())}
      >
        <Asset name="logo" />
        {alerts > 0 && <span className="nav-orb-count" aria-hidden="true">{alerts}</span>}
      </button>
      <aside
        id={drawerId}
        className="floating-sidebar"
        data-open={open}
        aria-label="주 메뉴"
        aria-hidden={!open}
        onMouseEnter={openMenu}
        onMouseLeave={scheduleClose}
      >
        <div className="floating-sidebar-head">
          <NavLink
            className="brand"
            to={pathFor("overview")}
            aria-label="Gorosteel 대시보드"
            tabIndex={open ? 0 : -1}
            onClick={closeNow}
          >
            <span className="floating-sidebar-orb">
              <Asset name="logo" />
            </span>
            <span>
              <strong>Gorosteel</strong>
              <small>EQUIPMENT MONITORING</small>
            </span>
          </NavLink>
        </div>
        <nav className="side-navigation" aria-label="카테고리 메뉴">
          {[
            { label: "운전 관리", items: navigation.slice(0, 1) },
            { label: "이상 진단·정비", items: navigation.slice(1, 3) },
            { label: "예방정비", items: navigation.slice(3) },
          ].map(({ label, items }) => (
            <div className="nav-group" key={label}>
              <p className="nav-label">{label}</p>
              {items.map(({ id, name, icon }) => (
                <NavLink
                  key={id}
                  className={({ isActive }) => `nav-item ${isActive ? "nav-active" : ""}`}
                  to={pathFor(id)}
                  end
                  title={name}
                  aria-label={name}
                  tabIndex={open ? 0 : -1}
                  onMouseEnter={id === "overview" ? preloadRigView : undefined}
                  onFocus={id === "overview" ? preloadRigView : undefined}
                  onClick={closeNow}
                >
                  <Asset name={icon} />
                  <span>{name}</span>
                  {id === "alerts" && alerts > 0 && <small className="nav-count">{alerts}</small>}
                </NavLink>
              ))}
            </div>
          ))}
          <div className="nav-group analysis-navigation">
            <p className="nav-label">실험 데이터</p>
            <NavLink
              className={({ isActive }) => `nav-item ${isActive ? "nav-active" : ""}`}
              to="/source"
              aria-label="UCI 원본 분석"
              tabIndex={open ? 0 : -1}
              onClick={closeNow}
            >
              <Icon name="database" size={18} /><span>UCI 원본 분석</span>
            </NavLink>
          </div>
        </nav>
        <div className="sidebar-footer">
          <div className="device-label">
            <span className="device-icon">
              <Icon name="activity" size={15} />
            </span>
            <div>
              <strong>유압 시험장치</strong>
              <span>UCI Hydraulic Systems</span>
            </div>
          </div>
          <button
            type="button"
            className="nav-item footer-link"
            tabIndex={open ? 0 : -1}
            onClick={() => {
              closeNow();
              openInfo();
            }}
            title="데이터 안내"
          >
            <Asset name="settings" />
            <span>데이터 안내</span>
          </button>
        </div>
      </aside>
    </div>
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
  /** 가상 운전 기록이 없을 때 재생하는 정상 운전 피드(UCI 정상 Cycle) */
  normalFeed?: NormalFeed;
  trendComponent: ComponentId;
  setTrendComponent: (component: ComponentId) => void;
  openComponentDetail: (id: ComponentId) => void;
  pathFor: (section: Section) => string;
  goTo: (section: Section) => void;
  goToRig: (id: RigId) => void;
};

function RigOverview() {
  const { selectedRig, normalFeed, goToRig, goTo, maintenance, trendComponent, setTrendComponent, openComponentDetail } = useOutletContext<PageContext>();
  const { rigId: routeRigId } = useParams();
  if (routeRigId && routeRigId !== rigId) return <Navigate to="/rig" replace />;
  if (!selectedRig) return <OperatingWait />;
  const run = maintenance.current;
  const sample = run && currentObservation(run);
  const pumpReference = run && sample?.source === selectedRig.sourceCycleId
    ? maintenance.referenceFor(run, sample.source, "pump", sample.models.pump?.reference) : undefined;
  return (
    <FactorySuspense onEquipment={() => goTo("overview")}>
      <LazyFactoryViewport
        rig={selectedRig}
        inspectionRun={run}
        pumpReference={pumpReference}
        retrospective={!!run && !run.referenceVersion}
        running={maintenance.current?.status === "RUNNING" || Boolean(normalFeed)}
        productionRun={maintenance.current}
        onSelect={goToRig}
        selectedId={routeRigId ? rigId : undefined}
        onOverview={() => goTo("rig")}
        onEquipment={() => goTo("overview")}
        activePart={trendComponent}
        onPartSelect={setTrendComponent}
        onPartDetail={openComponentDetail}
      />
    </FactorySuspense>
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
  return (
    <FactorySuspense fallbackText="알림 3D 분석 불러오는 중…" onEquipment={() => goTo("overview")}>
      <AlertRigAnalysis />
    </FactorySuspense>
  );
}

function DashboardHome() {
  const { selectedRig, normalFeed, goTo, trendComponent, setTrendComponent, openComponentDetail, maintenance } = useOutletContext<PageContext>();
  return <DashboardOverview rig={selectedRig} normalFeed={normalFeed} maintenance={maintenance}
    trendComponent={trendComponent} onPartSelect={setTrendComponent}
    onTrendComponent={component => { setTrendComponent(component); goTo("sensors"); }}
    onDetail={openComponentDetail} />;
}

function ComponentDetailPage() {
  const { componentId } = useParams();
  const { selectedRig, setTrendComponent, goTo, maintenance } = useOutletContext<PageContext>();
  const valid = equipment.some(item => item.id === componentId);
  const item = selectedRig?.components.find(component => component.id === componentId);
  useEffect(() => {
    if (valid) setTrendComponent(componentId as ComponentId);
  }, [componentId, valid, setTrendComponent]);
  if (!valid) return <Navigate to="/" replace />;
  if (!item || !selectedRig || !maintenance.current) return <OperatingWait />;
  return <ComponentDetail item={item} rig={selectedRig} run={maintenance.current} onSensors={() => goTo("sensors")} />;
}

function SensorTrendView({ run, part, onPartChange, referenceFor }: {
  run: NonNullable<MaintenanceController["current"]>; part: ComponentId;
  onPartChange: (part: ComponentId) => void; referenceFor: MaintenanceController["referenceFor"];
}) {
  return <>
    <div className="component-trend-tabs" role="group" aria-label="센서 추이 구성품">
      {equipment.map(item => <button type="button" key={item.id} aria-pressed={item.id === part}
        onClick={() => onPartChange(item.id)}>{item.name}</button>)}
    </div>
    <MaintenanceTrend run={run} part={part} referenceFor={referenceFor} />
  </>;
}

function SensorPage() {
  const { maintenance, trendComponent, setTrendComponent } = useOutletContext<PageContext>();
  if (!maintenance.current?.observations.length) return <OperatingWait />;
  return <div className="page-content sensor-page sim-console">
    <SensorTrendView key={maintenance.current.id} run={maintenance.current} part={trendComponent}
      onPartChange={setTrendComponent} referenceFor={maintenance.referenceFor} />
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

function ReportPage() {
  const { maintenance } = useOutletContext<PageContext>();
  return <InspectionReportPage run={maintenance.current ?? maintenance.dashboardRun} />;
}

function AlertsPage() {
  const { maintenance } = useOutletContext<PageContext>();
  return <MaintenanceAlerts controller={maintenance} />;
}

/** 공통 화면 틀: 머리글(백엔드 연결 상태·재생 제어), 메뉴, 현재 경로의 화면. */
function Workspace() {
  const location = useLocation();
  const navigate = useNavigate();
  const matches = useMatches();
  const section = matches[matches.length - 1].id as Section;
  const rigPageMeta = {
    name: "HYD-01 전체 3D",
    description: "리그를 회전하고 구성품을 선택해 상태와 내부 부품을 확인하세요.",
  };
  const reportPageMeta = {
    name: "예방정비 점검 리포트",
    description: "경보 근거부터 현장점검, 정비 조치·비용, 복구 확인까지 한 화면에서 진행합니다.",
  };
  const reportOpen = section === "alerts" && new URLSearchParams(location.search).has("inspection");
  const page = reportOpen ? reportPageMeta : navigation.find(({ id }) => id === section) ??
    (section === "rig" || section === "rigDetail" || section === "rigAlert" ? rigPageMeta : undefined);
  const showRecordedRun = section === "overview";
  const maintenance = useMaintenance(showRecordedRun);
  const showPlaybackHeader = section === "overview";
  const { setActive: setRemoteHistoryActive } = maintenance.remote;
  const dashboardHelpId = useId();
  const backendOnline = maintenance.remote.connection === "online";
  const backendStatus = backendOnline ? "백엔드 연결됨" : "백엔드 미연결";
  const displayedRun = showRecordedRun ? maintenance.dashboardRun : maintenance.current;
  const runRig = useMemo(() => monitoringRig(displayedRun), [displayedRun]);
  // 사이클을 실행하지 않는 동안(현재 운전에 관측 Cycle이 없고, 저장 기록을 직접 고르지 않음)에는
  // 지난 기록이나 '대기' 대신 정상 운전 피드로 설비와 센서를 계속 보여 준다.
  const liveRunRig = useMemo(() => monitoringRig(maintenance.current), [maintenance.current]);
  const normalFeed = useNormalFeed(!liveRunRig && !maintenance.selected);
  const selectedRig = normalFeed ? normalFeed.rig : runRig;
  const [trendComponent, setTrendComponent] = useState<ComponentId>("cooler");
  const [infoOpen, setInfoOpen] = useState(false);
  const rigRoute = section === "rigDetail";
  const active = activeMaintenanceAlerts(maintenance.current);
  const alerts = active.length;
  const pending = active.filter(requiresMaintenance).length;
  const run = displayedRun;
  const observation = run && currentObservation(run);
  const total = run?.timing?.totalCycles ?? maintenanceConfig.cycles;
  const elapsed = (observation?.cycle ?? 0) * (run?.timing?.minutesPerCycle ?? maintenanceConfig.minutesPerCycle);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    setRemoteHistoryActive(showPlaybackHeader);
  }, [setRemoteHistoryActive, showPlaybackHeader]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => preloadRigView());
    return () => window.cancelAnimationFrame(frame);
  }, []);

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
      <main className="workspace">
        <header className="topbar">
          <div className="topbar-lead">
            <FloatingNav
              pathFor={pathFor}
              alerts={alerts}
              openInfo={() => setInfoOpen(true)}
              pathname={location.pathname}
            />
            <div className="topbar-title">
              <div className="topbar-heading">
                {showPlaybackHeader ? <div className="sim-hover-help">
                  <h1 tabIndex={0} aria-describedby={dashboardHelpId}>유압 설비 상태</h1>
                  <span id={dashboardHelpId} className="sim-help-popover">
                    {rigId} · 센서 데이터로 설비 상태 예측 ·{" "}
                    <a href={sourceUrl} target="_blank" rel="noreferrer">UCI 데이터 출처</a>
                  </span>
                </div> : <h1>{section === "source" ? "UCI 원본 분석" : section === "componentDetail" ? "구성품 상세" : page?.name}</h1>}
                {showPlaybackHeader && <span className="backend-status-dot" data-online={backendOnline}
                  role="status" aria-label={backendStatus} title={backendStatus} />}
              </div>
              {section === "source" ? <p>원본 실험 Cycle을 탐색합니다. 현재 가상 운전은 그대로 진행됩니다.</p>
                : section === "componentDetail" ? <p>선택한 구성품의 모델 판정과 센서 근거를 확인합니다.</p>
                : <p>{page?.description}</p>}
            </div>
          </div>
          <div className="header-actions">
            {!showPlaybackHeader && <Link className="primary-button" to="/">
              운전 제어 <Icon name="forward" size={16} />
            </Link>}
            {showPlaybackHeader && <>
              <MaintenanceRecordPicker controller={maintenance} />
              <button type="button" className="icon-button alarm-audio-button"
                aria-label="경보음 음소거" aria-pressed={maintenance.muted}
                title={maintenance.muted ? "경보음 음소거 해제" : "경보음 음소거"}
                onClick={maintenance.setMuted}>
                <Icon name={maintenance.muted ? "volumeMuted" : "volume"} size={20} />
              </button>
            </>}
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

        {section !== "rigAlert" && section !== "componentDetail" && section !== "alerts" &&
          !showPlaybackHeader && <div className="workspace-operation" aria-label="현재 가상 운전">
          <strong role="status">{maintenance.restoring
            ? "운전 기록 확인 중" : operatingStatus[run?.status ?? "IDLE"]}</strong>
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
              maintenance, selectedRig, normalFeed,
              trendComponent, setTrendComponent, openComponentDetail, pathFor, goTo, goToRig,
            } satisfies PageContext
          }
        />

        <footer className="workspace-footer">
          <span>
            Gorosteel <i /> 설비 상태 모니터링 <i /> UCI 실험 장치 데이터 기반, 실제 설비 검증 전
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

// 경로 표. 예전 주소(?source=simulation, /simulation, /equipment)는 대시보드로 돌려보낸다.
const router = createBrowserRouter([
  {
    loader: ({ request }) => {
      const url = new URL(request.url);
      return url.searchParams.get("source") === "simulation" ? redirect("/") : null;
    },
    Component: Workspace,
    children: [
      { index: true, id: "overview", Component: DashboardHome },
      { path: "rig", id: "rig", Component: RigOverview },
      { path: "rig/:rigId", id: "rigDetail", Component: RigOverview },
      { path: "rig/:rigId/alerts/:componentId", id: "rigAlert", Component: RigAlertPage },
      { path: "equipment", id: "equipmentRedirect", loader: () => redirect("/") },
      { path: "equipment/:componentId", id: "componentDetail", Component: ComponentDetailPage },
      { path: "source", id: "source", Component: SourcePage },
      { path: "sensors", id: "sensors", Component: SensorPage },
      { path: "alerts", id: "alerts", Component: AlertsPage },
      { path: "report", id: "report", Component: ReportPage },
      { path: "simulation", id: "simulationRedirect", loader: () => redirect("/") },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
