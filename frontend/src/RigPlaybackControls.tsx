import { useEffect, useState } from "react";
import { useId } from "react";
import { totalCycles } from "./uci-mapping";
import type { RigId } from "./uci-mapping";
import type { RigPlayback } from "./rig-playback";

export function RigPlaybackControls({
  rig,
  playback,
  variant = "standard",
}: {
  rig: RigId;
  playback: RigPlayback;
  variant?: "standard" | "seek" | "3d" | "minimal";
}) {
  const run = playback.run;
  const cycle = run.frames.at(-1)?.cycle ?? 1;
  const total = totalCycles(rig);
  const compact = variant === "seek";
  const threeD = variant === "3d";
  const minimal = variant === "minimal";
  const currentSpeed = playback.rate;
  const speeds = threeD && currentSpeed !== 30 ? [1, 2, 5, 10] : [1, 2, 5, 10, 30];
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState("");
  const errorId = useId();
  useEffect(() => {
    setTarget(null);
    setError("");
  }, [rig]);

  function seek(next: number) {
    playback.seek(next);
    setTarget(null);
    setError("");
  }

  function reset() {
    if (run.status !== "idle" && !window.confirm("이 설비의 재생 위치와 대응 이력을 초기화할까요?"))
      return;
    playback.reset();
    setTarget(null);
    setError("");
  }

  const playLabel =
    run.status === "idle" || run.status === "ended"
      ? "재생"
      : run.status === "running"
        ? "일시정지"
        : "계속 재생";
  return (
    <section
      className={threeD ? "factory-playback" : "sim-actions"}
      aria-label={`${rig} UCI 재생 제어`}
    >
      {threeD && (
        <div className="factory-playback-status">
          <strong>
            Cycle {cycle} / {total}
          </strong>
          <span role="status">
            {run.status === "ended"
              ? "재생 완료"
              : run.status === "running"
                ? "재생 중"
                : run.browsing
                  ? "데이터 탐색"
                  : run.status === "paused"
                    ? "일시정지"
                    : "재생 대기"}
          </span>
        </div>
      )}
      {!compact && (
        <div className="sim-actions">
          {!minimal && <button className="sim-button" disabled={run.status === "idle"} onClick={() => seek(1)}>
            처음으로
          </button>}
          {threeD && (
            <button className="sim-button" disabled={cycle <= 1} onClick={() => seek(cycle - 1)}>
              1 Cycle 뒤로
            </button>
          )}
          <button
            className="sim-button sim-primary"
            disabled={run.status === "ended"}
            onClick={() => playback.toggle()}
          >
            {minimal
              ? (run.status === "running" ? "일시정지" : "Cycle 재생")
              : threeD
              ? playLabel
              : run.status === "idle"
                ? "시작"
                : run.status === "running"
                  ? "일시정지"
                  : "계속"}
          </button>
          {!minimal && <button
            className="sim-button"
            disabled={threeD ? cycle >= total : run.status !== "paused"}
            onClick={() => {
              if (threeD) seek(cycle + 1);
              else playback.step();
            }}
          >
            {threeD ? "1 Cycle 앞으로" : "1 Cycle 진행"}
          </button>}
          <label>
            배속{" "}
            <select
              value={currentSpeed}
              onChange={(event) => playback.speed(Number(event.target.value))}
            >
              {speeds.map((speed) => (
                <option key={speed} value={speed}>
                  {speed}×
                </option>
              ))}
            </select>
          </label>
          {!minimal && <button className="sim-button" disabled={run.status === "idle"} onClick={reset}>
            초기화
          </button>}
        </div>
      )}
      {threeD && (
        <label className="factory-cycle-slider">
          <span className="sr-only">사이클 진행 슬라이더</span>
          <input
            type="range"
            min="1"
            max={total}
            value={cycle}
            aria-valuetext={`Cycle ${cycle} / ${total}`}
            onPointerDown={() => playback.pause()}
            onChange={(event) => seek(Number(event.target.value))}
          />
        </label>
      )}
      {!minimal && <form
        className="sim-actions"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const next = Number(target ?? cycle);
          if (!Number.isInteger(next) || next < 1 || next > total) {
            setError(`1~${total} 사이의 정수 Cycle을 입력하세요.`);
            return;
          }
          seek(next);
        }}
      >
        <label>
          이동할 Cycle{" "}
          <input
            className="sim-cycle-input"
            type="number"
            min="1"
            max={total}
            required
            value={target ?? cycle}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setTarget(event.target.value);
              setError("");
            }}
          />
        </label>
        <button className="sim-button" type="submit">
          이동
        </button>
        {error && (
          <span className="sim-cycle-error" id={errorId} role="alert">
            {error}
          </span>
        )}
      </form>}
      {!compact && !threeD && !minimal && run.status === "ended" && <span>재생 완료</span>}
    </section>
  );
}
