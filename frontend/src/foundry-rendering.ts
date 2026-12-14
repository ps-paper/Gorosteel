import * as T from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";

export function useFoundryReflections(scene: T.Scene) {
  let released = false;
  let loaded: T.Texture | undefined;
  const fallback = scene.environment;
  void new HDRLoader().loadAsync(import.meta.env.BASE_URL + "assets/foundry/workshop.hdr").then(texture => {
    if (released) { texture.dispose(); return; }
    loaded = texture;
    texture.mapping = T.EquirectangularReflectionMapping;
    scene.environment = texture;
    scene.environmentRotation.y = Math.PI * .65;
    scene.environmentIntensity = .54;
  }).catch(() => {});
  return () => {
    released = true;
    scene.environment = fallback;
    loaded?.dispose();
  };
}

export function addFoundryLight(scene: T.Scene) {
  const shop = new T.SpotLight(0xffecce, 151, 24, .66, .70, 2);
  shop.position.set(-3, 8.5, 1.4);
  shop.target.position.set(.3, .35, -1.7);
  scene.add(shop, shop.target);
  const hotProcess = new T.PointLight(0xff9147, 25, 6.4, 2);
  hotProcess.position.set(2.7, 2.05, -8.4);
  hotProcess.visible = false;
  scene.add(hotProcess);
  return hotProcess;
}

export function createFoundryPost(renderer: T.WebGLRenderer, scene: T.Scene, camera: T.Camera) {
  const target = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(scene, camera);
  const ao = new GTAOPass(scene, camera);
  const output = new OutputPass();
  ao.blendIntensity = .57;
  ao.updateGtaoMaterial({ radius: .24, thickness: .26, samples: 6, distanceFallOff: .65 });
  composer.addPass(renderPass);
  composer.addPass(ao);
  composer.addPass(output);
  return {
    resize(width: number, height: number) {
      const pixelBudget = 1_300_000;
      const ratio = Math.sqrt(pixelBudget / Math.max(1, width * height));
      composer.setPixelRatio(Math.min(1.25, renderer.getPixelRatio(), ratio));
      composer.setSize(width, height);
    },
    render() { composer.render(); },
    dispose() {
      renderPass.dispose();
      ao.dispose();
      output.dispose();
      composer.dispose();
    },
  };
}
