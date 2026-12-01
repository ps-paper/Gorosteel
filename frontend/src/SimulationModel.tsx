import { useState } from "react";
import { RigViewport } from "./RigViewport";
import { degradationTargets, rigParts } from "./rig-model";
import type { RigView } from "./rig-model";
import { equipment, getComponents } from "./monitoring";
import type { ComponentId } from "./monitoring";
import type { Frame } from "./simulation";
import { levelText } from "./simulation";

export default function SimulationModel({
  frame,
  focus,
  onSelect,
  onClose,
}: {
  frame: Frame;
  focus: ComponentId;
  onSelect: (id: ComponentId) => void;
  onClose: () => void;
}) {
  const level = frame.level === "sign" ? "caution" : frame.level;
  const items = getComponents(
    frame.source?.labels ??
      equipment.map((item) =>
        item.id !== frame.component || level === "normal"
          ? item.baseline
          : level === "caution"
            ? item.caution
            : ({ cooler: 3, valve: 80, accumulator: 90, pump: 2 } as const)[item.id],
      ),
  );
  const [selected, setSelected] = useState(focus);
  const [view, setView] = useState<RigView>("inside");
  const [part, setPart] = useState(degradationTargets[focus][level].partIndices[0] ?? 0);
  const model = rigParts[selected];
  return (
    <section className="panel sim-model" aria-label="교육용 3D 구성품">
      <div className="sim-head">
        <div>
          <h2>3D 구성품 점검</h2>
          <p>
            {levelText[frame.level]} · {frame.evidence.map((e) => e.id).join(" / ")} ·{" "}
            {frame.source
              ? "UCI 실험 라벨"
              : `가상 열화 ${(frame.progress * 100).toFixed(0)} / 115`}
          </p>
        </div>
        <button className="sim-button" onClick={onClose}>
          3D 닫기
        </button>
      </div>
      <p>강조된 내부 부위와 누설 경로는 교육용 예시입니다.</p>
      <div className="sim-actions">
        {items.map((item) => (
          <button
            className="sim-button"
            aria-pressed={selected === item.id}
            key={item.id}
            onClick={() => {
              setSelected(item.id);
              setPart(degradationTargets[item.id][item.severity].partIndices[0] ?? 0);
              setView("inside");
              onSelect(item.id);
            }}
          >
            {item.name}
          </button>
        ))}
      </div>
      <RigViewport
        items={items}
        selected={selected}
        view={view}
        activePart={part}
        highlightPart
        onSelect={(id) => {
          setSelected(id);
          setPart(0);
          onSelect(id);
        }}
        onView={setView}
        onEquipment={onClose}
      />
      {view === "inside" && (
        <div className="sim-actions">
          {model.parts.map((p, i) => (
            <button
              className="sim-button"
              key={p.name}
              aria-pressed={part === i}
              onClick={() => setPart(i)}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      {view === "inside" && <p>{model.parts[part].desc}</p>}
    </section>
  );
}
