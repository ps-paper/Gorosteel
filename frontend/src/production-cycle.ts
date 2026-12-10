export const productionConfig = {
  castingSpeed: .85,
  dischargeSpeed: 1.64,
  targetSlabLength: 4.65,
  slabWidth: 1.52,
  slabThickness: .23,
  kerfWidth: .026,
  synchronization: .56,
  positioning: .44,
  preheating: .38,
  cutting: 1.65,
  retracting: .44,
  returning: .95,
  transportAcceleration: .7,
  coolingRate: .17,
  timeScale: 1,
} as const;

const config = productionConfig;
const cutStart = config.synchronization + config.positioning + config.preheating;
const cutEnd = cutStart + config.cutting;
const returnStart = cutEnd + config.retracting;
const readyAt = returnStart + config.returning;
const syncTravel = config.castingSpeed * config.synchronization / 2;
const releaseTravel = syncTravel + (cutEnd - config.synchronization) * config.castingSpeed;
const returnTravel = syncTravel + (returnStart - config.synchronization) * config.castingSpeed;

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const ease = (value: number) => clamp(value) ** 2 * (3 - 2 * clamp(value));

export function productionFrame(seconds: number) {
  const accumulatedCastLength = seconds * config.castingSpeed;
  const pitch = config.targetSlabLength + config.kerfWidth;
  const firstTrigger = pitch - syncTravel;
  const cuttingCycleId = Math.max(0, Math.floor((accumulatedCastLength - firstTrigger) / pitch) + 1);
  const phase = cuttingCycleId ? (accumulatedCastLength - firstTrigger - (cuttingCycleId - 1) * pitch) / config.castingSpeed : -1;
  const cutSlabCount = Math.max(0, Math.floor((accumulatedCastLength - firstTrigger - cutEnd * config.castingSpeed) / pitch) + 1);
  const releaseAt = (firstTrigger + (cutSlabCount - 1) * pitch) / config.castingSpeed + cutEnd;
  const front = accumulatedCastLength - cutSlabCount * pitch;
  const sled = phase < 0 ? 0 : phase < config.synchronization
    ? syncTravel * (phase / config.synchronization) ** 2
    : phase < returnStart ? syncTravel + config.castingSpeed * (phase - config.synchronization)
      : returnTravel * (1 - ease((phase - returnStart) / config.returning));
  const cuttingProgress = clamp((phase - cutStart) / config.cutting);
  const state = phase < 0 ? "FEEDING" : phase < config.synchronization ? "SYNCHRONIZING" :
    phase < cutStart - config.preheating ? "TORCH_POSITIONING" : phase < cutStart ? "PREHEATING" :
    phase < cutEnd ? "CUTTING" : phase < returnStart ? "TORCH_RETRACT" : phase < readyAt ? "CARRIAGE_RETURN" : "READY";
  const heat = state === "PREHEATING" || state === "CUTTING";
  const torchIn = ease((phase - config.synchronization) / config.positioning) *
    (1 - ease((phase - cutEnd) / config.retracting));

  return { accumulatedCastLength, cuttingCycleId, cutSlabCount, state, front, sled, cuttingProgress,
    heat, torchIn, releaseAt, releaseTravel, cutting: state === "CUTTING" };
}

export type ProductionFrame = ReturnType<typeof productionFrame>;

/**
 * 절단 공정 유한 상태 기계(FSM).
 * 상태는 누적 주조 시간(seconds)의 순수 함수로 결정한다. 따라서 프레임 속도와 무관하고(Delta Time은
 * seconds 누적에만 쓰임), 일시정지·되감기 시 상태가 누적되거나 어긋나지 않는다.
 * 각 상태의 진입·종료 조건은 phase(현재 절단 주기의 경과 초)로 정의하며, 전이는 아래 순서로만 일어난다.
 */
export type CuttingState = "IDLE" | "SLAB_TRANSFER" | "POSITION_DETECTION" | "CUTTER_SYNCHRONIZATION" |
  "TORCH_PREHEATING" | "CUTTING" | "CUT_COMPLETE" | "SLAB_SEPARATION" | "OUTFEED_TRANSFER" | "CUTTER_RETURN";

const detectionWindow = .14;
const completeWindow = .1;
const separationWindow = .2;
export const cuttingStateMachine: readonly { state: CuttingState; label: string; enter: string; exit: string; next: CuttingState }[] = [
  { state: "IDLE", label: "대기", enter: "가상 운전 정지 또는 0초", exit: "가상 운전 RUNNING", next: "SLAB_TRANSFER" },
  { state: "SLAB_TRANSFER", label: "슬래브 이송", enter: "주기 시작 전 또는 대차 복귀 완료", exit: "선단이 목표 길이 − 동기 이동거리에 도달", next: "POSITION_DETECTION" },
  { state: "POSITION_DETECTION", label: "절단 위치 감지", enter: "위치 센서가 목표 길이 도달 감지(phase 0)", exit: `phase ≥ ${detectionWindow}s`, next: "CUTTER_SYNCHRONIZATION" },
  { state: "CUTTER_SYNCHRONIZATION", label: "절단기 동기화", enter: "대차 가속 시작", exit: "대차 속도 = 주조 속도(phase ≥ synchronization)", next: "TORCH_PREHEATING" },
  { state: "TORCH_PREHEATING", label: "토치 하강·예열", enter: "동기 주행 확보", exit: "토치 하강(positioning)과 예열(preheating) 완료", next: "CUTTING" },
  { state: "CUTTING", label: "절단 중", enter: "예열 완료", exit: "토치가 폭 방향 반대편 끝 도달(진행률 1)", next: "CUT_COMPLETE" },
  { state: "CUT_COMPLETE", label: "절단 완료", enter: "진행률 1, 화염 차단", exit: `${completeWindow}s 경과`, next: "SLAB_SEPARATION" },
  { state: "SLAB_SEPARATION", label: "슬래브 분리", enter: "절단 슬래브를 독립 객체로 분리, 후단 롤 가속", exit: `${separationWindow}s 경과(커프 간격 확보)`, next: "OUTFEED_TRANSFER" },
  { state: "OUTFEED_TRANSFER", label: "후단 이송", enter: "분리 슬래브 가속 이송, 토치 상승", exit: "토치 상승 완료(retracting)", next: "CUTTER_RETURN" },
  { state: "CUTTER_RETURN", label: "절단기 복귀", enter: "토치 상승 완료", exit: "대차가 대기 위치 도달(returning)", next: "SLAB_TRANSFER" },
];

export function cuttingState(seconds: number, frame = productionFrame(seconds)): CuttingState {
  if (seconds <= 0) return "IDLE";
  if (frame.cuttingCycleId === 0) return "SLAB_TRANSFER";
  const phase = (frame.accumulatedCastLength - (config.targetSlabLength + config.kerfWidth - syncTravel)
    - (frame.cuttingCycleId - 1) * (config.targetSlabLength + config.kerfWidth)) / config.castingSpeed;
  if (phase < detectionWindow) return "POSITION_DETECTION";
  if (phase < config.synchronization) return "CUTTER_SYNCHRONIZATION";
  if (phase < cutStart) return "TORCH_PREHEATING";
  if (phase < cutEnd) return "CUTTING";
  if (phase < cutEnd + completeWindow) return "CUT_COMPLETE";
  if (phase < cutEnd + completeWindow + separationWindow) return "SLAB_SEPARATION";
  if (phase < returnStart) return "OUTFEED_TRANSFER";
  if (phase < readyAt) return "CUTTER_RETURN";
  return "SLAB_TRANSFER";
}

/** 모니터링 UI용 공정 값. 실측 센서가 아닌 시뮬레이션 값이다. */
export function productionTelemetry(seconds: number) {
  const frame = productionFrame(seconds);
  const state = cuttingState(seconds, frame);
  const age = Math.max(0, seconds - frame.releaseAt);
  const outfeedSpeed = frame.cutSlabCount
    ? config.castingSpeed + (config.dischargeSpeed - config.castingSpeed) * Math.min(1, age / config.transportAcceleration)
    : 0;
  return {
    state,
    stateLabel: cuttingStateMachine.find(item => item.state === state)?.label ?? state,
    slabId: `SL-${String(frame.cuttingCycleId || 1).padStart(4, "0")}`,
    slabLength: config.targetSlabLength,
    slabWidth: config.slabWidth,
    slabThickness: config.slabThickness,
    castingSpeed: seconds > 0 ? config.castingSpeed : 0,
    outfeedSpeed,
    /** 절단 직후 표면 온도 추정(°C): 900°C 전후에서 이송 시간에 따라 지수 냉각 */
    surfaceTemperature: Math.round(820 + 160 * Math.exp(-age * config.coolingRate * .35)),
    cutterActive: frame.heat,
    torchHeat: frame.heat,
    cuttingProgress: frame.cuttingProgress,
    cutCount: frame.cutSlabCount,
    rollersTurning: seconds > 0,
    carriageOffset: frame.sled,
  };
}

export type ProductionTelemetry = ReturnType<typeof productionTelemetry>;

export function slabTravel(age: number) {
  const ramp = Math.min(age, config.transportAcceleration);
  return config.castingSpeed * age + (config.dischargeSpeed - config.castingSpeed) *
    (ramp * ramp / (2 * config.transportAcceleration) + age - ramp);
}
