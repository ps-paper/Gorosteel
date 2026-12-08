import data from "./spare-parts-virtual.json";

export const spareParts = data;
export type SparePart = Omit<(typeof data.parts)[number], "inbound"> & {
  inbound: { qty: number; arrivalInDays: number }[];
};
export const defaultStockScenario = "stock-1";
export const emptyStockScenario = "stock-empty";
export type StockScenario = "stock-0" | "prestock-1" | typeof defaultStockScenario | typeof emptyStockScenario;
export type PartRequirement = { partId: string; qty: number; when?: string };
export type PartOrder = { id: string; partId: string; name: string; qty: number; unit: string;
  costKrw?: number; at: number; arrivalCycle: number };
export const sparePart = (id: string) => data.parts.find(part => part.partId === id);

export function partInScenario(part: SparePart, scenario: string, used = 0, received = 0) {
  const overrides = data.scenarios.find(item => item.id === scenario)?.overrides as
    Record<string, Partial<SparePart["stock"]>> | undefined;
  const stock = scenario === defaultStockScenario
    ? { available: 1, reserved: 0 }
    : scenario === emptyStockScenario ? { available: 0, reserved: 0 } : { ...part.stock, ...overrides?.[part.partId] };
  return { ...part, inbound: scenario === emptyStockScenario ? [] : part.inbound,
    stock: { ...stock, available: Math.max(stock.reserved, stock.available + received - used) } };
}

export function preparePart(part: SparePart, required: number, inspectionInDays: number) {
  const usable = Math.max(0, part.stock.available - part.stock.reserved);
  const arriving = part.inbound.filter(item => item.arrivalInDays <= inspectionInDays)
    .sort((a, b) => a.arrivalInDays - b.arrivalInDays);
  const onHand = Math.min(required, usable);
  let remaining = required - onHand;
  let readyInDays = 0;
  for (const item of arriving) {
    if (!remaining) break;
    remaining -= Math.min(remaining, item.qty);
    readyInDays = item.arrivalInDays;
  }
  const shortage = remaining;
  const orderSlackDays = inspectionInDays - part.leadTimeDays;
  const method = shortage === 0 ? "reserve" : orderSlackDays >= 0 ? "order" : "review";
  const unitPrice = Number.isFinite(part.unitPriceKrw) ? part.unitPriceKrw : undefined;
  return {
    shortage, orderSlackDays, prepDeadlineInDays: orderSlackDays, method,
    onHand, arriving: arriving.reduce((sum, item) => sum + item.qty, 0),
    inboundUsed: required - onHand - shortage,
    readyInDays: shortage ? Math.max(readyInDays, part.leadTimeDays) : readyInDays,
    estimatedCostKrw: unitPrice === undefined ? undefined : required * unitPrice,
    stockValueKrw: unitPrice === undefined ? undefined : onHand * unitPrice,
    inboundValueKrw: unitPrice === undefined ? undefined : (required - onHand - shortage) * unitPrice,
    estimatedOrderKrw: unitPrice === undefined ? undefined : shortage * unitPrice,
  } as const;
}

export const formatKrw = (value: number | undefined) => value === undefined ? "가격 미확보" : `${value.toLocaleString("ko-KR")}원`;
