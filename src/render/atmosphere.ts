import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

export interface AtmosphereState {
  timeOfDayHours: number;
  sunElevationDeg: number;
  nightFactor: number;
  sunDirection: THREE.Vector3;
  /** Direction rays travel FROM the active key light (sun or moon) TOWARD the ground (for CSM). */
  lightRayDirection: THREE.Vector3;
  lightColor: THREE.Color;
  lightIntensity: number;
  skyHorizonColor: THREE.Color;
  skyZenithColor: THREE.Color;
}

const DAY_FOG_COLOR = new THREE.Color('#b9d4ea');
const GOLDEN_FOG_COLOR = new THREE.Color('#df9e6e');
const NIGHT_FOG_COLOR = new THREE.Color('#0c1426');

const SUN_NOON_COLOR = new THREE.Color('#fff9ee');
const SUN_GOLDEN_COLOR = new THREE.Color('#ff9d52');
const MOON_COLOR = new THREE.Color('#6f93c9');

const HEMI_DAY_SKY = new THREE.Color('#9ec9ff');
const HEMI_DAY_GROUND = new THREE.Color('#475249');
const HEMI_NIGHT_SKY = new THREE.Color('#1d2d52');
const HEMI_NIGHT_GROUND = new THREE.Color('#0d121a');

const ZENITH_DAY = new THREE.Color('#3b79c9');
const ZENITH_GOLDEN = new THREE.Color('#395685');
const ZENITH_NIGHT = new THREE.Color('#070d1d');

/**
 * Physically-inspired sky dome, hemisphere ambient fill, aerial-perspective fog,
 * and solar/lunar directional lighting parameters feeding Cascaded Shadow Maps (CSM).
 */
export class Atmosphere {
  public readonly sky: Sky;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fog: THREE.FogExp2;

  private readonly sunDirection = new THREE.Vector3();
  private readonly lightRayDirection = new THREE.Vector3(0.4, -0.8, 0.4).normalize();
  private readonly lightColor = new THREE.Color('#fff5e4');
  private readonly skyHorizonColor = new THREE.Color('#b9d4ea');
  private readonly skyZenithColor = new THREE.Color('#3b79c9');
  private readonly scratchHemiSky = new THREE.Color();
  private readonly scratchHemiGround = new THREE.Color();

  private timeOfDayHours = 16.4;
  private sunElevationDeg = 22;
  private nightFactor = 0;
  private lightIntensity = 2.4;

  constructor(scene: THREE.Scene) {
    this.sky = new Sky();
    this.sky.scale.setScalar(26000);
    scene.add(this.sky);

    this.hemiLight = new THREE.HemisphereLight(HEMI_DAY_SKY, HEMI_DAY_GROUND, 0.8);
    scene.add(this.hemiLight);

    this.fog = new THREE.FogExp2(DAY_FOG_COLOR.getHex(), 0.00011);
    scene.fog = this.fog;

    this.setTimeOfDay(this.timeOfDayHours);
  }

  public setTimeOfDay(hours: number): AtmosphereState {
    this.timeOfDayHours = ((hours % 24) + 24) % 24;

    // 6:00 sunrise (0°), 12:00 zenith (~62°), 18:00 sunset (0°), 0:00 nadir (-62°)
    const solarPhase = ((this.timeOfDayHours - 6) / 24) * Math.PI * 2;
    const elevationRad = Math.sin(solarPhase) * THREE.MathUtils.degToRad(62);
    const azimuthRad =
      Math.cos(solarPhase) * THREE.MathUtils.degToRad(82) + THREE.MathUtils.degToRad(145);

    this.sunElevationDeg = THREE.MathUtils.radToDeg(elevationRad);

    const phi = Math.PI / 2 - elevationRad;
    this.sunDirection.setFromSphericalCoords(1, phi, azimuthRad);

    const dayFactor = THREE.MathUtils.smoothstep(this.sunElevationDeg, -4, 14);
    const goldenFactor =
      1 - THREE.MathUtils.clamp(Math.abs(this.sunElevationDeg - 4) / 16, 0, 1);
    this.nightFactor = 1 - THREE.MathUtils.smoothstep(this.sunElevationDeg, -8, 6);

    const uniforms = this.sky.material.uniforms as Record<string, THREE.IUniform>;
    if (uniforms['sunPosition']) {
      (uniforms['sunPosition'].value as THREE.Vector3).copy(this.sunDirection);
    }
    if (uniforms['turbidity']) {
      uniforms['turbidity'].value = THREE.MathUtils.lerp(2.2, 7.5, goldenFactor);
    }
    if (uniforms['rayleigh']) {
      uniforms['rayleigh'].value = THREE.MathUtils.lerp(0.65, 2.35, dayFactor);
    }
    if (uniforms['mieCoefficient']) {
      uniforms['mieCoefficient'].value = THREE.MathUtils.lerp(0.003, 0.009, goldenFactor);
    }
    if (uniforms['mieDirectionalG']) {
      uniforms['mieDirectionalG'].value = 0.82;
    }

    // Active directional ray vector (points FROM light TOWARD ground, clamped off exact horizon)
    if (this.sunElevationDeg >= -2) {
      this.lightRayDirection
        .set(-this.sunDirection.x, -Math.max(this.sunDirection.y, 0.14), -this.sunDirection.z)
        .normalize();
      this.lightColor.copy(SUN_NOON_COLOR).lerp(SUN_GOLDEN_COLOR, goldenFactor * 0.9);
      this.lightIntensity = THREE.MathUtils.lerp(0.35, 2.75, dayFactor);
    } else {
      this.lightRayDirection
        .set(this.sunDirection.x, -Math.max(-this.sunDirection.y, 0.28), this.sunDirection.z)
        .normalize();
      this.lightColor.copy(MOON_COLOR);
      this.lightIntensity = 0.42;
    }

    // Hemisphere fill
    this.scratchHemiSky.copy(HEMI_NIGHT_SKY).lerp(HEMI_DAY_SKY, dayFactor);
    this.scratchHemiGround.copy(HEMI_NIGHT_GROUND).lerp(HEMI_DAY_GROUND, dayFactor);
    this.hemiLight.color.copy(this.scratchHemiSky);
    this.hemiLight.groundColor.copy(this.scratchHemiGround);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.32, 0.9, dayFactor);

    // Horizon & zenith sky colors (shared with fog & water reflections)
    this.skyHorizonColor
      .copy(DAY_FOG_COLOR)
      .lerp(GOLDEN_FOG_COLOR, goldenFactor * 0.78)
      .lerp(NIGHT_FOG_COLOR, this.nightFactor);

    this.skyZenithColor
      .copy(ZENITH_DAY)
      .lerp(ZENITH_GOLDEN, goldenFactor * 0.65)
      .lerp(ZENITH_NIGHT, this.nightFactor);

    this.fog.color.copy(this.skyHorizonColor);
    this.fog.density = THREE.MathUtils.lerp(
      0.000095,
      0.000145,
      this.nightFactor * 0.7 + goldenFactor * 0.3,
    );

    return this.getState();
  }

  public getState(): AtmosphereState {
    return {
      timeOfDayHours: this.timeOfDayHours,
      sunElevationDeg: this.sunElevationDeg,
      nightFactor: this.nightFactor,
      sunDirection: this.sunDirection,
      lightRayDirection: this.lightRayDirection,
      lightColor: this.lightColor,
      lightIntensity: this.lightIntensity,
      skyHorizonColor: this.skyHorizonColor,
      skyZenithColor: this.skyZenithColor,
    };
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.sky);
    scene.remove(this.hemiLight);
    this.sky.geometry.dispose();
    (this.sky.material as THREE.Material).dispose();
    this.hemiLight.dispose();
  }
}
