import type { Vector3Tuple } from "three";

export const foundryViews = {
  station: { label: "설비 보기", position: [1.05, 2.85, 6.45], target: [1.05, 0.9, -0.1], maxDistance: 26 },
  // 사이트를 처음 열었을 때의 기본 화면: HPU와 뒤쪽 연주 라인이 함께 보이는 구도(선택 목록에는 없음).
  opening: { label: "첫 화면", position: [1.3, 4.9, 15.2], target: [0.8, 1.55, -2.2], maxDistance: 26 },
  field: { label: "작업자 시점", position: [-4.1, 1.72, 10.4], target: [.50, 1.48, -.65], maxDistance: 23 },
  hall: { label: "공장 전체", position: [13.1, 8.15, 15.4], target: [-1.7, 4.0, -6.55], maxDistance: 35 },
  production: { label: "생산라인", position: [7.75, 7.15, 3.9], target: [-3.3, 4.12, -8.7], maxDistance: 35 },
  layout: { label: "배치도", position: [2.3, 35, -4.84], target: [2.3, 0, -5.0], maxDistance: 46 },
  safety: { label: "안전 동선", position: [0, 34, 1.94], target: [0, 0, 1.8], maxDistance: 46 },
  walk: { label: "작업자 이동", position: [0, 1.64, 5.65], target: [0,1.64,0], maxDistance: 23 },
} as const satisfies Record<string, { label: string; position: Vector3Tuple; target: Vector3Tuple; maxDistance: number }>;

export type FoundryView = keyof typeof foundryViews;
export const selectableFoundryViews = ["station", "layout", "safety"] as const satisfies readonly FoundryView[];
