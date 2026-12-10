import { useEffect, useState } from "react";
import { createRun, endRun, log, tick } from "./simulation";
import type { Run } from "./simulation";
import { rigId, totalCycles } from "./uci-mapping";
import type { RigId } from "./uci-mapping";

export function createUciRun(rig: RigId, id = "") {
  return createRun({ mode: "uci", rig, scenario: "leak", load: "standard" }, id);
}

export function seekUci(run: Run, target: number): Run {
  if (!Number.isInteger(target) || target < 1 || target > totalCycles(run.config.rig)) return run;
  const rewind = target < run.frames.length;
  let next: Run = {
    ...run,
    status: "paused",
    browsing: true,
    ...(rewind && { frames: [], alert: undefined, above: 0, below: 0, severe: 0 }),
  };
  while (next.frames.length < target) next = tick(next);
  return { ...next, status: target === totalCycles(run.config.rig) ? "ended" : "paused" };
}

export function toggleUci(run: Run, session: string): Run {
  if (run.status === "idle") return tick({ ...run, id: session, status: "running" });
  if (run.status === "ended") return run;
  if (run.status === "running") return { ...run, status: "paused" };
  return log({ ...run, browsing: false, status: "running" }, "start", "UCI 설비 재생 시작");
}

function newSessionId() {
  return globalThis.crypto?.randomUUID?.() ?? `run-${Date.now()}`;
}

export function useRigPlayback(initialRate = 1) {
  const [run, setRun] = useState(() => createUciRun(rigId));
  const [rate, setRate] = useState(initialRate);
  useEffect(() => {
    if (run.status !== "running") return;
    const timer = window.setInterval(() => {
      setRun(current => current.status === "running" ? tick(current) : current);
    }, 1000 / rate);
    return () => window.clearInterval(timer);
  }, [run.status, rate]);

  return {
    run,
    rate,
    update: setRun,
    toggle: () => {
      const session = newSessionId();
      setRun(current => toggleUci(current, session));
    },
    speed: setRate,
    step: () => setRun(current => current.status === "paused" ? tick(current) : current),
    stop: () => setRun(endRun),
    pause: () => setRun(current => current.status === "running" ? { ...current, status: "paused" } : current),
    reset: () => {
      setRun(createUciRun(rigId));
      setRate(initialRate);
    },
    seek: (target: number) => {
      const session = newSessionId();
      setRun(current => seekUci(current.id ? current : { ...current, id: session }, target));
    },
  };
}

export type RigPlayback = ReturnType<typeof useRigPlayback>;
