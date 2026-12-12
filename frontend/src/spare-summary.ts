import { inspectionDays } from "./inspection-report";
import { activeMaintenanceAlerts, currentObservation, observedStatus, partStock } from "./maintenance-simulation";
import type { MaintenanceRun } from "./maintenance-simulation";
import { equipment } from "./monitoring";
import type { ComponentId } from "./monitoring";
import { preparePart, spareParts } from "./spare-parts";
import type { PartRequirement } from "./spare-parts";

/**
 * 다음 정기점검 기준 예비품·발주 요약 (차별화 ②, FR-32~36).
 * 지금 화면이 아는 것(활성 경보와 현재 모델 판정)으로 부품마다 다음 점검에 필요한 예비품을 모으고,
 * 알림 상세와 같은 계산(partStock → preparePart, 보충 = 필요 + 예비 1 − 가용 − 입고 예정)으로
 * 예약·발주·검토를 정한다. 재고·납기·단가는 가상 데이터(D10)다.
 */
export type SpareDecision = "reserve" | "order" | "review" | "none";
export type SpareRow = {
  partId: string; name: string; partNo: string; unit: string;
  usable: number; pendingQty: number; nextArrivalDays?: number; leadTimeDays: number;
  needed: number; neededBy: ComponentId[]; decision: SpareDecision;
  shortage: number; orderQty: number; slackDays: number; orderKrw?: number;
  prestock: boolean; lowConfidence: boolean;
};
export type SpareSummary = {
  days: number; fallback: boolean; rows: SpareRow[];
  orderCount: number; reserveCount: number; orderKrw?: number; heldNote?: string;
};

type Level = "caution" | "risk";
type Rule = { component: string; severity: string; candidates?: PartRequirement[]; lowConfidence?: boolean;
  heldWhen?: { component: string; severity: string } };
const rules = spareParts.rules as Rule[];
const rank = { caution: 1, risk: 2 } as const;

/** 부품(구성품)마다 지금 기준 가장 높은 단계: 활성 경보와 현재 모델 판정 중 큰 쪽. */
export function componentLevels(run: MaintenanceRun) {
  const observation = currentObservation(run);
  const levels = new Map<ComponentId, Level>();
  const raise = (part: ComponentId, level: string | undefined) => {
    if (level !== "caution" && level !== "risk") return;
    const prior = levels.get(part);
    if (!prior || rank[level] > rank[prior]) levels.set(part, level);
  };
  for (const alert of activeMaintenanceAlerts(run)) raise(alert.part, alert.level);
  equipment.forEach((item, index) => raise(item.id, observedStatus(run, observation, index)));
  return levels;
}

export function spareSummary(run: MaintenanceRun): SpareSummary {
  const { days, fallback } = inspectionDays(run);
  const levels = componentLevels(run);
  const needs = new Map<string, { qty: number; by: ComponentId[]; lowConfidence: boolean }>();
  let heldNote: string | undefined;
  for (const [part, level] of levels) {
    const rule = rules.find(item => item.component === part && item.severity === level);
    if (!rule) continue;
    const hold = rule.heldWhen;
    if (hold && levels.get(hold.component as ComponentId) === hold.severity) {
      heldNote = spareParts.messages.heldByCoolerRisk;
      continue;
    }
    for (const { partId, qty } of rule.candidates ?? []) {
      const entry = needs.get(partId) ?? { qty: 0, by: [], lowConfidence: false };
      needs.set(partId, { qty: entry.qty + qty, by: [...entry.by, part], lowConfidence: entry.lowConfidence || !!rule.lowConfidence });
    }
  }
  const rows = spareParts.parts.flatMap((input): SpareRow[] => {
    const stock = partStock(run, input.partId);
    if (!stock) return [];
    const need = needs.get(input.partId);
    const needed = need?.qty ?? 0;
    const pendingQty = stock.pending.reduce((total, order) => total + order.qty, 0);
    const prepared = preparePart(stock.part, needed, days);
    const orderQty = needed ? Math.max(0, needed + 1 - stock.usable - pendingQty) : 0;
    const arrivals = stock.part.inbound.map(item => item.arrivalInDays);
    const price = Number.isFinite(input.unitPriceKrw) ? input.unitPriceKrw : undefined;
    return [{
      partId: input.partId, name: input.name, partNo: input.partNo, unit: input.unit,
      usable: Math.max(0, stock.usable), pendingQty: stock.part.inbound.reduce((total, item) => total + item.qty, 0),
      nextArrivalDays: arrivals.length ? Math.min(...arrivals) : undefined, leadTimeDays: input.leadTimeDays,
      needed, neededBy: need?.by ?? [], decision: needed ? prepared.method : "none",
      shortage: needed ? prepared.shortage : 0, orderQty, slackDays: prepared.orderSlackDays,
      orderKrw: price === undefined ? undefined : orderQty * price,
      prestock: !needed && !!input.prestockRecommended && stock.usable <= 0 && !stock.part.inbound.length,
      lowConfidence: need?.lowConfidence ?? false,
    }];
  });
  // 필요한 부품(발주·검토 → 예약) 먼저, 나머지는 데이터 순서.
  const order = { review: 0, order: 1, reserve: 2, none: 3 } as const;
  rows.sort((a, b) => order[a.decision] - order[b.decision]);
  const needed = rows.filter(row => row.needed);
  const orderKrw = needed.some(row => row.orderQty && row.orderKrw === undefined) ? undefined
    : needed.reduce((total, row) => total + (row.orderKrw ?? 0), 0);
  return { days, fallback, rows, heldNote, orderKrw,
    orderCount: rows.filter(row => row.decision === "order" || row.decision === "review").length,
    reserveCount: rows.filter(row => row.decision === "reserve").length };
}

export const decisionLabels: Record<SpareDecision, string> = {
  reserve: "예약", order: "발주", review: "검토", none: "필요 없음",
};
