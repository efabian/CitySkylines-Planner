import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

/**
 * Selective HDR Bloom Post-Processing pipeline on WebGL2:
 * - Renders into a 4x MSAA HalfFloat HDR render target
 * - High luminance threshold (~0.98) keeps daytime terrain crisp while making HDR emissive
 *   night skyscraper windows, crown beacons, streetlamp bulbs, and sunset water glints glow
 * - Dynamically tunes bloom strength between daytime and nightfall
 * - Applies ACES Filmic tone mapping + sRGB conversion in OutputPass
 */
export class PostProcessingPipeline {
  private readonly composer: EffectComposer;
  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly renderPass: RenderPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;

  private enabled = true;
  private nightFactor = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
  ) {
    const pixelRatio = renderer.getPixelRatio();
    const w = Math.max(1, Math.floor(width * pixelRatio));
    const h = Math.max(1, Math.floor(height * pixelRatio));

    this.renderTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: 4,
    });

    this.composer = new EffectComposer(renderer, this.renderTarget);
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);

    this.renderPass = new RenderPass(scene, camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.24, 0.52, 0.96);
    this.outputPass = new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setNightFactor(nightFactor: number): void {
    this.nightFactor = THREE.MathUtils.clamp(nightFactor, 0, 1);
    // Subtle glint shimmer during day; rich cinematic skyline glow at dusk & night
    this.bloomPass.strength = THREE.MathUtils.lerp(0.14, 0.56, this.nightFactor);
    this.bloomPass.threshold = THREE.MathUtils.lerp(1.06, 0.84, this.nightFactor);
    this.bloomPass.radius = THREE.MathUtils.lerp(0.35, 0.62, this.nightFactor);
  }

  public setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(width, height);
  }

  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): void {
    if (this.enabled) {
      this.composer.render();
    } else {
      renderer.render(scene, camera);
    }
  }

  public dispose(): void {
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
    this.renderTarget.dispose();
  }
}
