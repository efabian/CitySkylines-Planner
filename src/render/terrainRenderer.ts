import * as THREE from 'three';
import {
  HEIGHTFIELD_RESOLUTION,
  HORIZON_HALF_SIZE_METERS,
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
  STARTING_TILE,
  TERRAIN_CHUNKS_PER_SIDE,
  TERRAIN_CHUNK_SIZE_METERS,
  TILE_SIZE_METERS,
} from '../core/constants';
import { BIOMES } from '../map/biomes';
import {
  Heightfield,
  extractSubRectFloat32,
  extractSubRectUint8,
  updateNormalSplatSubRegion,
  type ChunkElevationBounds,
  type GridRect,
} from '../map/heightfield';
import type { BiomeId, GeneratedMapData, InfoViewMode } from '../map/types';
import type { CSMController } from './csmController';

interface LodTierSpec {
  gridSteps: number;
  morphStart: number;
  morphEnd: number;
  selectMaxDist: number;
}

// 4 Continuous Distance-Dependent LOD tiers (64, 32, 16, 8 quads per 320m chunk)
const LOD_TIERS: readonly LodTierSpec[] = [
  { gridSteps: 64, morphStart: 480, morphEnd: 740, selectMaxDist: 740 },
  { gridSteps: 32, morphStart: 1080, morphEnd: 1560, selectMaxDist: 1560 },
  { gridSteps: 16, morphStart: 2250, morphEnd: 3000, selectMaxDist: 3000 },
  { gridSteps: 8, morphStart: 9000, morphEnd: 12000, selectMaxDist: Infinity },
];

const INFO_VIEW_INDEX: Record<InfoViewMode, number> = {
  none: 0,
  contours: 1,
  elevation: 2,
  resources: 3,
  'water-flow': 4,
  slope: 5,
  zoning: 6,
  traffic: 7,
  'land-value': 8,
  noise: 9,
};

interface TerrainChunkNode {
  cx: number;
  cz: number;
  centerX: number;
  centerZ: number;
  mesh: THREE.Mesh;
  bbox: THREE.Box3;
  lod: number;
}

/**
 * Shared GLSL bilinear sampler for Float32 heightmap textures.
 * Works identically on 100% of WebGL2 GPUs even without OES_texture_float_linear.
 */
const GLSL_HEIGHT_SAMPLER = /* glsl */ `
uniform sampler2D uHeightTex;
uniform float uHeightTexSize;
uniform float uMapSize;
uniform float uMapHalfSize;

float sampleTerrainHeight(vec2 worldXZ) {
  vec2 uv = clamp((worldXZ + uMapHalfSize) / uMapSize, 0.0, 1.0);
  vec2 gridPos = uv * (uHeightTexSize - 1.0);
  vec2 base = floor(gridPos);
  vec2 frac = gridPos - base;
  vec2 maxCoord = vec2(uHeightTexSize - 1.0);
  vec2 p00 = (min(base, maxCoord) + 0.5) / uHeightTexSize;
  vec2 p10 = (min(base + vec2(1.0, 0.0), maxCoord) + 0.5) / uHeightTexSize;
  vec2 p01 = (min(base + vec2(0.0, 1.0), maxCoord) + 0.5) / uHeightTexSize;
  vec2 p11 = (min(base + vec2(1.0, 1.0), maxCoord) + 0.5) / uHeightTexSize;

  float h00 = texture2D(uHeightTex, p00).r;
  float h10 = texture2D(uHeightTex, p10).r;
  float h01 = texture2D(uHeightTex, p01).r;
  float h11 = texture2D(uHeightTex, p11).r;
  return mix(mix(h00, h10, frac.x), mix(h01, h11, frac.x), frac.y);
}
`;

const GLSL_TERRAIN_NOISE = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float detailFbm(vec2 p) {
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * valueNoise2(p);
    p = rot * p * 2.07 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}
`;

/**
 * Builds a static [0..1] x [0..1] XZ chunk grid template with integer aGridCoord attribute
 * for mathematically crack-free CDLOD vertex morphing.
 */
function createChunkGridGeometry(steps: number): THREE.BufferGeometry {
  const vertsPerSide = steps + 1;
  const vertCount = vertsPerSide * vertsPerSide;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const gridCoords = new Float32Array(vertCount * 2);

  let vi = 0;
  for (let iz = 0; iz <= steps; iz++) {
    const fz = iz / steps;
    for (let ix = 0; ix <= steps; ix++) {
      const fx = ix / steps;
      positions[vi * 3] = fx * TERRAIN_CHUNK_SIZE_METERS;
      positions[vi * 3 + 1] = 0;
      positions[vi * 3 + 2] = fz * TERRAIN_CHUNK_SIZE_METERS;

      normals[vi * 3] = 0;
      normals[vi * 3 + 1] = 1;
      normals[vi * 3 + 2] = 0;

      uvs[vi * 2] = fx;
      uvs[vi * 2 + 1] = fz;

      gridCoords[vi * 2] = ix;
      gridCoords[vi * 2 + 1] = iz;
      vi += 1;
    }
  }

  const indices: number[] = [];
  for (let iz = 0; iz < steps; iz++) {
    for (let ix = 0; ix < steps; ix++) {
      const a = iz * vertsPerSide + ix;
      const b = a + 1;
      const c = a + vertsPerSide;
      const d = c + 1;
      // CCW upward-facing triangles with diagonal (a -> d) matching CDLOD morph collapse
      indices.push(a, c, d, a, d, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aGridCoord', new THREE.BufferAttribute(gridCoords, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds the 4-panel outer horizon skirt extending from +-2560m out to +-5120m
 * so distant landscapes blend smoothly into aerial fog with zero hard square borders.
 */
function createOuterSkirtGeometry(): THREE.BufferGeometry {
  const inner = MAP_HALF_SIZE_METERS;
  const outer = HORIZON_HALF_SIZE_METERS;
  const segsAlong = 96;
  const segsOut = 10;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const addStrip = (
    sampleBorderXZ: (t: number) => [number, number],
    sampleOuterXZ: (t: number) => [number, number],
  ) => {
    const baseIndex = positions.length / 3;
    for (let j = 0; j <= segsOut; j++) {
      const outT = j / segsOut;
      const easedOut = outT * outT;
      for (let i = 0; i <= segsAlong; i++) {
        const t = i / segsAlong;
        const [bx, bz] = sampleBorderXZ(t);
        const [ox, oz] = sampleOuterXZ(t);
        const wx = bx + (ox - bx) * easedOut;
        const wz = bz + (oz - bz) * easedOut;
        positions.push(wx, 0, wz);
        // uv.x = outward fade factor [0..1] (0 = exact playable edge, 1 = outer horizon)
        uvs.push(outT, t);
      }
    }

    const stride = segsAlong + 1;
    for (let j = 0; j < segsOut; j++) {
      for (let i = 0; i < segsAlong; i++) {
        const a = baseIndex + j * stride + i;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices.push(a, c, d, a, d, b);
      }
    }
  };

  // North (-Z), South (+Z), West (-X), East (+X) strips with consistent upward winding
  addStrip(
    (t) => [-inner + t * MAP_SIZE_METERS, -inner],
    (t) => [-outer + t * (outer * 2), -outer],
  );
  addStrip(
    (t) => [inner - t * MAP_SIZE_METERS, inner],
    (t) => [outer - t * (outer * 2), outer],
  );
  addStrip(
    (t) => [-inner, inner - t * MAP_SIZE_METERS],
    (t) => [-outer, outer - t * (outer * 2)],
  );
  addStrip(
    (t) => [inner, -inner + t * MAP_SIZE_METERS],
    (t) => [outer, -outer + t * (outer * 2)],
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 16x16 chunked CDLOD Terrain Renderer with:
 * - Crack-free continuous vertex morphing across 4 LOD tiers
 * - Full CSM shadow casting (via custom vertex-displaced depth material) & receiving
 * - Triplanar cliff stratification, anti-tiling biome splats, snowline, cavity AO
 * - fwidth() topographic contour lines, projected 5x5 tile grid borders, & white-out Info Views
 */
export class TerrainRenderer {
  public readonly group = new THREE.Group();

  private readonly lodGeometries: THREE.BufferGeometry[] = [];
  private readonly lodMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly lodDepthMaterials: THREE.MeshDepthMaterial[] = [];
  private readonly chunks: TerrainChunkNode[] = [];
  private readonly skirtMesh: THREE.Mesh;
  private readonly skirtMaterial: THREE.MeshStandardMaterial;

  private readonly heightTex: THREE.DataTexture;
  private readonly normalSplatTex: THREE.DataTexture;
  private readonly resourceTex: THREE.DataTexture;
  private readonly waterDataTex: THREE.DataTexture;
  private readonly simFieldTex: THREE.DataTexture;

  private readonly sharedUniforms: Record<string, THREE.IUniform>;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly cameraPosXZ = new THREE.Vector2();

  private heightfield = new Heightfield();
  private normalSplatData: Uint8Array = new Uint8Array(
    HEIGHTFIELD_RESOLUTION * HEIGHTFIELD_RESOLUTION * 4,
  );
  private resourceData: Uint8Array = new Uint8Array(256 * 256 * 4);
  private resourceResolution = 256;
  private waterDataBuffer: Float32Array = new Float32Array(256 * 256 * 4);
  private waterResolution = 256;
  private hasUploadedTextures = false;
  private visibleChunkCount = 0;

  constructor(scene: THREE.Scene, csmController: CSMController) {
    this.group.name = 'CDLODTerrainGroup';

    // Initialize empty GPU DataTextures (populated immediately once Worker finishes first map)
    this.heightTex = new THREE.DataTexture(
      new Float32Array(HEIGHTFIELD_RESOLUTION * HEIGHTFIELD_RESOLUTION),
      HEIGHTFIELD_RESOLUTION,
      HEIGHTFIELD_RESOLUTION,
      THREE.RedFormat,
      THREE.FloatType,
    );
    this.heightTex.minFilter = THREE.NearestFilter;
    this.heightTex.magFilter = THREE.NearestFilter;
    this.heightTex.wrapS = THREE.ClampToEdgeWrapping;
    this.heightTex.wrapT = THREE.ClampToEdgeWrapping;
    this.heightTex.needsUpdate = true;

    this.normalSplatTex = new THREE.DataTexture(
      new Uint8Array(HEIGHTFIELD_RESOLUTION * HEIGHTFIELD_RESOLUTION * 4),
      HEIGHTFIELD_RESOLUTION,
      HEIGHTFIELD_RESOLUTION,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.normalSplatTex.minFilter = THREE.LinearFilter;
    this.normalSplatTex.magFilter = THREE.LinearFilter;
    this.normalSplatTex.wrapS = THREE.ClampToEdgeWrapping;
    this.normalSplatTex.wrapT = THREE.ClampToEdgeWrapping;
    this.normalSplatTex.needsUpdate = true;

    this.resourceTex = new THREE.DataTexture(
      new Uint8Array(256 * 256 * 4),
      256,
      256,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.resourceTex.minFilter = THREE.LinearFilter;
    this.resourceTex.magFilter = THREE.LinearFilter;
    this.resourceTex.wrapS = THREE.ClampToEdgeWrapping;
    this.resourceTex.wrapT = THREE.ClampToEdgeWrapping;
    this.resourceTex.needsUpdate = true;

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

    this.simFieldTex = new THREE.DataTexture(
      new Uint8Array(128 * 128 * 4),
      128,
      128,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.simFieldTex.minFilter = THREE.LinearFilter;
    this.simFieldTex.magFilter = THREE.LinearFilter;
    this.simFieldTex.wrapS = THREE.ClampToEdgeWrapping;
    this.simFieldTex.wrapT = THREE.ClampToEdgeWrapping;
    this.simFieldTex.needsUpdate = true;

    const biome = BIOMES.temperate;
    this.sharedUniforms = {
      uHeightTex: { value: this.heightTex },
      uNormalSplatTex: { value: this.normalSplatTex },
      uResourceTex: { value: this.resourceTex },
      uWaterDataTex: { value: this.waterDataTex },
      uSimFieldTex: { value: this.simFieldTex },
      uHeightTexSize: { value: HEIGHTFIELD_RESOLUTION },
      uWaterTexSize: { value: 256 },
      uMapSize: { value: MAP_SIZE_METERS },
      uMapHalfSize: { value: MAP_HALF_SIZE_METERS },
      uTileSize: { value: TILE_SIZE_METERS },
      uStartTileCoord: { value: new THREE.Vector2(STARTING_TILE.tx, STARTING_TILE.tz) },
      uCameraXZ: { value: this.cameraPosXZ },
      uSeaLevel: { value: 0 },
      uSnowLine: { value: biome.snowLineMeters },
      uGrassColor: { value: new THREE.Color(biome.grassHex) },
      uGrassDryColor: { value: new THREE.Color(biome.grassDryHex) },
      uFertileColor: { value: new THREE.Color(biome.fertileHex) },
      uForestColor: { value: new THREE.Color(biome.forestHex) },
      uSandColor: { value: new THREE.Color(biome.sandHex) },
      uRockColor: { value: new THREE.Color(biome.rockHex) },
      uSnowColor: { value: new THREE.Color(biome.snowHex) },
      uInfoViewMode: { value: 0 },
      uShowContours: { value: 0 },
      uShowTileGrid: { value: 1 },
    };

    // Create 4 CDLOD geometry templates, CSM-enabled PBR materials, and custom shadow depth materials
    for (let i = 0; i < LOD_TIERS.length; i++) {
      const spec = LOD_TIERS[i]!;
      this.lodGeometries.push(createChunkGridGeometry(spec.gridSteps));
      this.lodMaterials.push(this.createTerrainMaterial(spec, i, csmController));
      this.lodDepthMaterials.push(this.createTerrainDepthMaterial(spec, i));
    }

    // Create 16x16 terrain chunk meshes
    for (let cz = 0; cz < TERRAIN_CHUNKS_PER_SIDE; cz++) {
      for (let cx = 0; cx < TERRAIN_CHUNKS_PER_SIDE; cx++) {
        const originX = -MAP_HALF_SIZE_METERS + cx * TERRAIN_CHUNK_SIZE_METERS;
        const originZ = -MAP_HALF_SIZE_METERS + cz * TERRAIN_CHUNK_SIZE_METERS;
        const mesh = new THREE.Mesh(this.lodGeometries[2], this.lodMaterials[2]);
        mesh.customDepthMaterial = this.lodDepthMaterials[2]!;
        mesh.position.set(originX, 0, originZ);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false; // Handled manually via per-chunk elevation AABB

        const bbox = new THREE.Box3(
          new THREE.Vector3(originX, -64, originZ),
          new THREE.Vector3(originX + TERRAIN_CHUNK_SIZE_METERS, 512, originZ + TERRAIN_CHUNK_SIZE_METERS),
        );

        this.chunks.push({
          cx,
          cz,
          centerX: originX + TERRAIN_CHUNK_SIZE_METERS * 0.5,
          centerZ: originZ + TERRAIN_CHUNK_SIZE_METERS * 0.5,
          mesh,
          bbox,
          lod: 2,
        });
        this.group.add(mesh);
      }
    }

    // Seamless outer horizon surround ring (5.12km -> 10.24km)
    const skirtGeo = createOuterSkirtGeometry();
    this.skirtMaterial = this.createSkirtMaterial(csmController);
    this.skirtMesh = new THREE.Mesh(skirtGeo, this.skirtMaterial);
    this.skirtMesh.receiveShadow = true;
    this.skirtMesh.castShadow = false;
    this.skirtMesh.frustumCulled = false;
    this.group.add(this.skirtMesh);

    scene.add(this.group);
  }

  public getHeightfield(): Heightfield {
    return this.heightfield;
  }

  public getResourceData(): { data: Uint8Array; resolution: number } {
    return { data: this.resourceData, resolution: this.resourceResolution };
  }

  public getWaterData(): { data: Float32Array; resolution: number } {
    return { data: this.waterDataBuffer, resolution: this.waterResolution };
  }

  public getVisibleChunkCount(): number {
    return this.visibleChunkCount;
  }

  public applyGeneratedMap(data: GeneratedMapData): void {
    this.heightfield = new Heightfield(data.heights, data.resolution);
    this.normalSplatData = data.normalSplat;
    this.resourceData = data.resources;
    this.resourceResolution = data.resourceResolution;
    this.waterDataBuffer = data.waterData;
    this.waterResolution = data.waterResolution;

    this.updateDataTexture(this.heightTex, data.heights, data.resolution);
    this.updateDataTexture(this.normalSplatTex, data.normalSplat, data.resolution);
    this.updateDataTexture(this.resourceTex, data.resources, data.resourceResolution);
    this.updateDataTexture(this.waterDataTex, data.waterData, data.waterResolution);
    this.hasUploadedTextures = true;

    this.sharedUniforms['uHeightTexSize']!.value = data.resolution;
    this.sharedUniforms['uWaterTexSize']!.value = data.waterResolution;
    this.sharedUniforms['uSeaLevel']!.value = data.seaLevel;

    const bounds: ChunkElevationBounds[] = this.heightfield.computeChunkBounds(TERRAIN_CHUNKS_PER_SIDE);
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i]!;
      const b = bounds[i]!;
      chunk.bbox.min.y = b.minY - 4;
      chunk.bbox.max.y = b.maxY + 4;
    }
  }

  public applyWaterData(waterData: Float32Array, waterResolution: number, seaLevel?: number): void {
    this.waterDataBuffer = waterData;
    this.waterResolution = waterResolution;
    this.updateDataTexture(this.waterDataTex, waterData, waterResolution);
    this.sharedUniforms['uWaterTexSize']!.value = waterResolution;
    if (seaLevel !== undefined) {
      this.sharedUniforms['uSeaLevel']!.value = seaLevel;
    }
  }

  public applySimFieldData(fieldBuffer: Uint8Array, resolution: number): void {
    this.updateDataTexture(this.simFieldTex, fieldBuffer, resolution);
  }

  /**
   * Recomputes normals + chunk AABBs and uploads ONLY the edited sub-rectangle to GPU textures
   * via renderer.copyTextureToTexture for zero-stutter 60fps real-time terraforming.
   */
  public syncDirtyHeightRect(renderer: THREE.WebGLRenderer, rect: GridRect): void {
    const res = this.heightfield.resolution;
    const expanded = updateNormalSplatSubRegion(
      this.heightfield.heights,
      res,
      this.normalSplatData,
      rect,
    );

    const w = expanded.x1 - expanded.x0 + 1;
    const h = expanded.z1 - expanded.z0 + 1;

    if (this.hasUploadedTextures && w < res && h < res) {
      const hPatch = extractSubRectFloat32(this.heightfield.heights, res, expanded);
      const hPatchTex = new THREE.DataTexture(hPatch, w, h, THREE.RedFormat, THREE.FloatType);
      hPatchTex.needsUpdate = true;

      const nPatch = extractSubRectUint8(this.normalSplatData, res, expanded, 4);
      const nPatchTex = new THREE.DataTexture(nPatch, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
      nPatchTex.needsUpdate = true;

      const dstPos = new THREE.Vector2(expanded.x0, expanded.z0);
      renderer.copyTextureToTexture(hPatchTex, this.heightTex, null, dstPos, 0, 0);
      renderer.copyTextureToTexture(nPatchTex, this.normalSplatTex, null, dstPos, 0, 0);

      hPatchTex.dispose();
      nPatchTex.dispose();
    } else {
      this.heightTex.needsUpdate = true;
      this.normalSplatTex.needsUpdate = true;
    }

    // Update bounding boxes only for chunks overlapping the dirty grid rect
    const cellsPerChunk = (res - 1) / TERRAIN_CHUNKS_PER_SIDE;
    const cx0 = Math.max(0, Math.floor(expanded.x0 / cellsPerChunk));
    const cx1 = Math.min(TERRAIN_CHUNKS_PER_SIDE - 1, Math.floor(expanded.x1 / cellsPerChunk));
    const cz0 = Math.max(0, Math.floor(expanded.z0 / cellsPerChunk));
    const cz1 = Math.min(TERRAIN_CHUNKS_PER_SIDE - 1, Math.floor(expanded.z1 / cellsPerChunk));

    for (let cz = cz0; cz <= cz1; cz++) {
      const zStart = Math.floor(cz * cellsPerChunk);
      const zEnd = Math.min(res - 1, Math.ceil((cz + 1) * cellsPerChunk));
      for (let cx = cx0; cx <= cx1; cx++) {
        const xStart = Math.floor(cx * cellsPerChunk);
        const xEnd = Math.min(res - 1, Math.ceil((cx + 1) * cellsPerChunk));
        let minY = Infinity;
        let maxY = -Infinity;
        for (let z = zStart; z <= zEnd; z++) {
          const row = z * res;
          for (let x = xStart; x <= xEnd; x++) {
            const elev = this.heightfield.heights[row + x]!;
            if (elev < minY) minY = elev;
            if (elev > maxY) maxY = elev;
          }
        }
        const chunk = this.chunks[cz * TERRAIN_CHUNKS_PER_SIDE + cx]!;
        chunk.bbox.min.y = minY - 4;
        chunk.bbox.max.y = maxY + 4;
      }
    }
  }

  public syncDirtyResourceRect(renderer: THREE.WebGLRenderer, rect: GridRect): void {
    const res = this.resourceResolution;
    const w = rect.x1 - rect.x0 + 1;
    const h = rect.z1 - rect.z0 + 1;

    if (this.hasUploadedTextures && w < res && h < res) {
      const patch = extractSubRectUint8(this.resourceData, res, rect, 4);
      const patchTex = new THREE.DataTexture(patch, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
      patchTex.needsUpdate = true;
      renderer.copyTextureToTexture(
        patchTex,
        this.resourceTex,
        null,
        new THREE.Vector2(rect.x0, rect.z0),
        0,
        0,
      );
      patchTex.dispose();
    } else {
      this.resourceTex.needsUpdate = true;
    }
  }

  public setBiome(biomeId: BiomeId): void {
    const palette = BIOMES[biomeId];
    (this.sharedUniforms['uGrassColor']!.value as THREE.Color).set(palette.grassHex);
    (this.sharedUniforms['uGrassDryColor']!.value as THREE.Color).set(palette.grassDryHex);
    (this.sharedUniforms['uFertileColor']!.value as THREE.Color).set(palette.fertileHex);
    (this.sharedUniforms['uForestColor']!.value as THREE.Color).set(palette.forestHex);
    (this.sharedUniforms['uSandColor']!.value as THREE.Color).set(palette.sandHex);
    (this.sharedUniforms['uRockColor']!.value as THREE.Color).set(palette.rockHex);
    (this.sharedUniforms['uSnowColor']!.value as THREE.Color).set(palette.snowHex);
    this.sharedUniforms['uSnowLine']!.value = palette.snowLineMeters;
  }

  public setInfoView(mode: InfoViewMode): void {
    this.sharedUniforms['uInfoViewMode']!.value = INFO_VIEW_INDEX[mode];
  }

  public setShowContours(show: boolean): void {
    this.sharedUniforms['uShowContours']!.value = show ? 1 : 0;
  }

  public setShowTileGrid(show: boolean): void {
    this.sharedUniforms['uShowTileGrid']!.value = show ? 1 : 0;
  }

  /**
   * Performs CPU frustum culling and continuous distance-based LOD selection per chunk.
   */
  public update(camera: THREE.PerspectiveCamera): void {
    this.cameraPosXZ.set(camera.position.x, camera.position.z);

    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    let visible = 0;
    const camX = camera.position.x;
    const camZ = camera.position.z;

    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i]!;
      if (!this.frustum.intersectsBox(chunk.bbox)) {
        chunk.mesh.visible = false;
        continue;
      }

      chunk.mesh.visible = true;
      visible += 1;

      // Nearest horizontal distance from camera to chunk AABB guarantees adjacent chunks stay within 1 LOD
      const clampedX = Math.max(chunk.bbox.min.x, Math.min(camX, chunk.bbox.max.x));
      const clampedZ = Math.max(chunk.bbox.min.z, Math.min(camZ, chunk.bbox.max.z));
      const dist = Math.hypot(camX - clampedX, camZ - clampedZ);

      let lod = LOD_TIERS.length - 1;
      for (let t = 0; t < LOD_TIERS.length; t++) {
        if (dist < LOD_TIERS[t]!.selectMaxDist) {
          lod = t;
          break;
        }
      }

      if (chunk.lod !== lod) {
        chunk.lod = lod;
        chunk.mesh.geometry = this.lodGeometries[lod]!;
        chunk.mesh.material = this.lodMaterials[lod]!;
        chunk.mesh.customDepthMaterial = this.lodDepthMaterials[lod]!;
      }
    }

    this.visibleChunkCount = visible;
  }

  private updateDataTexture(
    tex: THREE.DataTexture,
    buffer: Float32Array | Uint8Array,
    size: number,
  ): void {
    tex.image = { data: buffer, width: size, height: size };
    tex.needsUpdate = true;
  }

  private createTerrainMaterial(
    spec: LodTierSpec,
    lodIndex: number,
    csmController: CSMController,
  ): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.92,
      metalness: 0.02,
    });

    const csmOnBeforeCompile = csmController.setupMaterial(material);
    material.customProgramCacheKey = () => `terrain-cdlod-csm-v1-lod${lodIndex}`;

    material.onBeforeCompile = (shader, renderer) => {
      csmOnBeforeCompile.call(material, shader, renderer);

      Object.assign(shader.uniforms, this.sharedUniforms, {
        uGridStepMeters: { value: TERRAIN_CHUNK_SIZE_METERS / spec.gridSteps },
        uMorphStart: { value: spec.morphStart },
        uMorphEnd: { value: spec.morphEnd },
      });

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec2 aGridCoord;
          uniform vec2 uCameraXZ;
          uniform float uGridStepMeters;
          uniform float uMorphStart;
          uniform float uMorphEnd;
          uniform sampler2D uNormalSplatTex;
          ${GLSL_HEIGHT_SAMPLER}
          varying vec3 vTerrainWorldPos;
          varying vec2 vTerrainUv;
          `,
        )
        .replace(
          '#include <beginnormal_vertex>',
          /* glsl */ `
          vec4 rawWorld = modelMatrix * vec4(position, 1.0);
          float camDistXZ = length(rawWorld.xz - uCameraXZ);
          float morphFactor = clamp((camDistXZ - uMorphStart) / max(1.0, uMorphEnd - uMorphStart), 0.0, 1.0);
          vec2 fracOdd = mod(aGridCoord, 2.0);
          vec2 morphedLocalXZ = position.xz - (fracOdd * uGridStepMeters) * morphFactor;

          vec4 morphedWorld = modelMatrix * vec4(morphedLocalXZ.x, 0.0, morphedLocalXZ.y, 1.0);
          float terrainH = sampleTerrainHeight(morphedWorld.xz);
          vTerrainWorldPos = vec3(morphedWorld.x, terrainH, morphedWorld.z);
          vTerrainUv = clamp((morphedWorld.xz + uMapHalfSize) / uMapSize, 0.0, 1.0);

          vec4 splatN = texture2D(uNormalSplatTex, vTerrainUv);
          float nx = splatN.r * 2.0 - 1.0;
          float nz = splatN.g * 2.0 - 1.0;
          float ny = sqrt(max(0.02, 1.0 - nx * nx - nz * nz));
          vec3 objectNormal = normalize(vec3(nx, ny, nz));
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vec3 transformed = vec3(morphedLocalXZ.x, terrainH, morphedLocalXZ.y);
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uNormalSplatTex;
          uniform sampler2D uResourceTex;
          uniform sampler2D uWaterDataTex;
          uniform sampler2D uSimFieldTex;
          uniform float uWaterTexSize;
          uniform float uMapSize;
          uniform float uMapHalfSize;
          uniform float uTileSize;
          uniform vec2 uStartTileCoord;
          uniform float uSeaLevel;
          uniform float uSnowLine;
          uniform vec3 uGrassColor;
          uniform vec3 uGrassDryColor;
          uniform vec3 uFertileColor;
          uniform vec3 uForestColor;
          uniform vec3 uSandColor;
          uniform vec3 uRockColor;
          uniform vec3 uSnowColor;
          uniform int uInfoViewMode;
          uniform float uShowContours;
          uniform float uShowTileGrid;
          varying vec3 vTerrainWorldPos;
          varying vec2 vTerrainUv;
          ${GLSL_TERRAIN_NOISE}

          float sampleWaterDepth(vec2 uv) {
            vec2 gp = clamp(uv, 0.0, 1.0) * (uWaterTexSize - 1.0);
            vec2 b = floor(gp);
            vec2 f = gp - b;
            vec2 mc = vec2(uWaterTexSize - 1.0);
            float d00 = texture2D(uWaterDataTex, (min(b, mc) + 0.5) / uWaterTexSize).g;
            float d10 = texture2D(uWaterDataTex, (min(b + vec2(1.0, 0.0), mc) + 0.5) / uWaterTexSize).g;
            float d01 = texture2D(uWaterDataTex, (min(b + vec2(0.0, 1.0), mc) + 0.5) / uWaterTexSize).g;
            float d11 = texture2D(uWaterDataTex, (min(b + vec2(1.0, 1.0), mc) + 0.5) / uWaterTexSize).g;
            return mix(mix(d00, d10, f.x), mix(d01, d11, f.x), f.y);
          }

          vec3 elevationRamp(float h, float sea) {
            if (h < sea) {
              float d = clamp((sea - h) / 48.0, 0.0, 1.0);
              return mix(vec3(0.22, 0.58, 0.78), vec3(0.05, 0.16, 0.34), d);
            }
            float t = clamp((h - sea) / 360.0, 0.0, 1.0);
            vec3 c0 = vec3(0.26, 0.66, 0.36);
            vec3 c1 = vec3(0.76, 0.78, 0.38);
            vec3 c2 = vec3(0.76, 0.45, 0.25);
            vec3 c3 = vec3(0.95, 0.96, 0.98);
            if (t < 0.32) return mix(c0, c1, t / 0.32);
            if (t < 0.70) return mix(c1, c2, (t - 0.32) / 0.38);
            return mix(c2, c3, (t - 0.70) / 0.30);
          }
          `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>

          vec4 splat = texture2D(uNormalSplatTex, vTerrainUv);
          vec4 res = texture2D(uResourceTex, vTerrainUv);
          float cavityAO = splat.b;
          float slope = splat.a;
          float worldY = vTerrainWorldPos.y;
          float waterDepth = sampleWaterDepth(vTerrainUv);

          // Anti-tiling dual-scale procedural ground detail
          float macroVar = detailFbm(vTerrainWorldPos.xz * 0.0045);
          float microVar = detailFbm(vTerrainWorldPos.xz * 0.045);
          float fineGrain = valueNoise2(vTerrainWorldPos.xz * 0.28);

          // Triplanar cliff strata bands (prevents UV stretch on steep mountains)
          float strataWave = sin(worldY * 0.34 + macroVar * 5.2 + microVar * 2.1) * 0.5 + 0.5;
          vec3 cliffAlbedo = uRockColor * mix(0.76, 1.16, strataWave * 0.65 + fineGrain * 0.35);

          // Grass + fertile soil + forest canopy floor
          vec3 groundAlbedo = mix(uGrassColor, uGrassDryColor, smoothstep(0.32, 0.72, macroVar));
          groundAlbedo = mix(groundAlbedo, uFertileColor, res.r * 0.62);
          groundAlbedo = mix(groundAlbedo, uForestColor, res.g * 0.58);
          groundAlbedo *= mix(0.88, 1.12, microVar * 0.7 + fineGrain * 0.3);

          // Beach sand & wet riverbeds
          float heightAboveSea = worldY - uSeaLevel;
          float shoreMask = 1.0 - smoothstep(0.4, 4.8 + macroVar * 2.5, heightAboveSea);
          float riverWetMask = smoothstep(0.02, 0.85, waterDepth);
          float sandMask = clamp(max(shoreMask, riverWetMask * 0.9), 0.0, 1.0);
          vec3 sandAlbedo = uSandColor * mix(0.92, 1.08, fineGrain);
          // Darken submerged & damp shoreline sand
          sandAlbedo *= mix(1.0, 0.62, smoothstep(-0.2, 1.6, waterDepth + max(0.0, 0.8 - heightAboveSea)));
          groundAlbedo = mix(groundAlbedo, sandAlbedo, sandMask);

          // Blend cliff rock on steep slopes
          float rockMask = smoothstep(0.11, 0.29, slope + (macroVar - 0.5) * 0.06);
          vec3 finalAlbedo = mix(groundAlbedo, cliffAlbedo, rockMask);

          // Alpine snow cap (clings to high elevations, less on vertical cliff walls)
          float snowThreshold = uSnowLine + (macroVar - 0.5) * 48.0 + slope * 75.0;
          float snowMask = smoothstep(snowThreshold - 22.0, snowThreshold + 24.0, worldY) * (1.0 - smoothstep(0.42, 0.72, slope));
          finalAlbedo = mix(finalAlbedo, uSnowColor, snowMask);

          // Apply valley/erosion cavity AO
          finalAlbedo *= mix(0.72, 1.06, cavityAO);

          // Cities: Skylines White-Out Info Views
          if (uInfoViewMode == 1) {
            // Topographic Contours white-out
            vec3 alabaster = mix(vec3(0.84, 0.88, 0.91), vec3(0.95, 0.97, 0.98), clamp((worldY - uSeaLevel) / 300.0, 0.0, 1.0));
            if (worldY < uSeaLevel) alabaster = vec3(0.68, 0.78, 0.86);
            finalAlbedo = alabaster * mix(0.82, 1.02, cavityAO);
          } else if (uInfoViewMode == 2) {
            finalAlbedo = elevationRamp(worldY, uSeaLevel) * mix(0.84, 1.04, cavityAO);
          } else if (uInfoViewMode == 3) {
            // Natural Resources white-out
            vec3 baseWhite = vec3(0.86, 0.88, 0.90) * mix(0.82, 1.02, cavityAO);
            vec3 resCol = baseWhite;
            resCol = mix(resCol, vec3(0.24, 0.74, 0.30), smoothstep(0.15, 0.75, res.r) * 0.85); // Fertile
            resCol = mix(resCol, vec3(0.10, 0.45, 0.28), smoothstep(0.2, 0.8, res.g) * 0.78);   // Forest
            resCol = mix(resCol, vec3(0.26, 0.42, 0.88), smoothstep(0.15, 0.75, res.b) * 0.88); // Ore
            resCol = mix(resCol, vec3(0.16, 0.12, 0.24), smoothstep(0.15, 0.7, res.a) * 0.90);  // Oil
            finalAlbedo = resCol;
          } else if (uInfoViewMode == 4 || uInfoViewMode == 6 || uInfoViewMode == 7) {
            // Water Flow, Zoning, or Traffic white-out base
            finalAlbedo = vec3(0.84, 0.87, 0.90) * mix(0.82, 1.02, cavityAO);
          } else if (uInfoViewMode == 8) {
            // Land Value heatmap (alabaster -> cool teal -> verdant green -> bright gold)
            vec4 simF = texture2D(uSimFieldTex, vTerrainUv);
            float lv = simF.r;
            vec3 baseW = vec3(0.84, 0.87, 0.90);
            vec3 lvLow = vec3(0.24, 0.62, 0.82);
            vec3 lvMid = vec3(0.18, 0.78, 0.44);
            vec3 lvHigh = vec3(0.96, 0.82, 0.20);
            vec3 lvCol = lv < 0.45
              ? mix(lvLow, lvMid, lv / 0.45)
              : mix(lvMid, lvHigh, (lv - 0.45) / 0.55);
            finalAlbedo = mix(baseW, lvCol, smoothstep(0.03, 0.25, lv) * 0.85) * mix(0.82, 1.02, cavityAO);
          } else if (uInfoViewMode == 9) {
            // Noise & Ground Pollution heatmap (alabaster -> amber -> crimson noise + purple industrial pollution)
            vec4 simF = texture2D(uSimFieldTex, vTerrainUv);
            float noiseV = simF.g;
            float pollV = simF.b;
            vec3 baseW = vec3(0.85, 0.88, 0.90);
            vec3 noiseCol = mix(vec3(0.96, 0.76, 0.22), vec3(0.90, 0.18, 0.20), smoothstep(0.25, 0.85, noiseV));
            vec3 outCol = mix(baseW, noiseCol, smoothstep(0.05, 0.65, noiseV) * 0.86);
            outCol = mix(outCol, vec3(0.46, 0.18, 0.54), smoothstep(0.06, 0.55, pollV) * 0.90);
            finalAlbedo = outCol * mix(0.82, 1.02, cavityAO);
          } else if (uInfoViewMode == 5) {
            // Buildable Slope overlay
            if (worldY <= uSeaLevel + 0.4 || waterDepth > 0.15) {
              finalAlbedo = vec3(0.55, 0.68, 0.78);
            } else {
              vec3 flatCol = vec3(0.22, 0.78, 0.46);
              vec3 mildCol = vec3(0.95, 0.76, 0.22);
              vec3 steepCol = vec3(0.86, 0.24, 0.24);
              vec3 slopeCol = slope < 0.045
                ? mix(flatCol, mildCol, smoothstep(0.02, 0.045, slope))
                : mix(mildCol, steepCol, smoothstep(0.045, 0.11, slope));
              finalAlbedo = slopeCol * mix(0.86, 1.02, cavityAO);
            }
          }

          // Anti-aliased topographic contour lines (5m minor, 25m major)
          if (uShowContours > 0.5 || uInfoViewMode == 1) {
            float fw = max(fwidth(worldY), 0.08);
            float minorDist = abs(fract(worldY / 5.0 + 0.5) - 0.5) * 5.0;
            float majorDist = abs(fract(worldY / 25.0 + 0.5) - 0.5) * 25.0;
            float minorLine = 1.0 - smoothstep(fw * 0.65, fw * 1.65, minorDist);
            float majorLine = 1.0 - smoothstep(fw * 1.1, fw * 2.4, majorDist);

            vec3 minorCol = uInfoViewMode == 1 ? vec3(0.32, 0.54, 0.68) : vec3(0.10, 0.16, 0.22);
            vec3 majorCol = uInfoViewMode == 1 ? vec3(0.06, 0.24, 0.38) : vec3(0.95, 0.98, 1.0);
            float minorAlpha = uInfoViewMode == 1 ? 0.42 : 0.24;
            float majorAlpha = uInfoViewMode == 1 ? 0.78 : 0.48;

            finalAlbedo = mix(finalAlbedo, minorCol, minorLine * minorAlpha);
            finalAlbedo = mix(finalAlbedo, majorCol, majorLine * majorAlpha);
          }

          // Projected 5x5 Cities: Skylines Tile Grid Borders + Starting Tile Cyan Frame
          if (uShowTileGrid > 0.5) {
            vec2 tilePos = (vTerrainWorldPos.xz + uMapHalfSize) / uTileSize;
            vec2 tileFrac = abs(fract(tilePos + 0.5) - 0.5) * uTileSize;
            vec2 tileFw = max(fwidth(vTerrainWorldPos.xz), vec2(0.8));
            float lineX = 1.0 - smoothstep(tileFw.x * 0.9, tileFw.x * 2.2, tileFrac.x);
            float lineZ = 1.0 - smoothstep(tileFw.y * 0.9, tileFw.y * 2.2, tileFrac.y);
            float tileLine = max(lineX, lineZ);

            // Highlight starting tile (2, 2) perimeter in cyan
            vec2 startMin = uStartTileCoord * uTileSize - uMapHalfSize;
            vec2 startMax = startMin + uTileSize;
            vec2 dMin = abs(vTerrainWorldPos.xz - startMin);
            vec2 dMax = abs(vTerrainWorldPos.xz - startMax);
            float inStartX = step(startMin.x - 6.0, vTerrainWorldPos.x) * step(vTerrainWorldPos.x, startMax.x + 6.0);
            float inStartZ = step(startMin.y - 6.0, vTerrainWorldPos.z) * step(vTerrainWorldPos.z, startMax.y + 6.0);
            float startEdgeX = (1.0 - smoothstep(tileFw.x * 1.4, tileFw.x * 3.2, min(dMin.x, dMax.x))) * inStartZ;
            float startEdgeZ = (1.0 - smoothstep(tileFw.y * 1.4, tileFw.y * 3.2, min(dMin.y, dMax.y))) * inStartX;
            float startLine = max(startEdgeX, startEdgeZ);

            finalAlbedo = mix(finalAlbedo, vec3(0.78, 0.88, 0.96), tileLine * 0.28);
            finalAlbedo = mix(finalAlbedo, vec3(0.22, 0.78, 0.98), startLine * 0.82);
          }

          diffuseColor.rgb = finalAlbedo;
          `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          roughnessFactor = mix(0.95, 0.62, smoothstep(0.15, 0.5, texture2D(uNormalSplatTex, vTerrainUv).a));
          `,
        );
    };

    return material;
  }

  /**
   * Matching vertex-displaced depth material so mountains cast real cascaded shadows
   * across valleys and shorelines!
   */
  private createTerrainDepthMaterial(spec: LodTierSpec, lodIndex: number): THREE.MeshDepthMaterial {
    const depthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
    });
    depthMat.customProgramCacheKey = () => `terrain-cdlod-depth-v1-lod${lodIndex}`;

    depthMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.sharedUniforms, {
        uGridStepMeters: { value: TERRAIN_CHUNK_SIZE_METERS / spec.gridSteps },
        uMorphStart: { value: spec.morphStart },
        uMorphEnd: { value: spec.morphEnd },
      });

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec2 aGridCoord;
          uniform vec2 uCameraXZ;
          uniform float uGridStepMeters;
          uniform float uMorphStart;
          uniform float uMorphEnd;
          ${GLSL_HEIGHT_SAMPLER}
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vec4 rawWorld = modelMatrix * vec4(position, 1.0);
          float camDistXZ = length(rawWorld.xz - uCameraXZ);
          float morphFactor = clamp((camDistXZ - uMorphStart) / max(1.0, uMorphEnd - uMorphStart), 0.0, 1.0);
          vec2 fracOdd = mod(aGridCoord, 2.0);
          vec2 morphedLocalXZ = position.xz - (fracOdd * uGridStepMeters) * morphFactor;
          vec4 morphedWorld = modelMatrix * vec4(morphedLocalXZ.x, 0.0, morphedLocalXZ.y, 1.0);
          float terrainH = sampleTerrainHeight(morphedWorld.xz);
          vec3 transformed = vec3(morphedLocalXZ.x, terrainH, morphedLocalXZ.y);
          `,
        );
    };

    return depthMat;
  }

  private createSkirtMaterial(csmController: CSMController): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.96,
      metalness: 0.02,
    });

    const csmOnBeforeCompile = csmController.setupMaterial(material);
    material.customProgramCacheKey = () => 'terrain-outer-skirt-csm-v1';

    material.onBeforeCompile = (shader, renderer) => {
      csmOnBeforeCompile.call(material, shader, renderer);
      Object.assign(shader.uniforms, this.sharedUniforms);

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uSeaLevel;
          ${GLSL_HEIGHT_SAMPLER}
          varying vec3 vSkirtWorldPos;
          varying float vOutFactor;
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          float edgeH = sampleTerrainHeight(wPos.xz);
          float outFade = uv.x;
          // Match exact inner border height, then ease gently downward toward distant seabed
          float skirtY = mix(edgeH, min(edgeH * 0.45, uSeaLevel - 24.0), smoothstep(0.0, 0.85, outFade));
          vSkirtWorldPos = vec3(wPos.x, skirtY, wPos.z);
          vOutFactor = outFade;
          vec3 transformed = vec3(position.x, skirtY, position.z);
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uSeaLevel;
          uniform float uSnowLine;
          uniform vec3 uGrassColor;
          uniform vec3 uSandColor;
          uniform vec3 uRockColor;
          uniform vec3 uSnowColor;
          uniform int uInfoViewMode;
          varying vec3 vSkirtWorldPos;
          varying float vOutFactor;
          `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          float y = vSkirtWorldPos.y;
          vec3 col = mix(uSandColor * 0.72, uGrassColor * 0.85, smoothstep(uSeaLevel - 2.0, uSeaLevel + 10.0, y));
          col = mix(col, uRockColor * 0.9, smoothstep(70.0, 170.0, y));
          col = mix(col, uSnowColor, smoothstep(uSnowLine - 15.0, uSnowLine + 30.0, y));
          if (uInfoViewMode > 0) {
            col = vec3(0.76, 0.80, 0.84);
          }
          diffuseColor.rgb = mix(col, col * 0.82, vOutFactor * 0.5);
          `,
        );
    };

    return material;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    for (const geo of this.lodGeometries) geo.dispose();
    for (const mat of this.lodMaterials) mat.dispose();
    for (const mat of this.lodDepthMaterials) mat.dispose();
    this.skirtMesh.geometry.dispose();
    this.skirtMaterial.dispose();
    this.heightTex.dispose();
    this.normalSplatTex.dispose();
    this.resourceTex.dispose();
    this.waterDataTex.dispose();
    this.simFieldTex.dispose();
  }
}
