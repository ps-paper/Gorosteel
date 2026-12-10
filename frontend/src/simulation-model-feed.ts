import { equipment } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { sourceCycleId, rigId } from "./uci-mapping";

export type ModelReading = {
  reference?: ReferenceReading;
  score?: number; threshold?: number; health?: number; predicted?: Severity;
  confidence?: number; evidence?: string; normalizedScore?: number; normalBaseline?: number; rulCycles?: number;
  rulLowerCycles?: number; rulLimit?: "risk-entry" | "functional-failure";
  rulMinutes?: number; rulLowerMinutes?: number;
  rulUnit?: "virtual-minutes";
  rulValidated?: boolean; continuedOperationAllowed?: boolean; safetyStop?: boolean;
  rulPfCycles?: number; rulDetectDelayCycles?: number;
  // Decision D11: experiment label shown next to the model judgment for comparison.
  label?: number; labelSeverity?: Severity;
  // FR-02 grade probabilities, FR-04 risk score and rank, FR-05 inspection recommendation.
  probabilities?: Partial<Record<Severity, number>>; riskProbability?: number; riskScore?: number; rank?: number;
  inspectionRecommended?: boolean;
  // Decision D12: accumulator judgment held while the cooler is predicted at risk; accumulator is low confidence.
  held?: boolean; lowConfidence?: boolean;
};
export type ModelContributions = { baseline: number; total: number; contributions: { sensor: string; value: number }[] };
export type ReferenceReading = { version: string; predicted: Severity; health: number; evidence?: string;
  explanation?: { lda: ModelContributions & { alternative: Severity }; health: ModelContributions & { method: "RF" | "Ridge" } };
};
export type ModelFrame = Partial<Record<ComponentId, ModelReading>>;

type ModelFeed = { version: string; referenceVersion?: string; frames: ReadonlyMap<number, ModelFrame> };
type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const scoreKeys = ["score", "threshold", "normalBaseline", "rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes",
  "rulPfCycles", "rulDetectDelayCycles", "riskScore", "rank", "label"] as const;
const ratioKeys = ["health", "confidence", "normalizedScore", "riskProbability"] as const;
const isSeverity = (value: unknown): value is Severity =>
  value === "normal" || value === "observe" || value === "caution" || value === "risk";

function contributionData(value: Fields): ModelContributions | undefined {
  if (!isNumber(value.baseline) || !isNumber(value.total) || !Array.isArray(value.contributions) ||
      !value.contributions.length || value.contributions.length > 17) return;
  const contributions = [];
  for (const entry of value.contributions) {
    if (!record(entry) || typeof entry.sensor !== "string" || !entry.sensor.trim() || !isNumber(entry.value)) return;
    contributions.push({ sensor: entry.sensor, value: entry.value });
  }
  return { baseline: value.baseline, total: value.total, contributions };
}

function readExplanation(value: unknown, predicted: Severity): ReferenceReading["explanation"] {
  if (!record(value) || !record(value.lda) || !record(value.health)) return;
  const { alternative } = value.lda;
  const { method } = value.health;
  if (!isSeverity(alternative) || alternative === predicted || (method !== "RF" && method !== "Ridge")) return;
  const lda = contributionData(value.lda);
  const health = contributionData(value.health);
  if (lda && health) return { lda: { ...lda, alternative }, health: { ...health, method } };
}

export function readReference(value: unknown): ReferenceReading | undefined {
  if (!record(value) || typeof value.version !== "string" || !value.version.trim() ||
      !isSeverity(value.predicted) || !isNumber(value.health) || value.health < 0 || value.health > 1) return;
  const explanation = readExplanation(value.explanation, value.predicted);
  return { version: value.version, predicted: value.predicted, health: value.health,
    evidence: typeof value.evidence === "string" ? value.evidence : undefined,
    ...(explanation ? { explanation } : {}) };
}

export function observationHealth(reading?: ModelReading) {
  return reading?.reference?.health ?? reading?.health;
}

export function frameForRun(feed: ModelFeed | undefined, source: number, version?: string, referenceVersion?: string) {
  if (!version || version !== feed?.version) return;
  const frame = feed.frames.get(source);
  if (!frame || feed.referenceVersion === referenceVersion) return frame;
  const operational: ModelFrame = {};
  for (const { id } of equipment) {
    const reading = frame[id];
    if (reading) {
      const { reference, ...values } = reading;
      // UCI label feeds attach RUL from the same versioned artifact as the LDA reference.
      if (reference && version.startsWith("uci-label-")) {
        for (const key of ["rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes", "rulUnit",
          "rulLimit", "rulValidated", "continuedOperationAllowed"] as const) delete values[key];
      }
      operational[id] = values;
    }
  }
  return operational;
}

export function parseSimulationModelFeed(payload: unknown): ModelFeed {
  if (!record(payload) || payload.rigId !== rigId || typeof payload.version !== "string" ||
      !payload.version.trim() || payload.scoreDirection !== "higher-is-more-anomalous" || !Array.isArray(payload.cycles)) {
    throw new Error("Invalid HYD-01 model artifact");
  }
  const frames = new Map<number, ModelFrame>();
  const referenceVersion = typeof payload.referenceVersion === "string" && payload.referenceVersion.trim()
    ? payload.referenceVersion : undefined;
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
      const reference = readReference(input.reference);
      if (reference && reference.version === referenceVersion) output.reference = reference;
      for (const key of [...scoreKeys, ...ratioKeys]) {
        const value = input[key];
        if (value === undefined || value === null) continue;
        if (!isNumber(value) || (key.startsWith("rul") && value < 0) || (ratioKeys.some(candidate => key === candidate) && (value < 0 || value > 1))) {
          throw new Error(`Invalid model field ${key}`);
        }
        output[key] = value;
      }
      if (input.predicted !== undefined && input.predicted !== null) {
        if (!isSeverity(input.predicted)) {
          throw new Error("Invalid model prediction");
        }
        output.predicted = input.predicted;
      }
      if (input.labelSeverity !== undefined && input.labelSeverity !== null) {
        if (!isSeverity(input.labelSeverity)) throw new Error("Invalid label severity");
        output.labelSeverity = input.labelSeverity;
      }
      if (input.probabilities !== undefined && input.probabilities !== null) {
        if (!record(input.probabilities)) throw new Error("Invalid grade probabilities");
        const probabilities: Partial<Record<Severity, number>> = {};
        for (const [grade, value] of Object.entries(input.probabilities)) {
          if (!isSeverity(grade) || !isNumber(value) || value < 0 || value > 1) throw new Error("Invalid grade probabilities");
          probabilities[grade] = value;
        }
        output.probabilities = probabilities;
      }
      for (const key of ["rulValidated", "continuedOperationAllowed", "safetyStop", "inspectionRecommended", "held", "lowConfidence"] as const) {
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
  return { version: payload.version, referenceVersion, frames };
}
