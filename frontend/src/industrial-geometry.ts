import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export type IndustrialPoint = T.Vector3Tuple;
export type IndustrialBox = { at: IndustrialPoint; size: IndustrialPoint; rotation?: number };
export type IndustrialRod = { from: IndustrialPoint; to: IndustrialPoint; radius: number };

export function industrialNoise(u: number, v: number, cells: number, seed: number) {
  const x = u * cells, y = v * cells;
  const ix = Math.floor(x), iy = Math.floor(y);
  const fade = (t: number) => t * t * (3 - 2 * t);
  const hash = (x: number, y: number) => {
    const key = Math.imul(x % cells + seed, 374761393) ^ Math.imul(y % cells + seed, 668265263);
    return ((Math.imul(key ^ (key >>> 13), 1274126177) >>> 16) & 65535) / 65535;
  };
  return T.MathUtils.lerp(
    T.MathUtils.lerp(hash(ix, iy), hash(ix + 1, iy), fade(x - ix)),
    T.MathUtils.lerp(hash(ix, iy + 1), hash(ix + 1, iy + 1), fade(x - ix)),
    fade(y - iy),
  );
}

export function industrialSurface(tint: number, roughness: number, metalness = 0) {
  return new T.MeshStandardMaterial({ color: tint, roughness, metalness });
}

export function batchIndustrialDetails(group: T.Object3D) {
  const batches = new Map<string, T.Mesh<T.BufferGeometry, T.Material>[]>();
  for (const child of group.children) {
    if (!(child instanceof T.Mesh) || child instanceof T.InstancedMesh || Array.isArray(child.material) ||
        child.material.transparent || Object.keys(child.userData).length) continue;
    const key = [child.material.id, !!child.geometry.index, child.castShadow, child.receiveShadow,
      Object.keys(child.geometry.attributes).sort().join(",")].join("/");
    const batch = batches.get(key) ?? [];
    batch.push(child);
    batches.set(key, batch);
  }
  for (const batch of batches.values()) {
    if (batch.length < 3) continue;
    const baked = batch.map(mesh => {
      mesh.updateMatrix();
      return mesh.geometry.clone().applyMatrix4(mesh.matrix);
    });
    const geometry = mergeGeometries(baked);
    for (const copy of baked) copy.dispose();
    if (!geometry) continue;
    const first = batch[0];
    const combined = new T.Mesh(geometry, first.material);
    combined.name = first.name;
    combined.castShadow = first.castShadow;
    combined.receiveShadow = first.receiveShadow;
    group.add(combined);
    for (const mesh of batch) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
  }
}

export function addIndustrialMesh(parent: T.Object3D, geometry: T.BufferGeometry, material: T.Material, at: IndustrialPoint, name = "") {
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(...at);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

export function industrialBox(parent: T.Object3D, material: T.Material, at: IndustrialPoint, size: IndustrialPoint, bevel = 0, name = "") {
  return addIndustrialMesh(parent, bevel ? new RoundedBoxGeometry(...size, 2, bevel) : new T.BoxGeometry(...size), material, at, name);
}

export function industrialBoxes(parent: T.Object3D, material: T.Material, items: readonly IndustrialBox[], name: string, castShadow = false) {
  const batch = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), material, items.length);
  const frame = new T.Object3D();
  items.forEach(({ at, size, rotation = 0 }, index) => {
    frame.position.set(...at);
    frame.rotation.z = rotation;
    frame.scale.set(...size);
    frame.updateMatrix();
    batch.setMatrixAt(index, frame.matrix);
  });
  batch.name = name;
  batch.castShadow = castShadow;
  batch.receiveShadow = true;
  parent.add(batch);
  return batch;
}

export function industrialRods(parent: T.Object3D, material: T.Material, items: readonly IndustrialRod[], name: string, sides = 12) {
  const batch = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, sides), material, items.length);
  const frame = new T.Object3D();
  const axis = new T.Vector3(0, 1, 0);
  const start = new T.Vector3();
  const end = new T.Vector3();
  const delta = new T.Vector3();
  items.forEach(({ from, to, radius }, index) => {
    start.set(...from);
    end.set(...to);
    delta.subVectors(end, start);
    frame.position.addVectors(start, end).multiplyScalar(.5);
    frame.scale.set(radius, delta.length(), radius);
    frame.quaternion.setFromUnitVectors(axis, delta.normalize());
    frame.updateMatrix();
    batch.setMatrixAt(index, frame.matrix);
  });
  batch.name = name;
  batch.receiveShadow = true;
  parent.add(batch);
  return batch;
}

export function industrialTube(parent: T.Object3D, material: T.Material, points: readonly IndustrialPoint[], radius: number, name: string, elbows = false) {
  const control = points.map(point => new T.Vector3(...point));
  let curve: T.Curve<T.Vector3> = new T.CatmullRomCurve3(control, false, "centripetal");
  if (elbows) {
    const path = new T.CurvePath<T.Vector3>();
    let previous = control[0];
    for (let i = 1; i < control.length - 1; i++) {
      const corner = control[i];
      const entry = control[i - 1].clone().sub(corner);
      const exit = control[i + 1].clone().sub(corner);
      const bend = Math.min(radius * 4.5, entry.length() * .42, exit.length() * .42);
      if (bend < 1e-5) continue;
      entry.setLength(bend).add(corner);
      exit.setLength(bend).add(corner);
      path.add(new T.LineCurve3(previous, entry));
      path.add(new T.QuadraticBezierCurve3(entry, corner, exit));
      previous = exit;
    }
    path.add(new T.LineCurve3(previous, control[control.length - 1]));
    curve = path;
  }
  return addIndustrialMesh(parent, new T.TubeGeometry(curve, Math.max(14, points.length * 6), radius, 12, false),
    material, [0, 0, 0], name);
}

export function industrialPlate(parent: T.Object3D, at: IndustrialPoint, width: number, height: number, lines: string[],
  background = "#223139", foreground = "#e4eded") {
  const image = document.createElement("canvas");
  image.width = 512;
  image.height = 192;
  const context = image.getContext("2d");
  if (!context) return;
  context.fillStyle = background;
  context.fillRect(0, 0, 512, 192);
  context.fillStyle = foreground;
  context.strokeStyle = foreground;
  context.lineWidth = 3;
  context.strokeRect(8, 8, 496, 176);
  context.textAlign = "center";
  context.textBaseline = "middle";
  lines.forEach((line, index) => {
    context.font = `bold ${index ? 28 : 48}px Arial, sans-serif`;
    context.fillText(line, 256, lines.length === 1 ? 96 : 68 + index * 59, 460);
  });
  const map = new T.CanvasTexture(image);
  map.colorSpace = T.SRGBColorSpace;
  const plate = addIndustrialMesh(parent, new T.PlaneGeometry(width, height),
    new T.MeshStandardMaterial({ map, roughness: .65, metalness: .12 }), at, lines[0]);
  plate.castShadow = false;
  return plate;
}
