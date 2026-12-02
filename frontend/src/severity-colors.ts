import type { Severity } from "./monitoring";

export const severityColors: Record<Severity, string> = {
  risk: "#ff535e",
  caution: "#ffd34d",
  observe: "#42a5f5",
  normal: "#3fda96",
};
