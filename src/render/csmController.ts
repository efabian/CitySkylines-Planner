import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import type { AtmosphereState } from './atmosphere';

/**
 * Wraps Three.js Cascaded Shadow Maps (4 cascades with texel snapping & smooth cascade fade)
 * tuned for a 5.12km city/mountain map with up to 512m vertical relief.
 */
export class CSMController {
  public readonly csm: CSM;
  private lastNear = -1;
  private lastAspect = -1;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.csm = new CSM({
      maxFar: 3200,
      cascades: 4,
      mode: 'practical',
      parent: scene,
      shadowMapSize: 2048,
      lightDirection: new THREE.Vector3(0.45, -0.78, 0.42).normalize(),
      lightIntensity: 2.5,
      lightNear: 1,
      lightFar: 5600,
      lightMargin: 650,
      shadowBias: -0.00035,
      camera,
    });

    this.csm.fade = true;
    for (const light of this.csm.lights) {
      light.shadow.normalBias = 1.25;
    }

    this.lastNear = camera.near;
    this.lastAspect = camera.aspect;
    this.csm.updateFrustums();
  }

  /**
   * Registers a MeshStandardMaterial/MeshPhongMaterial with CSM and returns the
   * CSM onBeforeCompile function so callers can cleanly chain custom shader injections.
   */
  public setupMaterial(material: THREE.Material): THREE.Material['onBeforeCompile'] {
    this.csm.setupMaterial(material);
    return material.onBeforeCompile;
  }

  public syncAtmosphere(state: AtmosphereState): void {
    this.csm.lightDirection.copy(state.lightRayDirection);
    for (const light of this.csm.lights) {
      light.color.copy(state.lightColor);
      light.intensity = state.lightIntensity;
    }
  }

  public update(camera: THREE.PerspectiveCamera): void {
    if (
      Math.abs(camera.near - this.lastNear) > 0.08 ||
      Math.abs(camera.aspect - this.lastAspect) > 0.001
    ) {
      this.lastNear = camera.near;
      this.lastAspect = camera.aspect;
      this.csm.updateFrustums();
    }
    this.csm.update();
  }

  public dispose(): void {
    this.csm.remove();
    this.csm.dispose();
  }
}
