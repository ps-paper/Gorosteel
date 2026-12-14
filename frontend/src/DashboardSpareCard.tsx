import { useMemo } from "react";
import { Link } from "react-router";
import { Icon } from "./Icons";
import { SpareDecisionBadge } from "./InspectionReportPage";
import type { MaintenanceRun } from "./maintenance-simulation";
import { spareSummary } from "./spare-summary";

/** 대시보드 오른쪽 '다음 정기점검 · 예비품' 카드: 2주 리포트 · 예비품 화면의 요약과 바로가기 (차별화 ①·②). */
export function DashboardSpareCard({ run }: { run?: MaintenanceRun }) {
  const summary = useMemo(() => run?.observations.length ? spareSummary(run) : undefined, [run]);
  const needed = summary?.rows.filter(row => row.needed) ?? [];
  return <section className="panel ops-panel dashboard-spare-card" aria-labelledby="dashboard-spare-title">
    <div className="ops-panel-heading">
      <h2 id="dashboard-spare-title">다음 정기점검 · 예비품</h2>
      {summary && summary.orderCount > 0 && <span className="ops-status caution">발주 {summary.orderCount}건</span>}
    </div>
    {summary ? <>
      <p className="dashboard-spare-meta">
        {summary.days.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}일 후 점검 · 필요 {needed.length}종 · 예약 {summary.reserveCount}건
      </p>
      {needed.length ? <ul className="dashboard-spare-lines">
        {needed.slice(0, 3).map(row => <li key={row.partId}>
          <span>{row.name.replace(/\s*\(.*\)$/, "")} {row.needed}{row.unit}</span><SpareDecisionBadge row={row} />
        </li>)}
      </ul> : <p className="dashboard-spare-meta">다음 점검에 필요한 예비품 없음</p>}
    </> : <p className="dashboard-spare-meta">가상 운전을 시작하면 다음 점검에 필요한 예비품과 발주 여부를 계산합니다.</p>}
    <Link className="text-link dashboard-spare-link" to="/report">메일 리포트 · 발주 판단 보기 <Icon name="right" size={14} /></Link>
  </section>;
}
