import { buildScenario, createScenarioRun } from "./reconstructed-simulation";
import type { ModelFrame, ScenarioId, ScenarioRun } from "./reconstructed-simulation";
import { replayCycles } from "./uci-mapping";

type History = { simulationRun: ScenarioRun; archivedRuns: Record<string, ScenarioRun> };
type SavedRun = Omit<ScenarioRun, "scenario" | "frames" | "path"> & {
  scenario: ScenarioId; frames: [number, ModelFrame][]; path?: number[];
};
const key = "gorosteel.simulation.v1";

function serialize({ scenario, frames, path, ...run }: ScenarioRun): SavedRun {
  return { ...run, scenario: scenario.id, frames: frames.map(({ row, models }) => [row.id, models]),
    path: path?.map(row => row.id) };
}

function restore({ scenario, frames, path, ...run }: SavedRun): ScenarioRun {
  const rowFor = (id: number) => {
    const row = replayCycles[id];
    if (!row || row.id !== id) throw new Error("Invalid source Cycle");
    return row;
  };
  return { ...run, scenario: buildScenario(scenario), status: run.status === "running" ? "paused" : run.status,
    frames: frames.map(([id, models]) => ({ row: rowFor(id), models })), path: path?.map(rowFor) };
}

export function readSimulationHistory(): History {
  try {
    const value = localStorage.getItem(key);
    if (value) {
      const saved = JSON.parse(value) as { current: SavedRun; archive: SavedRun[] };
      return { simulationRun: restore(saved.current),
        archivedRuns: Object.fromEntries(saved.archive.map(run => [run.id, restore(run)])) };
    }
  } catch {
    // Storage may be disabled or contain an incompatible snapshot.
  }
  return { simulationRun: createScenarioRun(buildScenario("pump")), archivedRuns: {} };
}

export function saveSimulationHistory(history: History) {
  try {
    localStorage.setItem(key, JSON.stringify({ current: serialize(history.simulationRun),
      archive: Object.values(history.archivedRuns).map(serialize) }));
  } catch {
    // The in-memory session remains available if browser storage is full or disabled.
  }
}
