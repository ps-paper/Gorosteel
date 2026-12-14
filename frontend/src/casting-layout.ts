import type { IndustrialPoint } from "./industrial-geometry";

export type FloorArea = { x1: number; x2: number; z1: number; z2: number };
export type GroundPoint = [x: number, z: number];
export const area = (x1: number, x2: number, z1: number, z2: number): FloorArea => ({ x1, x2, z1, z2 });
export const floorY = -.085;
export const hpuScale = 1.22;

// The tank stays at the existing model origin so inspection poses retain their reference frame.
export const plant = {
  cabinet: [5.75, 0, -1.95],
  cooler: [3.65, 0, .03],
  coolerYaw: 0,
  barrierZ: -4.1,
  gateX: 9.1,
  exitZ: 5.65,
  exitHalfWidth: 1.3,
  wallX: 15.6,
} satisfies Record<string, number | IndustrialPoint>;

export const stationFoundation = area(-2.525, 4.65, -1.52, 1.52);
export const coolerMount = { width: 1.55, depth: 1.05, top: .255 };

export const walkways = {
  main: area(-18, 18, 4.65, 6.65),
  left: area(-4.25, -2.67, -3.28, 4.65),
  right: area(4.80, 6.48, -1.39, 4.65),
  rear: area(-4.25, 4.68, -3.28, -1.66),
  front: area(-4.25, 6.48, 1.66, 3.32),
  outerLeft: area(-10.4, -8.65, -3.97, 4.65),
  outerRight: area(8.12, 10.05, -3.97, 4.65),
} satisfies Record<string, FloorArea>;

export const maintenanceClearances = {
  cabinetDoor: area(4.94, 6.56, -1.51, -.82),
  cabinetWork: area(4.94, 6.56, -1.39, .15),
  coolerIntake: area(2.75, 4.55, 1.64, 3.26),
  coolerExhaust: area(2.75, 4.55, -3.21, -1.54),
} satisfies Record<string, FloorArea>;

export const waypoints: Record<string, GroundPoint> = {
  exitA: [-17, 5.65], exitB: [17, 5.65], front: [0, 2.50], rear: [0, -2.22],
  left: [-3.39, 1.21], right: [5.66, 1.21],
  cabinet: [5.75, -.66], cooler: [3.65, 2.59], gateA: [-9.1, -3.58], gateB: [9.1, -3.58],
};
export const inspectionPoints = {
  rear: ["HPU 후면", Math.PI], left: ["HPU 좌측", Math.PI / 2], right: ["HPU 우측", -Math.PI / 2],
  front: ["HPU 전면", 0],
  cabinet: ["제어반 전면", 0], cooler: ["냉각기 흡입측", 0],
  exitA: ["출입구 A", Math.PI / 2], exitB: ["출입구 B", -Math.PI / 2],
} as const;
export const trenches = [
  area(-1.44, 5.99, -.29, .34),
  area(5.62, 5.99, -2.14, .34),
  area(-1.13, -.39, -5.88, .28),
  area(-6.46, -.39, -5.90, -5.22),
  area(-6.47, -5.73, -6.69, -5.35),
] satisfies FloorArea[];

const coolerPivot: IndustrialPoint = [1.16, 0, -.267];
export function hpuWorld([x,y,z]: IndustrialPoint): IndustrialPoint {
  return [x*hpuScale,y*hpuScale,z*hpuScale];
}
export function equipmentPort(anchor: IndustrialPoint, [x,y,z]: IndustrialPoint): IndustrialPoint {
  return [anchor[0]+x,anchor[1]+y,anchor[2]+z];
}
export function coolerWorld([x,y,z]: IndustrialPoint): IndustrialPoint {
  const cos = Math.cos(plant.coolerYaw), sin = Math.sin(plant.coolerYaw);
  return [plant.cooler[0] + ((x-coolerPivot[0])*cos + (z-coolerPivot[2])*sin)*hpuScale, (y-.09)*hpuScale,
    plant.cooler[2] + ((z-coolerPivot[2])*cos - (x-coolerPivot[0])*sin)*hpuScale];
}
export const coolerOffset: IndustrialPoint = coolerWorld([0,0,0]).map(value=>value/hpuScale) as IndustrialPoint;
export const coolerInlet = coolerWorld([1.012,1.206,-.077]);
export const coolerOutlet = coolerWorld([1.475,.945,-.091]);

export function contains(area: FloorArea, x: number, z: number) {
  return x >= area.x1 && x <= area.x2 && z >= area.z1 && z <= area.z2;
}
