import type { ComponentId } from "./monitoring";
import type { MaintenanceAlert } from "./maintenance-simulation";

type Finding = readonly ["normal" | "abnormal" | "unknown", string];
type FieldScenario = {
  findings: Finding[];
  parts: Record<string, Finding>;
  observation: string;
  actionId: string;
  reason: string;
};

export function virtualFieldScenario(part: ComponentId, level: MaintenanceAlert["level"], seed: number): FieldScenario {
  switch (part) {
    case "pump": {
      const severeWear = level === "risk" && seed % 2 !== 0;
      return {
        findings: [
          ["abnormal", "케이스 드레인 유량이 점검 기준을 초과해 내부 누설 징후가 관찰됨"],
          severeWear ? ["abnormal", "기어 치면과 하우징에서 심한 마모를 확인"] : ["normal", "기어·하우징·축에 재사용을 막는 심한 마모는 없음"],
          ["normal", "흡입 측 공기 유입 징후와 캐비테이션 소음 없음"],
          ["normal", "케이싱 온도·진동의 추가 이상 없음"],
          ["normal", "커플링 정렬 상태 양호"],
        ],
        parts: {
          "pump-repair-kit": severeWear ? ["normal", "심한 마모로 키트만 교체하는 조건에 해당하지 않음"]
            : ["abnormal", "내부 누설을 확인했고 하우징과 축은 재사용 가능"],
          "pump-unit": severeWear ? ["abnormal", "기어·하우징의 심한 마모로 완제품 교체 검토 조건 충족"]
            : ["normal", "완제품 교체를 검토할 정도의 심한 마모 없음"],
        },
        observation: severeWear ? "드레인 점검에서 내부 누설이 나타났고, 분해 점검에서는 기어와 하우징의 심한 마모를 확인했습니다."
          : "드레인 점검에서 내부 누설 징후가 나타났습니다. 하우징과 축은 재사용 가능한 상태로 확인됐으며, 흡입 측 공기 유입과 커플링 정렬 이상은 관찰되지 않았습니다.",
        actionId: severeWear ? "pump-unit" : "repair",
        reason: severeWear ? "누설과 함께 기어·하우징의 심한 마모가 확인된 시연 조건이므로, 수리 키트만 적용하기보다 펌프 완제품 교체를 검토하는 편이 적절합니다."
          : "내부 누설이 확인됐고 하우징·축을 재사용할 수 있는 조건이므로, 펌프 완제품 교체보다 수리 키트를 우선 적용하는 편이 적절합니다. 작업 후 유량과 효율 회복을 확인하세요.",
      };
    }
    case "valve": {
      const residualLag = level === "risk";
      return {
        findings: [
          ["abnormal", residualLag ? "오염 조치 후에도 전환 지연과 스풀 고착이 남음" : "스풀 주변 오염 징후와 응답 지연 확인"],
          ["abnormal", "필터 차압 상승과 엘리먼트 오염 확인"],
          ["normal", "솔레노이드 전압과 코일 상태 양호"],
          ["normal", "복귀 스프링에 파손·피로 징후 없음"],
          ["normal", "파일럿 압력의 추가 이상 없음"],
        ],
        parts: {
          "return-filter-element": ["abnormal", "필터 차압 상승 및 오염 확인"],
          "proportional-valve": ["abnormal", "오염 조치 이후에도 밸브 전환 지연이 지속됨"],
        },
        observation: residualLag ? "점검에서 필터 오염이 확인됐고, 오염 조치 이후에도 밸브의 전환 지연이 남았습니다."
          : "점검에서 필터 차압 상승과 오염이 확인됐으며, 솔레노이드와 파일럿 압력에서 추가 이상은 관찰되지 않았습니다.",
        actionId: "repair",
        reason: residualLag ? "오염을 제거한 뒤에도 전환 이상이 남은 조건입니다. 시스템 오염을 처리하면서 필터와 비례 밸브를 교체하고 전환 응답을 다시 확인하는 편이 적절합니다."
          : "필터 오염과 차압 상승이 확인된 조건이므로, 필터 엘리먼트를 먼저 교체하고 밸브 응답을 재확인하는 편이 적절합니다.",
      };
    }
    case "cooler": {
      const persistentLoss = level === "risk";
      return {
        findings: [
          ["normal", "팬 회전과 모터 전류에서 추가 이상이 관찰되지 않음"],
          ["abnormal", "열교환 핀에 오염과 막힘이 관찰됨"],
          ["normal", "냉각 공기 흐름의 공급측 추가 이상 없음"],
          ["abnormal", persistentLoss ? "코어 청소 후에도 입·출구 온도 차 회복이 부족함" : "입·출구 온도 차 저하 확인"],
          ["abnormal", "오일 온도 상승 양상을 확인"],
        ],
        parts: { "oil-cooler": ["abnormal", "청소와 팬 확인 이후에도 냉각 효율이 회복되지 않음"] },
        observation: persistentLoss ? "팬 점검은 정상이었고, 코어를 청소한 뒤에도 오일 온도와 냉각 성능이 회복되지 않았습니다."
          : "점검에서 팬은 정상 작동했지만 열교환 핀의 오염과 막힘이 관찰됐습니다.",
        actionId: persistentLoss ? "repair" : "no-parts",
        reason: persistentLoss ? "청소와 팬 점검 후에도 냉각 성능 저하가 남은 조건이므로 오일 쿨러 교체를 검토하고, 동일 부하에서 오일 온도와 냉각 효율을 다시 확인하세요."
          : "팬 이상보다 코어 오염이 먼저 확인됐으므로, 부품 교체에 앞서 코어를 청소하고 냉각 성능을 다시 측정하는 편이 적절합니다.",
      };
    }
    case "accumulator": {
      const bladderDamage = level === "risk";
      return {
        findings: [
          ["abnormal", "예충전압이 설정 기준보다 낮음"],
          ["normal", "충전 밸브 외부 누설 징후 없음"],
          bladderDamage ? ["abnormal", "가스 측 오일 흔적을 확인했고 재충전 뒤에도 압력이 유지되지 않음"]
            : ["normal", "가스 측 오일 흔적이 없고 블래더 손상 징후 없음"],
          ["abnormal", "압력 유지 저하와 압력 맥동 증가를 확인"],
        ],
        parts: {
          "accumulator-charging-kit": ["abnormal", "예충전압이 낮고 현장 충전 공구가 없는 시연 조건"],
          "accumulator-bladder-kit": ["abnormal", "밸브 코어 이상 없이 가스 측 오일 흔적과 압력 유지 실패 확인"],
        },
        observation: bladderDamage ? "점검에서 가스 측에 오일 흔적이 있고, 충전 밸브 코어에 이상이 없어도 압력이 유지되지 않았습니다."
          : "점검에서 예충전압 저하가 확인됐지만, 가스 측 오일 흔적이나 블래더 손상 징후는 관찰되지 않았습니다. 현장 충전 공구가 없는 조건으로 설정했습니다.",
        actionId: "repair",
        reason: bladderDamage ? "가스 측 오일 흔적과 압력 유지 실패가 함께 확인된 조건이므로, 블래더 키트 교체를 검토하고 교체 후 압력 유지 여부를 확인하세요."
          : "블래더 손상 징후가 없는 예충전압 저하 조건이므로, 충전 공구를 확보해 충전 계통을 점검하고 예충전압 회복 여부를 확인하는 편이 적절합니다.",
      };
    }
  }
}
