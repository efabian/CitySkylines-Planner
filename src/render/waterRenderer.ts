import * as THREE from 'three';
import {
  HORIZON_SIZE_METERS,
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
} from '../core/constants';
import { BIOMES } from '../map/biomes';
import type { BiomeId, GeneratedMapData, InfoViewMode } from '../map/types';
import type { AtmosphereState } from './atmosphere';

/**
 * Dynamic shallow-water & ocean surface renderer:
 * - Samples the Worker's packed RGBA32F hydrology field [surfaceY, depth, velX, velZ]
 * - Beer-Lambert depth absorption (turquoise shallows -> deep coastal blue)
 * - Dual-phase flow-map advected ripples aligned with true simulated river velocity
 * - Schlick Fresnel sky reflections + golden sun specular highlights
 * - Shoreline & high-velocity rapids foam
 * - Animated directional flow-chevron overlay in Water Flow Info View
 */
export class WaterRenderer {
  public readonly group = new THREE.Group();

  private readonly innerMesh: THREE.Mesh;
  private readonly outerOceanMesh: THREE.Mesh;
  private readonly waterDataTex: THREE.DataTexture;
  private readonly innerMaterial: THREE.ShaderMaterial;
  private readonly outerMaterial: THREE.ShaderMaterial;

  constructor(scene: THREE.Scene) {
    this.group.name = 'DynamicWaterGroup';

    this.waterDataTex = new THREE.DataTexture(
      new Float32Array(256 * 256 * 4),
      256,
      256,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    this.waterDataTex.minFilter = THREE.NearestFilter;
    this.waterDataTex.magFilter = THREE.NearestFilter;
    this.waterDataTex.wrapS = THREE.ClampToEdgeWrapping;
    this.waterDataTex.wrapT = THREE.ClampToEdgeWrapping;
    this.waterDataTex.needsUpdate = true;

    const biome = BIOMES.temperate;

    const sharedUniforms: Record<string, THREE.IUniform> = {
      uWaterDataTex: { value: this.waterDataTex },
      uWaterTexSize: { value: 256 },
      uMapSize: { value: MAP_SIZE_METERS },
      uMapHalfSize: { value: MAP_HALF_SIZE_METERS },
      uSeaLevel: { value: 0 },
      uTime: { value: 0 },
      uShallowColor: { value: new THREE.Color(biome.waterShallowHex) },
      uDeepColor: { value: new THREE.Color(biome.waterDeepHex) },
      uFoamColor: { value: new THREE.Color(biome.foamTintHex) },
      uSunDirection: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
      uSunColor: { value: new THREE.Color('#fff5e4') },
      uSunIntensity: { value: 2.5 },
      uSkyHorizonColor: { value: new THREE.Color('#b9d4ea') },
      uSkyZenithColor: { value: new THREE.Color('#3b79c9') },
      uFogColor: { value: new THREE.Color('#b9d4ea') },
      uFogDensity: { value: 0.00011 },
      uWaterFlowInfoView: { value: 0 },
    };

    const innerGeo = new THREE.PlaneGeometry(MAP_SIZE_METERS, MAP_SIZE_METERS, 192, 192);
    innerGeo.rotateX(-Math.PI / 2);

    this.innerMaterial = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      transparent: true,
      depthWrite: true,
      vertexShader: /* glsl */ `
        uniform sampler2D uWaterDataTex;
        uniform float uWaterTexSize;
        uniform float uMapSize;
        uniform float uMapHalfSize;

        varying vec3 vWorldPos;
        varying vec2 vTerrainUv;
        varying float vDepth;
        varying vec2 vVelocity;

        vec4 sampleWaterBilinear(vec2 uv) {
          vec2 gp = clamp(uv, 0.0, 1.0) * (uWaterTexSize - 1.0);
          vec2 b = floor(gp);
          vec2 f = gp - b;
          vec2 mc = vec2(uWaterTexSize - 1.0);
          vec4 s00 = texture2D(uWaterDataTex, (min(b, mc) + 0.5) / uWaterTexSize);
          vec4 s10 = texture2D(uWaterDataTex, (min(b + vec2(1.0, 0.0), mc) + 0.5) / uWaterTexSize);
          vec4 s01 = texture2D(uWaterDataTex, (min(b + vec2(0.0, 1.0), mc) + 0.5) / uWaterTexSize);
          vec4 s11 = texture2D(uWaterDataTex, (min(b + vec2(1.0, 1.0), mc) + 0.5) / uWaterTexSize);
          return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
        }

        void main() {
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vTerrainUv = clamp((wPos.xz + uMapHalfSize) / uMapSize, 0.0, 1.0);
          vec4 wd = sampleWaterBilinear(vTerrainUv);

          wPos.y = wd.r;
          vWorldPos = wPos.xyz;
          vDepth = wd.g;
          vVelocity = wd.ba;

          gl_Position = projectionMatrix * viewMatrix * wPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uWaterDataTex;
        uniform float uWaterTexSize;
        uniform float uTime;
        uniform vec3 uShallowColor;
        uniform vec3 uDeepColor;
        uniform vec3 uFoamColor;
        uniform vec3 uSunDirection;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform vec3 uSkyHorizonColor;
        uniform vec3 uSkyZenithColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uWaterFlowInfoView;

        varying vec3 vWorldPos;
        varying vec2 vTerrainUv;
        varying float vDepth;
        varying vec2 vVelocity;

        float hash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float vNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float waveHeight(vec2 p) {
          float w1 = vNoise(p * 0.085);
          float w2 = vNoise(p * 0.21 + vec2(19.2, -7.4)) * 0.5;
          float w3 = vNoise(p * 0.48 - vec2(4.7, 13.8)) * 0.25;
          return (w1 + w2 + w3) / 1.75;
        }

        vec3 flowWaveNormal(vec2 worldXZ, vec2 vel, float t) {
          vec2 flow = vel * 1.45 + vec2(0.65, 0.38);
          float phase0 = fract(t * 0.22);
          float phase1 = fract(t * 0.22 + 0.5);
          float blend = abs(2.0 * phase0 - 1.0);

          vec2 uv0 = worldXZ - flow * (phase0 * 8.0);
          vec2 uv1 = worldXZ - flow * (phase1 * 8.0) + vec2(37.2, 19.8);

          float eps = 0.55;
          float h0c = waveHeight(uv0);
          float h0x = waveHeight(uv0 + vec2(eps, 0.0));
          float h0z = waveHeight(uv0 + vec2(0.0, eps));

          float h1c = waveHeight(uv1);
          float h1x = waveHeight(uv1 + vec2(eps, 0.0));
          float h1z = waveHeight(uv1 + vec2(0.0, eps));

          float dx = mix(h0x - h0c, h1x - h1c, blend);
          float dz = mix(h0z - h0c, h1z - h1c, blend);
          float amp = 0.65 + min(length(vel) * 0.12, 0.85);
          return normalize(vec3(-dx * amp, 1.0, -dz * amp));
        }

        vec4 sampleWaterBilinear(vec2 uv) {
          vec2 gp = clamp(uv, 0.0, 1.0) * (uWaterTexSize - 1.0);
          vec2 b = floor(gp);
          vec2 f = gp - b;
          vec2 mc = vec2(uWaterTexSize - 1.0);
          vec4 s00 = texture2D(uWaterDataTex, (min(b, mc) + 0.5) / uWaterTexSize);
          vec4 s10 = texture2D(uWaterDataTex, (min(b + vec2(1.0, 0.0), mc) + 0.5) / uWaterTexSize);
          vec4 s01 = texture2D(uWaterDataTex, (min(b + vec2(0.0, 1.0), mc) + 0.5) / uWaterTexSize);
          vec4 s11 = texture2D(uWaterDataTex, (min(b + vec2(1.0, 1.0), mc) + 0.5) / uWaterTexSize);
          return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
        }

        void main() {
          vec4 wd = sampleWaterBilinear(vTerrainUv);
          float depth = wd.g;
          vec2 vel = wd.ba;

          if (depth < 0.03) discard;

          vec3 N = flowWaveNormal(vWorldPos.xz, vel, uTime);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float NdotV = max(dot(N, V), 0.02);

          // Beer-Lambert depth absorption
          float absorption = 1.0 - exp(-depth * 0.14);
          vec3 waterBody = mix(uShallowColor, uDeepColor, absorption);

          // Schlick Fresnel sky reflection
          float fresnel = 0.035 + 0.965 * pow(1.0 - NdotV, 4.4);
          vec3 R = reflect(-V, N);
          vec3 skyRefl = mix(uSkyHorizonColor, uSkyZenithColor, smoothstep(0.0, 0.55, max(R.y, 0.0)));
          vec3 color = mix(waterBody, skyRefl, clamp(fresnel * 0.85, 0.08, 0.88));

          // Sun specular glints (GGX-like sharp highlight)
          vec3 L = normalize(uSunDirection);
          if (L.y > -0.02) {
            vec3 H = normalize(L + V);
            float spec = pow(max(dot(N, H), 0.0), 190.0) * 1.65 + pow(max(dot(N, H), 0.0), 28.0) * 0.16;
            color += uSunColor * spec * clamp(uSunIntensity * 0.45, 0.0, 1.4);
          }

          // Animated shoreline foam & river rapids foam
          float speed = length(vel);
          float foamNoise = vNoise(vWorldPos.xz * 0.18 - vel * uTime * 0.65);
          float shoreFoam = (1.0 - smoothstep(0.08, 1.35, depth)) * smoothstep(0.32, 0.72, foamNoise + 0.22);
          float rapidsFoam = smoothstep(2.2, 6.2, speed) * smoothstep(0.38, 0.75, foamNoise);
          float foam = clamp(shoreFoam * 0.78 + rapidsFoam * 0.65, 0.0, 1.0);
          color = mix(color, uFoamColor * clamp(uSunIntensity * 0.35 + 0.35, 0.25, 1.05), foam);

          // Water Flow Info View: bright cyan water + animated current chevrons
          if (uWaterFlowInfoView > 0.5) {
            vec3 flowBase = mix(vec3(0.14, 0.68, 0.92), vec3(0.04, 0.24, 0.58), absorption);
            if (speed > 0.25) {
              vec2 dir = vel / speed;
              vec2 perp = vec2(-dir.y, dir.x);
              float along = dot(vWorldPos.xz, dir) * 0.065 - uTime * (0.9 + min(speed * 0.35, 2.5));
              float across = dot(vWorldPos.xz, perp) * 0.065;
              float cellX = abs(fract(across) - 0.5);
              float chevron = fract(along + cellX * 0.85);
              float arrow = smoothstep(0.72, 0.86, chevron) * (1.0 - smoothstep(0.86, 0.95, chevron)) * (1.0 - smoothstep(0.34, 0.48, cellX));
              flowBase = mix(flowBase, vec3(0.85, 0.98, 1.0), arrow * clamp(speed * 0.45, 0.25, 0.95));
            }
            color = flowBase;
          }

          // Exponential aerial perspective fog matching Three.js FogExp2
          float camDist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          float shoreAlpha = smoothstep(0.03, 0.42, depth);
          float alpha = mix(shoreAlpha * 0.86, 0.98, clamp(absorption + foam * 0.5, 0.0, 1.0));
          gl_FragColor = vec4(color, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.innerMesh = new THREE.Mesh(innerGeo, this.innerMaterial);
    this.innerMesh.renderOrder = 2;
    this.group.add(this.innerMesh);

    // Seamless outer horizon ocean ring (extends ocean smoothly from 5.12km to 10.24km)
    const outerShape = new THREE.Shape();
    const halfOuter = HORIZON_SIZE_METERS / 2;
    outerShape.moveTo(-halfOuter, -halfOuter);
    outerShape.lineTo(halfOuter, -halfOuter);
    outerShape.lineTo(halfOuter, halfOuter);
    outerShape.lineTo(-halfOuter, halfOuter);
    outerShape.closePath();

    const hole = new THREE.Path();
    const halfInner = MAP_HALF_SIZE_METERS - 8;
    hole.moveTo(-halfInner, -halfInner);
    hole.lineTo(halfInner, -halfInner);
    hole.lineTo(halfInner, halfInner);
    hole.lineTo(-halfInner, halfInner);
    hole.closePath();
    outerShape.holes.push(hole);

    const outerGeo = new THREE.ShapeGeometry(outerShape);
    outerGeo.rotateX(-Math.PI / 2);

    this.outerMaterial = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      transparent: false,
      vertexShader: /* glsl */ `
        uniform float uSeaLevel;
        varying vec3 vWorldPos;
        void main() {
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          wPos.y = uSeaLevel - 0.1;
          vWorldPos = wPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * wPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uDeepColor;
        uniform vec3 uSkyHorizonColor;
        uniform vec3 uSkyZenithColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uWaterFlowInfoView;
        varying vec3 vWorldPos;
        void main() {
          vec3 V = normalize(cameraPosition - vWorldPos);
          float fresnel = 0.06 + 0.94 * pow(1.0 - max(V.y, 0.02), 4.0);
          vec3 refl = mix(uSkyHorizonColor, uSkyZenithColor, 0.25);
          vec3 baseOcean = uWaterFlowInfoView > 0.5 ? vec3(0.05, 0.26, 0.56) : uDeepColor;
          vec3 col = mix(baseOcean, refl, clamp(fresnel * 0.72, 0.1, 0.85));
          float camDist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.outerOceanMesh = new THREE.Mesh(outerGeo, this.outerMaterial);
    this.outerOceanMesh.renderOrder = 1;
    this.group.add(this.outerOceanMesh);

    scene.add(this.group);
  }

  public applyGeneratedMap(data: GeneratedMapData): void {
    this.applyWaterData(data.waterData, data.waterResolution, data.seaLevel);
  }

  public applyWaterData(waterData: Float32Array, waterResolution: number, seaLevel?: number): void {
    this.waterDataTex.image = {
      data: waterData,
      width: waterResolution,
      height: waterResolution,
    };
    this.waterDataTex.needsUpdate = true;
    this.innerMaterial.uniforms['uWaterTexSize']!.value = waterResolution;
    if (seaLevel !== undefined) {
      this.innerMaterial.uniforms['uSeaLevel']!.value = seaLevel;
    }
  }

  public setBiome(biomeId: BiomeId): void {
    const palette = BIOMES[biomeId];
    (this.innerMaterial.uniforms['uShallowColor']!.value as THREE.Color).set(palette.waterShallowHex);
    (this.innerMaterial.uniforms['uDeepColor']!.value as THREE.Color).set(palette.waterDeepHex);
    (this.innerMaterial.uniforms['uFoamColor']!.value as THREE.Color).set(palette.foamTintHex);
  }

  public setInfoView(mode: InfoViewMode): void {
    this.innerMaterial.uniforms['uWaterFlowInfoView']!.value = mode === 'water-flow' ? 1 : 0;
  }

  public syncAtmosphere(state: AtmosphereState, fogDensity: number): void {
    const u = this.innerMaterial.uniforms;
    (u['uSunDirection']!.value as THREE.Vector3).copy(state.sunDirection);
    (u['uSunColor']!.value as THREE.Color).copy(state.lightColor);
    u['uSunIntensity']!.value = state.lightIntensity;
    (u['uSkyHorizonColor']!.value as THREE.Color).copy(state.skyHorizonColor);
    (u['uSkyZenithColor']!.value as THREE.Color).copy(state.skyZenithColor);
    (u['uFogColor']!.value as THREE.Color).copy(state.skyHorizonColor);
    u['uFogDensity']!.value = fogDensity;
  }

  public update(elapsedSec: number): void {
    this.innerMaterial.uniforms['uTime']!.value = elapsedSec;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    this.innerMesh.geometry.dispose();
    this.outerOceanMesh.geometry.dispose();
    this.innerMaterial.dispose();
    this.outerMaterial.dispose();
    this.waterDataTex.dispose();
  }
}
