import { equipment } from "./monitoring";
import type { ModelFrame, ModelReading } from "./reconstructed-simulation";
import { sourceCycleId, rigId } from "./uci-mapping";

type ModelFeed = { version: string; frames: ReadonlyMap<number, ModelFrame> };
type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const scoreKeys = ["score", "threshold", "normalBaseline", "rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes"] as const;
const ratioKeys = ["health", "confidence", "normalizedScore"] as const;

export function parseSimulationModelFeed(payload: unknown): ModelFeed {
  if (!record(payload) || payload.rigId !== rigId || typeof payload.version !== "string" ||
      !payload.version.trim() || payload.scoreDirection !== "higher-is-more-anomalous" || !Array.isArray(payload.cycles)) {
    throw new Error("Invalid HYD-01 model artifact");
  }
  const frames = new Map<number, ModelFrame>();
  for (const row of payload.cycles) {
    const id = record(row) && isNumber(row.sourceCycle) ? sourceCycleId(rigId, row.sourceCycle) : undefined;
    if (id === undefined || frames.has(id) || !record(row.components)) throw new Error("Invalid source Cycle");
    if (Object.keys(row.components).some(key => !equipment.some(item => item.id === key)))
      throw new Error("Unknown component diagnosis");
    const frame: ModelFrame = {};
    for (const item of equipment) {
      const input = row.components[item.id];
      if (input === undefined || input === null) continue;
      if (!record(input)) throw new Error("Invalid component diagnosis");
      const output: ModelReading = {};
      for (const key of [...scoreKeys, ...ratioKeys]) {
        const value = input[key];
        if (value === undefined || value === null) continue;
        if (!isNumber(value) || (key.startsWith("rul") && value < 0) || (ratioKeys.some(candidate => key === candidate) && (value < 0 || value > 1))) {
          throw new Error(`Invalid model field ${key}`);
        }
        output[key] = value;
      }
      if (input.predicted !== undefined && input.predicted !== null) {
        if (input.predicted !== "normal" && input.predicted !== "observe" && input.predicted !== "caution" && input.predicted !== "risk") {
          throw new Error("Invalid model prediction");
        }
        output.predicted = input.predicted;
      }
      for (const key of ["rulValidated", "continuedOperationAllowed", "safetyStop"] as const) {
        if (input[key] !== undefined && typeof input[key] !== "boolean") throw new Error(`Invalid model field ${key}`);
        if (typeof input[key] === "boolean") output[key] = input[key];
      }
      if (input.rulUnit === "virtual-minutes") output.rulUnit = input.rulUnit;
      if (input.rulLimit === "risk-entry" || input.rulLimit === "functional-failure") output.rulLimit = input.rulLimit;
      if (input.evidence != null && typeof input.evidence !== "string") throw new Error("Invalid model evidence");
      if (typeof input.evidence === "string") output.evidence = input.evidence;
      if (Object.keys(output).length) frame[item.id] = output;
    }
    frames.set(id, frame);
  }
  if (!frames.size) throw new Error("No Cycle results");
  return { version: payload.version, frames };
}
