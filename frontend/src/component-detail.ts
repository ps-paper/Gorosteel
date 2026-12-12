import { indicators } from "./component-sensors";
import type { Indicator } from "./component-sensors";
import { equipment, sampleSeries } from "./monitoring";
import type { ComponentId } from "./monitoring";
import { replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";
import { summarize } from "./sensor-statistics";

export const componentDetailPath = (id: ComponentId) => `/equipment/${id}`;

const switchPressure = "PS1_switch";
type EvidenceId = Indicator | typeof switchPressure;

export const detailSpecs = {
  cooler: {
    levels: [100, 20, 3], confidence: "매우 높음", limits: null,
    evidence: ["CE_mean", "CP_mean", "TS1_mean"],
    evidenceNote: "냉각 효율과 동력을 온도 변화와 함께 비교합니다.",
    reason: "냉각 효율 저하, 열교환기 오염 또는 냉각 흐름 부족 가능성을 점검합니다.",
    checks: ["냉각 팬 작동 여부 및 모터 전류 확인", "열교환기 핀 오염 및 막힘 확인", "냉각수 또는 공기의 흐름 확인", "입·출구 온도 차 확인", "유압유 온도 상승 여부 확인"],
  },
  valve: {
    levels: [100, 90, 80, 73], confidence: "높음", limits: { p: .815, f: .13, trajectories: 36 },
    evidence: [switchPressure, "PS2_std", "FS1_mean"],
    evidenceNote: "전환 시점의 압력과 Cycle 전체의 압력 변동 및 유량을 함께 확인합니다.",
    reason: "전환 지연과 관련해 스풀 작동, 오염, 구동부 및 파일럿 압력을 점검합니다.",
    checks: ["스풀 고착 및 마모 여부 확인", "유압유 오염 및 필터 막힘 확인", "솔레노이드 전압 및 코일 상태 확인", "스프링 피로 여부 확인", "파일럿 압력 확인"],
  },
  pump: {
    levels: [0, 1, 2], confidence: "높음", limits: { p: .75, f: .25, trajectories: 12 },
    evidence: ["FS1_mean", "SE_mean", "EPS1_mean"],
    evidenceNote: "유량과 효율을 모터 전력과 함께 비교해 내부 누설 점검에 참고합니다.",
    reason: "내부 누설, 흡입 측 공기 유입 및 구동부 정렬 상태를 순서대로 점검합니다.",
    checks: ["내부 누설 및 드레인 유량 확인", "내부 부품 마모 여부 확인", "흡입 측 공기 유입 및 캐비테이션 소음 확인", "펌프 케이싱 온도 및 진동 확인", "커플링 정렬 상태 확인"],
  },
  accumulator: {
    levels: [130, 115, 100, 90], confidence: "낮음", limits: { p: .8125, f: .125, trajectories: 3 },
    evidence: ["PS1_mean", "PS1_std", "TS1_mean"],
    evidenceNote: "압력 수준과 변동을 유온과 함께 확인합니다.",
    reason: "예충전 압력 저하와 가스 누설 가능성을 현장에서 확인합니다.",
    checks: ["질소 예충전 압력 직접 측정 및 온도 보정 비교", "가스 충전 밸브 누설 확인", "블래더 및 피스톤 씰 손상 확인", "축압기 출구 압력 변동 확인"],
  },
} satisfies Record<ComponentId, {
  levels: number[]; confidence: string; limits: { p: number; f: number; trajectories: number } | null;
  evidence: EvidenceId[]; evidenceNote: string; reason: string; checks: string[];
}>;

export function healthIndex(id: ComponentId, label: number | undefined) {
  if (label === undefined || !detailSpecs[id].levels.includes(label)) return undefined;
  if (id === "pump") return 1 - label / 2;
  const levels = detailSpecs[id].levels;
  const healthy = levels[0];
  const degraded = levels[levels.length - 1];
  return (label - degraded) / (healthy - degraded);
}

const stableNormal = replayCycles.filter(row =>
  row.labels[4] === 0 && equipment.every((item, index) => row.labels[index] === item.baseline),
);

function readEvidence(row: ReplayCycle, id: EvidenceId) {
  if (id !== switchPressure) return row.features[id];
  const window = sampleSeries(row.id)?.PS1.slice(5, 10);
  return window?.length === 5 && window.every(Number.isFinite)
    ? window.reduce((sum, value) => sum + value, 0) / window.length : undefined;
}

export function monitoringEvidence(component: ComponentId, row: ReplayCycle) {
  const references = stableNormal.filter(normal => normal.id !== row.id);
  return detailSpecs[component].evidence.map(id => {
    const meta = id === switchPressure
      ? { name: "전환 구간 PS1 (5–10초) 평균", unit: "bar", decimals: 2 }
      : indicators[id];
    const baselineValues = references.flatMap(normal => {
      const value = readEvidence(normal, id);
      return value !== undefined && Number.isFinite(value) ? [value] : [];
    });
    const stats = summarize(baselineValues);
    return {
      id, ...meta, current: readEvidence(row, id),
      baseline: stats?.mean, minimum: stats?.min, maximum: stats?.max, count: stats?.count ?? 0,
      unavailable: id === switchPressure ? "전환 구간 데이터 미확보" : "측정값 미확보",
    };
  });
}

/**
 * 부품 상세의 잔여 수명·점검 간격 안내 (FR-24·25·29). 백엔드 메일(report.py _rul)과 같은 규칙이다.
 * - 판정 보류(D12) → 보류 사유, 냉각기 → 검증 불가(궤적 1개), P-F 간격이 없는 부품 → 검증 불가
 * - P 탐지 전(잔여 수명 없음) → "P-F 간격(N일) 이상 남음"
 * - 점검 간격 제안 = P-F 간격 ÷ 2, 이 값이 정기점검 주기보다 짧으면 "점검 주기 단축 권장"
 */
export function rulGuide(id: ComponentId, reading: { held?: boolean; rulPfCycles?: number; rulCycles?: number; rulLowerCycles?: number } | undefined,
  inspectionDays: number) {
  const pf = id === "pump" || id === "valve" ? reading?.rulPfCycles : undefined;
  const interval = pf === undefined ? undefined : Math.round(pf / 2 * 10) / 10;
  const plan = { pf, interval, shorten: interval !== undefined && interval < inspectionDays,
    intervalText: interval === undefined ? undefined : `P-F 간격 ${pf}일 ÷ 2 = ${interval}일` };
  if (reading?.held) return { ...plan, text: "보류 (냉각기 위험 예측, 냉각기 먼저 점검)", lower: undefined };
  if (id === "cooler") return { ...plan, text: "검증 불가 (열화 궤적 1개라 잔여 수명·P-F 곡선 없음)", lower: undefined };
  if (pf === undefined) return { ...plan, text: id === "accumulator" ? "검증 불가 (신뢰도 낮음·참고)" : "검증 불가", lower: undefined };
  if (reading?.rulCycles === undefined) return { ...plan, text: `P-F 간격(${pf}일) 이상 남음`, lower: undefined };
  return { ...plan, text: `${reading.rulCycles}일`, lower: reading.rulLowerCycles };
}

/**
 * 부품 상세 '모델 기여도': LDA가 이 판정을 차순위 등급 대신 고른 점수 차이를 센서별로 나눈 값(reference.explanation.lda)에서
 * 크기가 큰 센서 상위 n개를 비중(%)으로 보여준다. 비중 = |기여| ÷ 전체 |기여| 합. 판정 쪽으로 민 센서인지(toward)도 함께 준다.
 */
export function ldaTop(reading: { reference?: { explanation?: { lda: { contributions: { sensor: string; value: number }[] } } } } | undefined, n = 3) {
  const contributions = reading?.reference?.explanation?.lda.contributions ?? [];
  const total = contributions.reduce((sum, { value }) => sum + Math.abs(value), 0);
  if (!total) return [];
  // 'other'(개별 센서로 나누지 않은 나머지)는 순위에서 빼고 비중 분모에만 넣는다 — 메일 판단 근거(백엔드 top_evidence)와 같은 규칙 (12/13).
  return contributions.filter(({ sensor }) => sensor !== "other").sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, n)
    .map(({ sensor, value }) => ({ sensor, label: sensorLabel(sensor), share: Math.round(Math.abs(value) / total * 100), toward: value >= 0 }));
}

/** 센서 코드 → 정비원이 읽는 이름. 대시보드 센서 이름(monitoring.ts)과 같게, 백엔드 model_feed.SENSOR_NAMES와 같은 표 (12/13). */
const sensorNames: Record<string, string> = {
  PS1: "시스템 압력", PS2: "라인 압력", PS3: "압력 3", PS4: "압력 4", PS5: "압력 5", PS6: "압력 6",
  EPS1: "모터 전력", FS1: "유량", FS2: "유량 2",
  TS1: "오일 온도", TS2: "온도 2", TS3: "온도 3", TS4: "온도 4",
  VS1: "진동", CE: "냉각 효율", CP: "냉각 동력", SE: "효율 계수",
};

/** 'TS4' → '온도 4 (TS4)', 'PS1_std' → '시스템 압력 (PS1_std)', 'other' → '기타 센서'. */
export function sensorLabel(sensor: string) {
  if (sensor === "other") return "기타 센서";
  const name = sensorNames[sensor.split("_")[0]];
  return name ? `${name} (${sensor})` : sensor;
}
