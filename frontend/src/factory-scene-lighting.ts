import * as T from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

export const factorySceneColor = "#30363a";
export const pumpCameraDirection: T.Vector3Tuple = [-1, 0.38, 0.5];

export function useFactoryTone(renderer: T.WebGLRenderer) {
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
}

export function createFactoryEnvironment(renderer: T.WebGLRenderer) {
  const room = new RoomEnvironment();
  const generator = new T.PMREMGenerator(renderer);
  const target = generator.fromScene(room, 0.05);
  room.dispose();
  generator.dispose();
  return target;
}

export function addFactoryLighting(scene: T.Scene, foundry = false) {
  scene.background = new T.Color(factorySceneColor);
  scene.environmentIntensity = 0.72;
  scene.add(new T.HemisphereLight(0xe7e5df, 0x474c4e, foundry ? .99 : 1.35));
  const keyLight = new T.DirectionalLight(0xfff6e8, foundry ? 2.23 : 2.05);
  keyLight.position.set(-9, 17, 12);
  scene.add(keyLight);
  const fillLight = new T.DirectionalLight(0xb7c6ca, foundry ? .68 : .88);
  fillLight.position.set(10, 9, -8);
  scene.add(fillLight);
  return keyLight;
}
