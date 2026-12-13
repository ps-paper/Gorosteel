import { equipment } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { sourceCycleId, rigId } from "./uci-mapping";

/*
 * 모델 판정 파일의 형식과 검증.
 * 백엔드 model_feed.py가 만든 JSON(원본 사이클마다 4부품의 판정·건강지수·RUL·위험 점수)을 읽어,
 * 값의 범위와 종류를 하나씩 검사한 뒤 화면이 쓰는 ModelFrame으로 바꾼다. 하나라도 어긋나면 파일 전체를 거부한다.
 */

/** 한 부품의 한 사이클 판정. reference = LDA 기준 판정과 센서별 기여도(설명용). */
export type ModelReading = {
  reference?: ReferenceReading;
  score?: number; threshold?: number; health?: number; predicted?: Severity;
  confidence?: number; evidence?: string; normalizedScore?: number; normalBaseline?: number; rulCycles?: number;
  rulLowerCycles?: number; rulLimit?: "risk-entry" | "functional-failure";
  rulMinutes?: number; rulLowerMinutes?: number;
  rulUnit?: "virtual-minutes";
  rulValidated?: boolean; continuedOperationAllowed?: boolean; safetyStop?: boolean;
  rulPfCycles?: number; rulDetectDelayCycles?: number;
  // 결정 D11: 모델 판정 옆에 비교용으로 보이는 실험 라벨.
  label?: number; labelSeverity?: Severity;
  // FR-02 단계별 확률, FR-04 위험 점수와 점검 순위, FR-05 점검 권고.
  probabilities?: Partial<Record<Severity, number>>; riskProbability?: number; riskScore?: number; rank?: number;
  inspectionRecommended?: boolean;
  // 결정 D12: 냉각기가 위험으로 예측되면 축압기 판정은 보류(held)한다. 축압기는 신뢰도 낮음 표시.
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

/** 센서 기여도 목록 검증(최대 17개 센서). 형식이 하나라도 틀리면 설명 없이 둔다. */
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

/** LDA 기준 판정(reference) 읽기: 단계·건강지수(0~1)·설명. */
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

/** 운전 기록이 시작할 때 쓴 판정 파일 버전과 지금 파일이 같을 때만 그 사이클 판정을 돌려준다(다르면 섞지 않는다). */
export function frameForRun(feed: ModelFeed | undefined, source: number, version?: string, referenceVersion?: string) {
  if (!version || version !== feed?.version) return;
  const frame = feed.frames.get(source);
  if (!frame || feed.referenceVersion === referenceVersion) return frame;
  const operational: ModelFrame = {};
  for (const { id } of equipment) {
    const reading = frame[id];
    if (reading) {
      const { reference, ...values } = reading;
      // 실험 라벨 대체본은 RUL을 LDA 기준과 같은 버전 파일에서 붙이므로, 버전이 다르면 RUL 값을 뺀다.
      if (reference && version.startsWith("uci-label-")) {
        for (const key of ["rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes", "rulUnit",
          "rulLimit", "rulValidated", "continuedOperationAllowed"] as const) delete values[key];
      }
      operational[id] = values;
    }
  }
  return operational;
}

/** 판정 파일 전체 검증. HYD-01 리그·점수 방향·사이클 중복·알 수 없는 부품·값 범위를 모두 확인한다. */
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
