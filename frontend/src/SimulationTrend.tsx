import { useId, useState } from "react";
import { sensors } from "./monitoring";
import type { SensorId } from "./monitoring";
import { baseline, levelText, limits, visibleEvents } from "./simulation";
import type { Run } from "./simulation";

const markerLabels = {
  sign: "징후",
  caution: "주의",
  risk: "위험",
  inspect: "점검",
  action: "조치",
  normal: "복귀",
};

export function SimulationTrend({
  run,
  sensor,
  capacity,
  onCycle,
}: {
  run: Run;
  sensor: SensorId;
  capacity?: number;
  onCycle?: (cycle: number) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState<number | null>(null);
  const [fullHistory, setFullHistory] = useState(false);
  const meta = sensors[sensor];
  const reference = baseline(run.config)[sensor];
  const frame = run.frames.at(-1);
  const evidence = frame?.evidence.find((item) => item.id === sensor);
  const frames = capacity || fullHistory ? run.frames : run.frames.slice(-60);
  const count = frames.length;
  const current = Math.max(0, count - 1);
  const point =
    onCycle || selected === null
      ? current
      : Math.max(0, Math.min(current, selected - (frames[0]?.cycle ?? 1)));
  const active = frames[point];
  if (!frame || !active)
    return <div className="sim-chart-empty">시작을 누르면 Cycle 1의 센서 추이가 표시됩니다.</div>;

  const observed = frames.map((f) => f.values[sensor]);
  const thresholds = evidence
    ? [
        {
          label: "주의",
          value: reference + evidence.delta * limits.caution,
          color: "var(--amber)",
        },
        { label: "위험", value: reference + evidence.delta * limits.risk, color: "var(--red)" },
      ]
    : [];
  const values = [...observed, reference, ...thresholds.map((threshold) => threshold.value)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = Math.max((max - min) * 0.18, Math.abs(reference) * 0.008, 0.001);
  const low = min - padding;
  const high = max + padding;
  const x = (index: number) => 60 + (index / Math.max(5, (capacity ?? count) - 1)) * 680;
  const y = (value: number) => 178 - ((value - low) / (high - low)) * 155;
  const levels = Array.from({ length: 5 }, (_, i) => low + ((high - low) * i) / 4);
  const markers = visibleEvents(run).filter(
    (e) => e.cycle >= frames[0].cycle && Object.prototype.hasOwnProperty.call(markerLabels, e.kind),
  );
  return (
    <figure className="sim-chart">
      {!capacity && run.frames.length > 60 && (
        <div className="sim-chart-caption">
          <span>{fullHistory ? "전체 운전 기록" : "최근 60 Cycle"}</span>
          <button
            className="sim-button"
            onClick={() => {
              setFullHistory(!fullHistory);
              setSelected(null);
            }}
          >
            {fullHistory ? "최근 60 Cycle 보기" : "전체 기록 보기"}
          </button>
        </div>
      )}
      <svg
        viewBox="0 0 760 224"
        role="img"
        aria-label={`${sensor} ${count}개 사이클 추이. 단위 ${meta.unit}`}
      >
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop offset="0%" stopColor="var(--blue)" stopOpacity=".2" />
            <stop offset="100%" stopColor="var(--blue)" stopOpacity=".01" />
          </linearGradient>
        </defs>
        {levels.map((value) => (
          <g key={value}>
            <line x1="60" x2="740" y1={y(value)} y2={y(value)} className="sim-gridline" />
            <text x="52" y={y(value) + 4} textAnchor="end">
              {value.toFixed(meta.decimals)}
            </text>
          </g>
        ))}
        <text x="12" y="13">
          {meta.unit}
        </text>
        <line
          x1="60"
          x2="740"
          y1={y(reference)}
          y2={y(reference)}
          stroke="var(--muted)"
          strokeDasharray="5 4"
        >
          <title>
            정상 기준 {reference.toFixed(meta.decimals)} {meta.unit}
          </title>
        </line>
        {thresholds.map(({ label, value, color }) => (
          <g key={label}>
            <line x1="60" x2="740" y1={y(value)} y2={y(value)} stroke={color} strokeDasharray="7 5">
              <title>
                {label} 이동평균 기준 {value.toFixed(meta.decimals)} {meta.unit}
              </title>
            </line>
            <text className="sim-threshold-label" x="734" y={y(value) - 4} textAnchor="end">
              {label} 기준
            </text>
          </g>
        ))}
        {count > 1 && (
          <polygon
            points={`${x(0)},178 ${observed.map((v, i) => `${x(i)},${y(v)}`).join(" ")} ${x(current)},178`}
            fill={`url(#${id})`}
          />
        )}
        <polyline
          points={observed.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
          stroke="var(--blue-text)"
          strokeWidth="2.4"
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
        {markers.map((event, i) => {
          const at = x(event.cycle - frames[0].cycle);
          return (
            <g key={i} className={`sim-marker sim-${event.kind}`}>
              <title>
                Cycle {event.cycle} · {markerLabels[event.kind as keyof typeof markerLabels]} ·{" "}
                {event.reason}
              </title>
              <line x1={at} x2={at} y1="23" y2="178" stroke="currentColor" strokeDasharray="2 4" />
              <circle cx={at} cy={27 + (i % 3) * 8} r="3.5" fill="currentColor" />
            </g>
          );
        })}
        <line
          x1={x(current)}
          x2={x(current)}
          y1="23"
          y2="178"
          stroke="var(--blue-text)"
          opacity=".4"
        />
        <circle cx={x(point)} cy={y(active.values[sensor])} r="4.5" fill="var(--blue-text)" />
        <text x="60" y="198">
          {frames[0].cycle}
        </text>
        {!capacity && count > 1 && (
          <text x={Math.max(90, x(current))} y="198" textAnchor="end">
            {frame.cycle}
          </text>
        )}
        {capacity && (
          <text x="740" y="198" textAnchor="end">
            {capacity}
          </text>
        )}
        <text x="400" y="215" textAnchor="middle">
          {run.config.mode === "uci" ? "UCI 원본 Cycle" : "시뮬레이션 Cycle"}
        </text>
      </svg>
      <figcaption className="sim-chart-caption">
        <span>파란 선 센서값 · 점선 정상 기준 · 세로 마커 이벤트</span>
        <span>
          Cycle {active.cycle} · {active.values[sensor].toFixed(meta.decimals)} {meta.unit} ·{" "}
          {levelText[active.level]}
          {active.source && ` · 원본 ID ${active.source.id}`}
        </span>
        <input
          type="range"
          min="0"
          max={onCycle && capacity ? capacity - 1 : current}
          value={point}
          disabled={!current && !onCycle}
          aria-label={onCycle ? "현재 Cycle 이동" : "그래프 사이클 조회"}
          aria-valuetext={`Cycle ${active.cycle}`}
          onChange={(event) => {
            const index = Number(event.target.value);
            if (onCycle) onCycle(index + 1);
            else setSelected(index === current ? null : frames[index].cycle);
          }}
        />
        {evidence && (
          <span>
            이동평균 {evidence.mean.toFixed(meta.decimals)} {meta.unit}
          </span>
        )}
      </figcaption>
    </figure>
  );
}
