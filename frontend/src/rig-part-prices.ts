import type { ComponentId } from "./monitoring";
import { sparePart } from "./spare-parts";

type PartPrice = { amount?: number; basis: string };

// Individual 3D parts use the project price survey. The shared kit uses the purchasing catalog.
const partPrices: Record<ComponentId, readonly PartPrice[]> = {
  cooler: [
    { amount: 250000, basis: "핀 손상부 보수 1회" },
    { amount: 450000, basis: "누설 구간 보수 1회" },
    { amount: 750000, basis: "팬·모터 1세트" },
    { amount: 1850000, basis: "핀·튜브 포함 코어 1개" },
  ],
  valve: [
    { amount: 250000, basis: "스풀 교체·정비 1개" },
    { amount: 60000, basis: "복귀 스프링 1세트" },
    { amount: 650000, basis: "유로 포함 블록 1개" },
  ],
  pump: [
    { amount: 850000, basis: "본체·덮개 1세트" },
    { amount: 280000, basis: "구동 기어 1개" },
    { amount: 220000, basis: "종동 기어 1개" },
    { amount: 180000, basis: "구동축 1개" },
    { amount: 240000, basis: "측판 1세트" },
    { amount: 200000, basis: "축 지지 부품 1세트" },
    { amount: 180000, basis: "축 씰·패킹 1세트" },
    { amount: 160000, basis: "연결부 보수 또는 피팅 1세트" },
  ],
  accumulator: [
    { amount: sparePart("accumulator-bladder-kit")?.unitPriceKrw, basis: "블래더 수리 키트 1세트 · 예비품 구매 단가" },
    { amount: 1400000, basis: "챔버 측 몸체·오일 밸브 1식" },
    { amount: 350000, basis: "장착 게이지·충전 밸브 1세트" },
  ],
};

export function rigPartPrice(part: ComponentId, index: number) {
  return partPrices[part][index];
}
