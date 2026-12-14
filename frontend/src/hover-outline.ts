import * as T from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutlinePass } from "three/addons/postprocessing/OutlinePass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import type { Severity } from "./monitoring";

/** 호버 하이라이트 상태 색: 정상 녹색, 주의 노랑, 위험 빨강. */
export const hoverOutlineColors: Record<Severity, string> = {
  normal: "#22c55e",
  observe: "#facc15",
  caution: "#facc15",
  risk: "#ef4444",
};

const peakStrength = 4.2;
const fadeMs = 180;

/**
 * 설비 실제 메시 외곽선을 따라 그리는 호버 하이라이트(OutlinePass).
 * 재질·애니메이션은 건드리지 않고 화면 후처리로만 강조한다.
 * 대상이 바뀌거나 사라지면 강도를 서서히 낮춰 자연스럽게 사라지게 한다.
 */
export function createHoverOutline(renderer: T.WebGLRenderer, scene: T.Scene, camera: T.Camera) {
  const target = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(scene, camera);
  const pass = new OutlinePass(new T.Vector2(1, 1), scene, camera);
  const output = new OutputPass();
  pass.edgeThickness = 1.4;
  pass.edgeGlow = 0;
  pass.pulsePeriod = 0;
  pass.edgeStrength = 0;
  composer.addPass(renderPass);
  composer.addPass(pass);
  composer.addPass(output);
  let wanted: T.Object3D[] | undefined;
  let color = new T.Color(hoverOutlineColors.normal);
  let strength = 0;
  return {
    pass,
    /** 호버 대상과 상태 색을 지정한다. undefined면 서서히 사라진다. */
    set(objects: T.Object3D[] | undefined, severity: Severity = "normal") {
      wanted = objects?.length ? objects : undefined;
      if (wanted) {
        color = new T.Color(hoverOutlineColors[severity]);
        pass.selectedObjects = wanted;
      }
    },
    /** 매 프레임 호출. 하이라이트가 보여야 하면 true. */
    step(deltaMs: number) {
      const goal = wanted ? peakStrength : 0;
      const rate = peakStrength * Math.min(1, deltaMs / fadeMs);
      strength = goal > strength ? Math.min(goal, strength + rate) : Math.max(goal, strength - rate);
      if (strength <= 0.001 && !wanted) pass.selectedObjects = [];
      pass.edgeStrength = strength;
      pass.visibleEdgeColor.copy(color);
      pass.hiddenEdgeColor.copy(color).multiplyScalar(0.35);
      return pass.selectedObjects.length > 0 && strength > 0.001;
    },
    resize(width: number, height: number, pixelRatio: number) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
    },
    render() { composer.render(); },
    dispose() {
      renderPass.dispose();
      pass.dispose();
      output.dispose();
      composer.dispose();
    },
  };
}
