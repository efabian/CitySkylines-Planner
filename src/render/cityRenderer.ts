import * as THREE from 'three';
import {
  FACADE_ATLAS_COLS,
  FACADE_ATLAS_ROWS,
  createProceduralFacadeAtlas,
  type FacadeAtlasBundle,
} from '../buildings/facadeAtlas';
import {
  buildProceduralCityGeometry,
  buildZoneGridOverlayGeometry,
} from '../buildings/proceduralBuildings';
import type { Heightfield } from '../map/heightfield';
import type { InfoViewMode } from '../map/types';
import type { BuildingLot } from '../zoning/lotPacker';
import type { ZoneGrid } from '../zoning/zoneGrid';
import type { CSMController } from './csmController';

const GLSL_ZONE_PALETTE = /* glsl */ `
vec3 zoneColorFromId(float zId) {
  int id = int(zId + 0.5);
  if (id == 1) return vec3(0.29, 0.87, 0.50); // res-low
  if (id == 2) return vec3(0.09, 0.56, 0.27); // res-high
  if (id == 3) return vec3(0.22, 0.74, 0.97); // com-low
  if (id == 4) return vec3(0.15, 0.39, 0.92); // com-high
  if (id == 5) return vec3(0.96, 0.62, 0.04); // industrial
  if (id == 6) return vec3(0.02, 0.71, 0.83); // office
  return vec3(0.86, 0.88, 0.91);
}
`;

/**
 * Batched CSM-enabled Procedural Skyline & Zoning Overlay Renderer:
 * - Renders hundreds to thousands of varied procedural buildings in only 3 draw calls
 * - Custom night-window illumination shader (HDR emissive radiance feeding Selective Bloom)
 * - Smooth architectural grow-in transition when spawning new skylines
 * - Classic Cities: Skylines white-out & Zoning Info View color overrides
 */
export class CityRenderer {
  public readonly group = new THREE.Group();

  private readonly atlas: FacadeAtlasBundle;
  private readonly facadeMaterial: THREE.MeshStandardMaterial;
  private readonly roofMaterial: THREE.MeshStandardMaterial;
  private readonly beaconMaterial: THREE.ShaderMaterial;
  private readonly zoneOverlayMaterial: THREE.ShaderMaterial;

  private facadeMesh: THREE.Mesh | null = null;
  private roofMesh: THREE.Mesh | null = null;
  private beaconMesh: THREE.Mesh | null = null;
  private zoneOverlayMesh: THREE.Mesh | null = null;

  private readonly sharedUniforms: Record<string, THREE.IUniform>;
  private growProgress = 1.0;
  private buildingCount = 0;
  private estimatedPopulation = 0;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    csmController: CSMController,
  ) {
    this.group.name = 'ProceduralCityGroup';
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.atlas = createProceduralFacadeAtlas(maxAniso);

    this.sharedUniforms = {
      uFacadeAlbedo: { value: this.atlas.albedoMap },
      uFacadeRoughMetal: { value: this.atlas.roughMetalMap },
      uFacadeWindowMask: { value: this.atlas.windowMaskMap },
      uAtlasCols: { value: FACADE_ATLAS_COLS },
      uAtlasRows: { value: FACADE_ATLAS_ROWS },
      uNightFactor: { value: 0 },
      uGrowScale: { value: 1 },
      /** 0 = Normal, 1 = White-out Info View, 2 = Zoning Color View */
      uCityOverlayMode: { value: 0 },
    };

    // 1. Master Procedural Facade Material (CSM + Atlas UV Tiling + Night Window Glow)
    this.facadeMaterial = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.25,
    });
    const csmFacade = csmController.setupMaterial(this.facadeMaterial);
    this.facadeMaterial.customProgramCacheKey = () => 'city-procedural-facade-csm-v1';
    this.facadeMaterial.onBeforeCompile = (shader, glRenderer) => {
      csmFacade.call(this.facadeMaterial, shader, glRenderer);
      Object.assign(shader.uniforms, this.sharedUniforms);

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec2 aTileUv;
          attribute vec4 aBuildingMeta;
          uniform float uGrowScale;
          varying vec2 vTileUv;
          varying vec4 vBuildingMeta;
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vTileUv = aTileUv;
          vBuildingMeta = aBuildingMeta;
          float baseY = aBuildingMeta.w;
          float relY = position.y - baseY;
          float scaledY = relY > 0.0 ? baseY + relY * uGrowScale : position.y;
          vec3 transformed = vec3(position.x, scaledY, position.z);
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uFacadeAlbedo;
          uniform sampler2D uFacadeRoughMetal;
          uniform sampler2D uFacadeWindowMask;
          uniform float uAtlasCols;
          uniform float uAtlasRows;
          uniform float uNightFactor;
          uniform int uCityOverlayMode;
          varying vec2 vTileUv;
          varying vec4 vBuildingMeta;
          ${GLSL_ZONE_PALETTE}

          vec2 computeAtlasUv(vec2 tileUv, float tileIdx) {
            float col = mod(floor(tileIdx + 0.5), uAtlasCols);
            float row = floor((tileIdx + 0.5) / uAtlasCols);
            // Flip row so canvas top row (row=0) maps cleanly to UV top (y=1)
            float uvRow = (uAtlasRows - 1.0) - row;
            vec2 local = fract(tileUv);
            // Inset slightly inside tile borders so linear filtering never bleeds neighbors
            local = clamp(local, vec2(0.005), vec2(0.995));
            return vec2((col + local.x) / uAtlasCols, (uvRow + local.y) / uAtlasRows);
          }
          `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          vec2 atlasUv = computeAtlasUv(vTileUv, vBuildingMeta.x);
          vec2 uvDx = dFdx(vTileUv) * vec2(1.0 / uAtlasCols, 1.0 / uAtlasRows);
          vec2 uvDy = dFdy(vTileUv) * vec2(1.0 / uAtlasCols, 1.0 / uAtlasRows);

          vec3 facadeTexCol = textureGrad(uFacadeAlbedo, atlasUv, uvDx, uvDy).rgb;
          vec3 baseCol = facadeTexCol * diffuseColor.rgb;

          if (uCityOverlayMode == 1) {
            baseCol = vec3(0.90, 0.92, 0.94);
          } else if (uCityOverlayMode == 2) {
            baseCol = mix(vec3(0.88, 0.90, 0.92), zoneColorFromId(vBuildingMeta.z), 0.78);
          }
          diffuseColor.rgb = baseCol;
          `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          vec2 rmAtlasUv = computeAtlasUv(vTileUv, vBuildingMeta.x);
          vec2 rmDx = dFdx(vTileUv) * vec2(1.0 / uAtlasCols, 1.0 / uAtlasRows);
          vec2 rmDy = dFdy(vTileUv) * vec2(1.0 / uAtlasCols, 1.0 / uAtlasRows);
          vec4 rmSample = textureGrad(uFacadeRoughMetal, rmAtlasUv, rmDx, rmDy);
          roughnessFactor = uCityOverlayMode > 0 ? 0.88 : rmSample.g;
          `,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          /* glsl */ `
          #include <metalnessmap_fragment>
          metalnessFactor = uCityOverlayMode > 0 ? 0.04 : rmSample.b;
          `,
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          if (uCityOverlayMode == 0 && uNightFactor > 0.01) {
            vec2 winUv = computeAtlasUv(vTileUv, vBuildingMeta.x);
            vec2 wDx = dFdx(vTileUv) * vec2(1.0 / uAtlasCols, 1.0 / uAtlasRows);
            vec2 wDy = dFdy(vTileUv) * vec2(1.0 / uAtlasCols, 1.0 / uAtlasRows);
            vec3 winSample = textureGrad(uFacadeWindowMask, winUv, wDx, wDy).rgb;

            // Combine per-window random byte with floor tile coord & building seed for sparkling variety
            vec2 tileCell = floor(vTileUv);
            float roomHash = fract(sin(dot(tileCell + vec2(winSample.g * 19.7, vBuildingMeta.y * 53.1), vec2(12.9898, 78.233))) * 43758.5453);

            // Staggered dusk turn-on: windows flicker on gradually between dusk and full night
            float duskThreshold = mix(0.92, 0.30, smoothstep(0.05, 0.95, uNightFactor));
            float isLit = step(duskThreshold, roomHash) * step(0.5, winSample.r);

            // Blend cool modern office light vs warm tungsten residential amber
            vec3 coolOffice = vec3(0.76, 0.90, 1.00);
            vec3 warmHome = vec3(1.00, 0.80, 0.46);
            vec3 windowGlow = mix(coolOffice, warmHome, winSample.b);
            float brightness = mix(1.05, 2.25, fract(roomHash * 7.3));

            // HDR radiance (> 1.0) selectively triggers UnrealBloomPass at dusk & night!
            totalEmissiveRadiance += windowGlow * isLit * brightness * smoothstep(0.02, 0.85, uNightFactor);
          }
          `,
        );
    };

    // 2. Master Roof, Foundation, Spire & Trim Material (CSM + Grow Scale + Overlay)
    this.roofMaterial = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.08,
    });
    const csmRoof = csmController.setupMaterial(this.roofMaterial);
    this.roofMaterial.customProgramCacheKey = () => 'city-procedural-roof-csm-v1';
    this.roofMaterial.onBeforeCompile = (shader, glRenderer) => {
      csmRoof.call(this.roofMaterial, shader, glRenderer);
      Object.assign(shader.uniforms, this.sharedUniforms);

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec2 aRoofMeta;
          uniform float uGrowScale;
          varying vec2 vRoofMeta;
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vRoofMeta = aRoofMeta;
          float baseY = aRoofMeta.y;
          float relY = position.y - baseY;
          float scaledY = relY > 0.0 ? baseY + relY * uGrowScale : position.y;
          vec3 transformed = vec3(position.x, scaledY, position.z);
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform int uCityOverlayMode;
          varying vec2 vRoofMeta;
          ${GLSL_ZONE_PALETTE}
          `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          if (uCityOverlayMode == 1) {
            diffuseColor.rgb = vec3(0.84, 0.87, 0.90);
          } else if (uCityOverlayMode == 2) {
            diffuseColor.rgb = mix(vec3(0.84, 0.87, 0.90), zoneColorFromId(vRoofMeta.x), 0.72);
          }
          `,
        );
    };

    // 3. HDR Glowing Skyscraper Crown & Aviation Beacon Material (feeds Selective Bloom)
    this.beaconMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uNightFactor: this.sharedUniforms['uNightFactor']!,
      },
      vertexShader: /* glsl */ `
        attribute vec3 color;
        varying vec3 vColor;
        void main() {
          vColor = color;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNightFactor;
        varying vec3 vColor;
        void main() {
          float boost = mix(0.45, 2.8, smoothstep(0.05, 0.85, uNightFactor));
          gl_FragColor = vec4(vColor * boost, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    // 4. Translucent Roadside 8m×8m Zone Grid Overlay Material
    this.zoneOverlayMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      vertexShader: /* glsl */ `
        attribute vec3 color;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(vColor, vAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    scene.add(this.group);
  }

  public getBuildingCount(): number {
    return this.buildingCount;
  }

  public getEstimatedPopulation(): number {
    return this.estimatedPopulation;
  }

  public rebuildCity(
    lots: BuildingLot[],
    worldSeed: string,
    animateRise = false,
  ): { buildingCount: number; estimatedPopulation: number } {
    this.clearBuildingMeshes();

    const built = buildProceduralCityGeometry(lots, worldSeed);
    this.buildingCount = built.buildingCount;
    this.estimatedPopulation = built.estimatedPopulation;

    if (built.facades) {
      this.facadeMesh = new THREE.Mesh(built.facades, this.facadeMaterial);
      this.facadeMesh.castShadow = true;
      this.facadeMesh.receiveShadow = true;
      this.group.add(this.facadeMesh);
    }

    if (built.roofsAndTrims) {
      this.roofMesh = new THREE.Mesh(built.roofsAndTrims, this.roofMaterial);
      this.roofMesh.castShadow = true;
      this.roofMesh.receiveShadow = true;
      this.group.add(this.roofMesh);
    }

    if (built.beacons) {
      this.beaconMesh = new THREE.Mesh(built.beacons, this.beaconMaterial);
      this.group.add(this.beaconMesh);
    }

    if (animateRise && lots.length > 0) {
      this.growProgress = 0.08;
      this.sharedUniforms['uGrowScale']!.value = 0.08;
    } else {
      this.growProgress = 1.0;
      this.sharedUniforms['uGrowScale']!.value = 1.0;
    }

    return {
      buildingCount: this.buildingCount,
      estimatedPopulation: this.estimatedPopulation,
    };
  }

  public rebuildZoneOverlay(
    zoneGrid: ZoneGrid,
    heightfield: Heightfield,
    seaLevel: number,
    visible: boolean,
  ): void {
    if (this.zoneOverlayMesh) {
      this.group.remove(this.zoneOverlayMesh);
      this.zoneOverlayMesh.geometry.dispose();
      this.zoneOverlayMesh = null;
    }

    const geo = buildZoneGridOverlayGeometry(zoneGrid, heightfield, seaLevel);
    if (geo) {
      this.zoneOverlayMesh = new THREE.Mesh(geo, this.zoneOverlayMaterial);
      this.zoneOverlayMesh.visible = visible;
      this.zoneOverlayMesh.renderOrder = 6;
      this.group.add(this.zoneOverlayMesh);
    }
  }

  public setZoneOverlayVisible(visible: boolean): void {
    if (this.zoneOverlayMesh) {
      this.zoneOverlayMesh.visible = visible;
    }
  }

  public setNightFactor(nightFactor: number): void {
    this.sharedUniforms['uNightFactor']!.value = nightFactor;
  }

  public setInfoView(mode: InfoViewMode): void {
    if (mode === 'none') {
      this.sharedUniforms['uCityOverlayMode']!.value = 0;
    } else if (mode === 'zoning') {
      this.sharedUniforms['uCityOverlayMode']!.value = 2;
    } else {
      this.sharedUniforms['uCityOverlayMode']!.value = 1;
    }
  }

  public update(deltaSec: number): void {
    if (this.growProgress < 1.0) {
      this.growProgress = Math.min(1.0, this.growProgress + deltaSec * 1.65);
      // Cubic ease-out skyline rise
      const eased = 1 - Math.pow(1 - this.growProgress, 3);
      this.sharedUniforms['uGrowScale']!.value = eased;
    }
  }

  private clearBuildingMeshes(): void {
    if (this.facadeMesh) {
      this.group.remove(this.facadeMesh);
      this.facadeMesh.geometry.dispose();
      this.facadeMesh = null;
    }
    if (this.roofMesh) {
      this.group.remove(this.roofMesh);
      this.roofMesh.geometry.dispose();
      this.roofMesh = null;
    }
    if (this.beaconMesh) {
      this.group.remove(this.beaconMesh);
      this.beaconMesh.geometry.dispose();
      this.beaconMesh = null;
    }
  }

  public dispose(scene: THREE.Scene): void {
    this.clearBuildingMeshes();
    if (this.zoneOverlayMesh) {
      this.group.remove(this.zoneOverlayMesh);
      this.zoneOverlayMesh.geometry.dispose();
      this.zoneOverlayMesh = null;
    }
    scene.remove(this.group);
    this.facadeMaterial.dispose();
    this.roofMaterial.dispose();
    this.beaconMaterial.dispose();
    this.zoneOverlayMaterial.dispose();
    this.atlas.dispose();
  }
}
