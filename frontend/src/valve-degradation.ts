import type { Severity } from "./monitoring";

export type ValveScenario = "combined" | "spool" | "spring" | "passage" | "corrosion" | "crack" | "fracture" | "seizure" | "occlusion"
  | "inspection-contamination" | "inspection-stiction" | "inspection-spring";
export type ValveView = "section" | "transparent" | "exploded";
export const valveCycleSeconds = 8;
export const valveComparisonPlaybackRate = 2;
export const valveComparisonEmphasis = 5;
export const valveStroke = .16;
export const valveMeteringStart = .052;
export const valveSeverity: Record<Severity, number> = { normal: 0, observe: .24, caution: .5, risk: 1 };

export type ValveInspectionVisual = {
  strength: number;
  scenario: ValveScenario;
  note?: string;
};
export const cleanValve: ValveInspectionVisual = { strength: 0, scenario: "inspection-contamination" };

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };

export function valveParameters(strength: number, scenario: ValveScenario) {
  const level = clamp(strength);
  const grade = (warning: number, danger: number) =>
    level <= .5 ? warning * level * 2 : mix(warning, danger, level * 2 - 1);
  const spool = scenario === "combined" || scenario === "spool" || scenario === "seizure";
  const spring = scenario === "combined" || scenario === "spring" || scenario === "corrosion" || scenario === "crack" || scenario === "fracture";
  const passage = scenario === "combined" || scenario === "passage" || scenario === "occlusion";
  return {
    scratch: spool ? grade(.25, .85) : 0,
    groove: spool ? grade(.15, .80) : 0,
    roughness: spool ? grade(.20, .75) : 0,
    varnish: spool ? grade(.25, .85) : 0,
    particles: spool || scenario === "inspection-contamination" ? grade(.20, .80) : 0,
    friction: spool || scenario === "inspection-stiction" || scenario === "inspection-contamination" ? grade(.25, .85) : 0,
    set: spring ? grade(.20, .70) : 0,
    stiffnessLoss: spring ? grade(.08, .42) : 0,
    returnForceLoss: spring || scenario === "inspection-spring" ? grade(.20, .75) : 0,
    corrosion: scenario === "corrosion" ? grade(.19, .77) : 0,
    crack: scenario === "crack" || scenario === "fracture" ? grade(.10, .90) : 0,
    fracture: scenario === "fracture" ? smooth((level - .64) / .36) : 0,
    sludge: passage ? grade(.25, .90) : 0,
    restriction: passage ? grade(.20, .85) : 0,
    erosion: passage ? grade(.15, .70) : 0,
    seized: scenario === "seizure" ? smooth((level - .60) / .40) : 0,
    occluded: scenario === "occlusion" ? smooth((level - .64) / .36) : 0,
  };
}

export function valveFrame(time: number, p: ReturnType<typeof valveParameters>, visibility = 1) {
  const phase = ((time % valveCycleSeconds) + valveCycleSeconds) % valveCycleSeconds;
  const direction = phase < 4 ? 1 : -1;
  const local = phase % 4;
  const release = 2.04;
  // Bound the amplification so delayed motion and return still fit the command cycle.
  const emphasis = clamp((visibility - 1) / (valveComparisonEmphasis - 1));
  const delay = .10 + .60 * p.friction * (1 + 4 * emphasis) / (1 + 2.7 * p.friction * emphasis);
  const travelTime = .40 * (1 + (2.1 + .9 * emphasis) * p.friction);
  const bias = valveStroke * (.73 * p.fracture + .46 * p.seized);
  const endpoint = mix(1, .72 - .15 * emphasis, smooth((p.friction - .27) / .58)) * (1 - .88 * p.seized);
  const travel = (elapsed: number) => {
    const progress = clamp((elapsed - delay) / travelTime);
    const intermittent = .29 * smooth(progress / .31)
      + .38 * smooth((progress - .42) / .21) + .33 * smooth((progress - .77) / .23);
    return mix(smooth(progress), intermittent, clamp(p.friction * (1 + emphasis)));
  };
  const returnTime = .48 * (1 + 1.35 * p.returnForceLoss + .55 * p.stiffnessLoss + .48 * p.friction);
  const target = valveStroke * direction * endpoint;
  const positionAtRelease = mix(bias, target, travel(release));
  const position = local < release
    ? mix(bias, target, travel(local))
    : mix(positionAtRelease, bias, smooth((local - release) / returnTime));
  const opening = smooth((Math.abs(position) - valveMeteringStart) / (valveStroke - valveMeteringStart));
  const branch = position > 0 ? 1 : -1;
  const passageArea = (1 - .55 * p.restriction) * (1 - p.occluded);
  const response = smooth((local - delay - (.09 + .30 * p.restriction)) / .23);
  const supply = opening * (branch === 1 ? passageArea : 1) * response;
  return {
    position, direction, energized: local < release, branch, opening, supply, passageArea,
    leak: smooth((p.groove - .22) / .58) * .17,
  };
}
