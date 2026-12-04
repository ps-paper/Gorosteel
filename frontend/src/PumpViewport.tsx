import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createPumpAssembly } from "./rig-model";
import { addFactoryLighting, createFactoryEnvironment, pumpCameraDirection, useFactoryTone } from "./factory-scene-lighting";
import { createNormalPumpFlow, createPumpLiquid, leakScene, pumpSpeed } from "./pump-liquid";
import { pumpClearances } from "./pump-model";
import type { LeakMode } from "./pump-model";

export type PumpClock = { anchor: number; elapsed: number; rate: number; playing: boolean };
export const pumpElapsed = (clock: PumpClock, now = performance.now()) =>
  clock.elapsed + (clock.playing ? Math.max(0, now - clock.anchor) * clock.rate / 1000 : 0);

export type PumpCameraLink = { pose?: { source: object; position: T.Vector3; target: T.Vector3 }; owner?: object };

const { plateFace } = pumpClearances;

type Props = {
  selected?: number;
  onSelect?: (index: number) => void;
  mode?: LeakMode | "sequence";
  grade?: number;
  exploded?: boolean;
  clock?: PumpClock;
  framing?: "auto" | "whole" | "close" | "manual";
  resetCamera?: number;
  cameraLink?: PumpCameraLink;
  onManualCamera?: () => void;
};

export function PumpViewport(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ antialias: true });
    } catch {
      setUnavailable(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.outputColorSpace = T.SRGBColorSpace;
    useFactoryTone(renderer);
    node.append(renderer.domElement);
    const scene = new T.Scene();
    addFactoryLighting(scene);
    const environment = createFactoryEnvironment(renderer);
    scene.environment = environment.texture;
    const camera = new T.PerspectiveCamera(38, 1, 0.04, 30);
    const direction = new T.Vector3(...pumpCameraDirection).normalize();
    camera.position.copy(direction).multiplyScalar(5.5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.minDistance = 0.7;
    controls.maxDistance = 10;
    controls.enableDamping = true;
    controls.zoomToCursor = false;
    controls.listenToKeyEvents(node);
    const { root, parts, casing, fixed, rotate } = createPumpAssembly(scene);
    root.position.set(0, 0, 0);
    root.scale.setScalar(1);
    casing.visible = false;
    fixed.visible = false;
    root.updateWorldMatrix(true, false);
    const frontCover = casing.getObjectByName("pump-front-cover")?.clone();
    if (frontCover) {
      frontCover.visible = false;
      root.add(frontCover);
    }
    const plates = parts[4];
    const plateDepths = plates.children.map(plate => plate.position.z);
    const frontPlate = plates.children.find(plate => plate.position.z === plateFace);
    let separation = 0;
    const pumpBounds = new T.Box3();
    for (const part of parts) pumpBounds.expandByObject(part);
    const pumpCenter = pumpBounds.getCenter(new T.Vector3());
    const liquid = current.current.mode ? createPumpLiquid() : undefined;
    if (liquid) root.add(liquid.group);
    const normalFlow = current.current.mode ? createNormalPumpFlow() : undefined;
    if (normalFlow) root.add(normalFlow.dots);

    const highlights = new Map<T.Mesh, T.MeshStandardMaterial>();
    const brightMaterials = new Map<T.MeshStandardMaterial, T.MeshStandardMaterial>();
    const subduedMaterials = new Map<T.MeshStandardMaterial, T.MeshStandardMaterial>();
    const outlines = new Map<T.Mesh, T.LineSegments>();
    const outlineMaterial = new T.LineBasicMaterial({ color: "#9feeff", toneMapped: false, transparent: true, opacity: 0.9 });
    let highlighted: number | undefined;
    function highlight(index: number | undefined) {
      if (index === highlighted) return;
      for (const [mesh, material] of highlights) mesh.material = material;
      highlights.clear();
      for (const outline of outlines.values()) outline.visible = false;
      highlighted = index;
      if (index === undefined) return;
      parts.forEach((part, partIndex) => part.traverse(mesh => {
        if (!(mesh instanceof T.Mesh) || !(mesh.material instanceof T.MeshStandardMaterial)) return;
        const original = mesh.material;
        const active = partIndex === index;
        const variants = active ? brightMaterials : subduedMaterials;
        let material = variants.get(original);
        if (!material) {
          material = original.clone();
          material.color.lerp(new T.Color(active ? "#62d9ee" : "#202d36"), active ? 0.55 : 0.62);
          if (active) {
            material.emissive.set("#23839c");
            material.emissiveIntensity = 0.35;
          }
          variants.set(original, material);
        }
        highlights.set(mesh, original);
        mesh.material = material;
        if (active) {
          let outline = outlines.get(mesh);
          if (!outline) {
            outline = new T.LineSegments(new T.EdgesGeometry(mesh.geometry, 30), outlineMaterial);
            mesh.add(outline);
            outlines.set(mesh, outline);
          }
          outline.visible = true;
        }
      }));
    }

    let visible = false;
    let frame = 0;
    let time = 0;
    let previous: number | undefined;
    let view = "";
    const cameraSource = {};
    let appliedPose: PumpCameraLink["pose"];
    let applyingPose = false;
    let movement: { target: T.Vector3; offset: T.Vector3 } | undefined;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    function applyLinkedCamera(link: PumpCameraLink | undefined) {
      const pose = link?.pose;
      if (!pose || pose === appliedPose || pose.source === cameraSource) return;
      movement = undefined;
      applyingPose = true;
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = true;
      camera.position.copy(pose.position);
      controls.target.copy(pose.target);
      controls.update();
      applyingPose = false;
      appliedPose = pose;
    }

    function draw(now: number) {
      frame = 0;
      if (!visible || document.hidden) return;
      time += previous === undefined || reducedMotion.matches
        ? 0 : Math.min(0.05, (now - previous) / 1000);
      previous = now;
      const { selected, mode, grade, clock, framing, resetCamera, cameraLink, exploded } = current.current;
      const elapsed = clock ? pumpElapsed(clock, now) : time;
      const shot = mode ? leakScene(elapsed, mode) : undefined;
      const closeup = !cameraLink && !exploded && grade !== undefined && grade !== 0 &&
        (framing === "close" || (framing === "auto" && !!shot?.closeup));
      const goal = exploded ? 1 : 0;
      separation = reducedMotion.matches || Math.abs(goal - separation) < 0.003
        ? goal : T.MathUtils.lerp(separation, goal, 0.15);
      parts[0].position.z = -0.9 * separation;
      plates.children.forEach((plate, index) => {
        plate.position.z = plateDepths[index] + (plate === frontPlate ? 0.82 : -0.44) * separation;
      });
      if (frontCover) {
        frontCover.visible = separation > 0.1;
        frontCover.position.z = 0.51 + 1.62 * separation;
      }
      rotate(elapsed * pumpSpeed);
      highlight(current.current.onSelect ? selected : undefined);
      normalFlow?.update(elapsed);
      if (liquid && mode) {
        liquid.group.visible = grade !== undefined && grade !== 0;
        if (liquid.group.visible) liquid.update(elapsed, mode, grade,
          parts[0].position.z, frontPlate ? frontPlate.position.z - plateFace : 0);
      }

      const next = [selected, closeup ? shot?.mode : "", framing, resetCamera, Boolean(cameraLink), exploded].join("/");
      if (view !== next) {
        if (framing === "manual") {
          movement = undefined;
        } else {
          const target = pumpCenter.clone();
          let distance = camera.aspect < 1.15 ? 6.1 : 5.35;
          let angle = direction;
          if (exploded) {
            distance = camera.aspect < 1.15 ? 8.6 : 7.5;
            angle = new T.Vector3(-0.59, 0.37, 1).normalize();
          } else if (selected !== undefined) {
            new T.Box3().setFromObject(parts[selected]).getCenter(target);
            distance *= [0.84, 0.63, 0.66, 0.60, 0.76, 0.68, 0.68, 0.76][selected];
            if (selected === 1 || selected === 2) {
              angle = new T.Vector3(selected === 1 ? -0.30 : 0.34, 0.72, 1)
                .applyQuaternion(root.quaternion).normalize();
            }
          }
          if (shot && closeup) {
            target.set(shot.mode === "tip" ? 1.15 : 0.89, shot.mode === "tip" ? 0.04 : 0.20, 0.14);
            root.localToWorld(target);
            distance *= shot.mode === "tip" ? 0.51 : 0.46;
            angle = new T.Vector3(shot.mode === "tip" ? 0.58 : 0.42, 0.28, 1).applyQuaternion(root.quaternion).normalize();
          }
          const offset = angle.clone().multiplyScalar(distance);
          if (cameraLink) {
            movement = undefined;
            controls.target.copy(target);
            camera.position.copy(target).add(offset);
          } else {
            movement = { target, offset };
          }
        }
        view = next;
      }

      applyLinkedCamera(cameraLink);
      if (movement) {
        controls.target.lerp(movement.target, 0.13);
        const destination = movement.target.clone().add(movement.offset);
        camera.position.lerp(destination, 0.13);
        if (camera.position.distanceToSquared(destination) < 0.0001) movement = undefined;
      }
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(draw);
    }
    function scheduleAnimation() {
      if (visible && !document.hidden) {
        if (!frame) frame = requestAnimationFrame(draw);
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
        previous = undefined;
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      scheduleAnimation();
    });
    observer.observe(node);
    document.addEventListener("visibilitychange", scheduleAnimation);
    const resize = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = node;
      if (clientWidth && clientHeight) {
        camera.aspect = clientWidth / clientHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(clientWidth, clientHeight);
      }
    });
    resize.observe(node);
    const ray = new T.Raycaster();
    let pointer: T.Vector2 | undefined;
    const start = (event: PointerEvent) => { pointer = new T.Vector2(event.clientX, event.clientY); movement = undefined; };
    function manualCamera() {
      movement = undefined;
      const link = current.current.cameraLink;
      applyLinkedCamera(link);
      if (link) link.owner = cameraSource;
      current.current.onManualCamera?.();
    }
    function publishCamera() {
      const link = current.current.cameraLink;
      if (!link || link.owner !== cameraSource || applyingPose || movement) return;
      link.pose = { source: cameraSource, position: camera.position.clone(), target: controls.target.clone() };
    }
    const manualKey = (event: KeyboardEvent) => { if (event.key.startsWith("Arrow")) manualCamera(); };
    controls.addEventListener("start", manualCamera);
    controls.addEventListener("change", publishCamera);
    node.addEventListener("keydown", manualKey, true);
    const pick = (event: PointerEvent) => {
      if (!current.current.onSelect || !pointer || pointer.distanceTo(new T.Vector2(event.clientX, event.clientY)) > 5) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new T.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1, 1 - (event.clientY - bounds.top) / bounds.height * 2), camera);
      let object = ray.intersectObjects(parts, true)[0]?.object;
      while (object?.parent && object.parent !== root) object = object.parent;
      const index = parts.findIndex(part => part === object);
      if (index >= 0) current.current.onSelect(index);
    };
    renderer.domElement.addEventListener("pointerdown", start);
    renderer.domElement.addEventListener("pointerup", pick);
    return () => {
      observer.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", scheduleAnimation);
      node.removeEventListener("keydown", manualKey, true);
      controls.removeEventListener("start", manualCamera);
      controls.removeEventListener("change", publishCamera);
      controls.dispose();
      if (liquid) {
        root.remove(liquid.group);
        liquid.dispose();
      }
      normalFlow?.dots.dispose();
      brightMaterials.forEach(material => material.dispose());
      subduedMaterials.forEach(material => material.dispose());
      for (const [mesh, outline] of outlines) {
        mesh.remove(outline);
        outline.geometry.dispose();
      }
      outlineMaterial.dispose();
      renderer.domElement.removeEventListener("pointerdown", start);
      renderer.domElement.removeEventListener("pointerup", pick);
      highlight(undefined);
      const geometries = new Set<T.BufferGeometry>();
      const materials = new Set<T.Material>();
      scene.traverse(object => {
        if (object instanceof T.Mesh || object instanceof T.Line) {
          geometries.add(object.geometry);
          for (const material of [object.material].flat()) materials.add(material);
        }
      });
      geometries.forEach(geometry => geometry.dispose());
      materials.forEach(material => material.dispose());
      renderer.dispose();
      environment.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  return <div className="pump-canvas" ref={host} tabIndex={0} role="region"
    aria-label={props.mode ? "내부 누설 3D 뷰어" : "유압 펌프 절개 3D 뷰어"}>
    {unavailable && <p role="status">3D 렌더링에는 WebGL이 필요합니다. 부품과 누설 원리 설명을 확인할 수 있습니다.</p>}
  </div>;
}
