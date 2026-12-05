import * as THREE from 'three';
import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import { createRng } from '../core/prng';
import type { Heightfield } from '../map/heightfield';
import type { BiomeId } from '../map/types';
import type { CSMController } from '../render/csmController';

export type TreeSpeciesId = 0 | 1 | 2; // 0 = Pine, 1 = Oak, 2 = Palm

export interface TreeRecord {
  id: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  species: TreeSpeciesId;
  tint: number; // [0..1] subtle per-tree shade variation
  submerged: boolean;
}

const MAX_TREES_PER_SPECIES = 20000;
const BUCKETS_PER_SIDE = 8;
const BUCKET_SIZE = MAP_SIZE_METERS / BUCKETS_PER_SIDE; // 640m
const LOD0_MAX_DIST = 980;
const LOD1_MAX_DIST = 3600;

interface ColoredPart {
  geo: THREE.BufferGeometry;
  color: THREE.Color;
}

function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const part of parts) {
    const nonIdx = part.geo.index ? part.geo.toNonIndexed() : part.geo;
    part.geo = nonIdx;
    totalVerts += nonIdx.attributes['position']!.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const part of parts) {
    const posAttr = part.geo.attributes['position']!;
    if (!part.geo.attributes['normal']) {
      part.geo.computeVertexNormals();
    }
    const normAttr = part.geo.attributes['normal']!;
    const count = posAttr.count;

    for (let i = 0; i < count; i++) {
      const vi = (offset + i) * 3;
      positions[vi] = posAttr.getX(i);
      positions[vi + 1] = posAttr.getY(i);
      positions[vi + 2] = posAttr.getZ(i);

      normals[vi] = normAttr.getX(i);
      normals[vi + 1] = normAttr.getY(i);
      normals[vi + 2] = normAttr.getZ(i);

      colors[vi] = part.color.r;
      colors[vi + 1] = part.color.g;
      colors[vi + 2] = part.color.b;
    }

    offset += count;
    part.geo.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return merged;
}

function createPineGeometry(lod: 0 | 1): THREE.BufferGeometry {
  const trunkColor = new THREE.Color('#4a3525');
  const darkLeaf = new THREE.Color('#27472c');
  const midLeaf = new THREE.Color('#345e36');
  const tipLeaf = new THREE.Color('#457342');

  if (lod === 1) {
    const cone = new THREE.ConeGeometry(3.2, 13.5, 5, 1);
    cone.translate(0, 7.6, 0);
    const trunk = new THREE.CylinderGeometry(0.45, 0.7, 2.4, 4);
    trunk.translate(0, 1.2, 0);
    return mergeColoredParts([
      { geo: trunk, color: trunkColor },
      { geo: cone, color: midLeaf },
    ]);
  }

  const trunk = new THREE.CylinderGeometry(0.45, 0.78, 4.0, 6);
  trunk.translate(0, 2.0, 0);

  const tier1 = new THREE.ConeGeometry(3.5, 6.4, 7, 1);
  tier1.translate(0, 5.4, 0);

  const tier2 = new THREE.ConeGeometry(2.75, 5.6, 7, 1);
  tier2.rotateY(0.45);
  tier2.translate(0, 8.7, 0);

  const tier3 = new THREE.ConeGeometry(1.9, 4.8, 6, 1);
  tier3.rotateY(0.9);
  tier3.translate(0, 11.7, 0);

  return mergeColoredParts([
    { geo: trunk, color: trunkColor },
    { geo: tier1, color: darkLeaf },
    { geo: tier2, color: midLeaf },
    { geo: tier3, color: tipLeaf },
  ]);
}

function createOakGeometry(lod: 0 | 1): THREE.BufferGeometry {
  const trunkColor = new THREE.Color('#5a4332');
  const baseCanopy = new THREE.Color('#3c6e32');
  const midCanopy = new THREE.Color('#4d853c');
  const sunCanopy = new THREE.Color('#639b48');

  if (lod === 1) {
    const trunk = new THREE.CylinderGeometry(0.5, 0.85, 4.2, 4);
    trunk.translate(0, 2.1, 0);
    const crown = new THREE.DodecahedronGeometry(4.2, 0);
    crown.scale(1.05, 0.85, 1.05);
    crown.translate(0, 7.4, 0);
    return mergeColoredParts([
      { geo: trunk, color: trunkColor },
      { geo: crown, color: midCanopy },
    ]);
  }

  const trunk = new THREE.CylinderGeometry(0.55, 0.95, 5.2, 6);
  trunk.translate(0, 2.6, 0);

  const c1 = new THREE.IcosahedronGeometry(3.4, 0);
  c1.scale(1.15, 0.82, 1.1);
  c1.translate(-1.3, 6.6, 0.8);

  const c2 = new THREE.IcosahedronGeometry(3.2, 0);
  c2.scale(1.1, 0.85, 1.15);
  c2.translate(1.5, 6.9, -0.7);

  const c3 = new THREE.IcosahedronGeometry(2.9, 0);
  c3.scale(1.15, 0.88, 1.0);
  c3.translate(0.1, 8.8, 0.2);

  return mergeColoredParts([
    { geo: trunk, color: trunkColor },
    { geo: c1, color: baseCanopy },
    { geo: c2, color: midCanopy },
    { geo: c3, color: sunCanopy },
  ]);
}

function createPalmGeometry(lod: 0 | 1): THREE.BufferGeometry {
  const trunkColor = new THREE.Color('#7c654d');
  const frondDark = new THREE.Color('#407d37');
  const frondLight = new THREE.Color('#5ea142');

  const parts: ColoredPart[] = [];
  const trunk = new THREE.CylinderGeometry(0.32, 0.62, 10.5, lod === 0 ? 6 : 4);
  trunk.rotateZ(0.08);
  trunk.translate(0.4, 5.2, 0);
  parts.push({ geo: trunk, color: trunkColor });

  const frondCount = lod === 0 ? 6 : 4;
  for (let i = 0; i < frondCount; i++) {
    const angle = (i / frondCount) * Math.PI * 2;
    const frond = new THREE.ConeGeometry(1.15, 4.8, 4);
    frond.scale(1.0, 1.0, 0.26);
    frond.rotateX(Math.PI * 0.62);
    frond.translate(0, 0, 2.2);
    frond.rotateY(angle);
    frond.translate(0.85, 10.2, 0);
    parts.push({ geo: frond, color: i % 2 === 0 ? frondDark : frondLight });
  }

  return mergeColoredParts(parts);
}

const BIOME_TREE_TINTS: Record<BiomeId, [THREE.Color, THREE.Color, THREE.Color]> = {
  temperate: [new THREE.Color('#d8ead5'), new THREE.Color('#e3f0d5'), new THREE.Color('#d4ebd0')],
  boreal: [new THREE.Color('#bfd6cf'), new THREE.Color('#c5d4b6'), new THREE.Color('#b8ccb8')],
  tropical: [new THREE.Color('#d2f0c2'), new THREE.Color('#d9f7bd'), new THREE.Color('#e2f7c8')],
  desert: [new THREE.Color('#c8c49a'), new THREE.Color('#d6c696'), new THREE.Color('#d8dca6')],
};

interface SpeciesMeshes {
  lod0: THREE.InstancedMesh;
  lod1: THREE.InstancedMesh;
  material: THREE.MeshStandardMaterial;
}

/**
 * 100% Procedural Multi-LOD Instanced Foliage System.
 * - Renders 15,000 - 40,000+ stylized trees across 3 species in <= 6 draw calls
 * - 8x8 spatial bucket LOD + frustum partitioning (zero per-frame matrix rebuilds when stationary)
 * - GPU vertex-shader wind sway + CSM shadow casting on near LOD0 trees
 * - Supports interactive paint/erase brushes, Undo/Redo, terrain sculpting height sync, & binary export
 */
export class FoliageSystem {
  public readonly group = new THREE.Group();

  private readonly speciesMeshes: SpeciesMeshes[] = [];
  private readonly trees: TreeRecord[] = [];
  private readonly buckets: TreeRecord[][] = Array.from(
    { length: BUCKETS_PER_SIDE * BUCKETS_PER_SIDE },
    () => [],
  );
  private readonly bucketState = new Int8Array(BUCKETS_PER_SIDE * BUCKETS_PER_SIDE); // -1 culled, 0 lod0, 1 lod1
  private readonly bucketBoxes: THREE.Box3[] = [];

  private readonly windTimeUniform: THREE.IUniform<number> = { value: 0 };
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly scratchColor = new THREE.Color();

  private nextTreeId = 1;
  private biome: BiomeId = 'temperate';
  private dirtyInstances = true;
  private visibleTreeCount = 0;

  constructor(scene: THREE.Scene, csmController: CSMController) {
    this.group.name = 'ProceduralFoliageGroup';

    for (let bz = 0; bz < BUCKETS_PER_SIDE; bz++) {
      for (let bx = 0; bx < BUCKETS_PER_SIDE; bx++) {
        const minX = -MAP_HALF_SIZE_METERS + bx * BUCKET_SIZE;
        const minZ = -MAP_HALF_SIZE_METERS + bz * BUCKET_SIZE;
        this.bucketBoxes.push(
          new THREE.Box3(
            new THREE.Vector3(minX, -80, minZ),
            new THREE.Vector3(minX + BUCKET_SIZE, 540, minZ + BUCKET_SIZE),
          ),
        );
      }
    }
    this.bucketState.fill(-2);

    const builders: Array<(lod: 0 | 1) => THREE.BufferGeometry> = [
      createPineGeometry,
      createOakGeometry,
      createPalmGeometry,
    ];

    for (let s = 0; s < builders.length; s++) {
      const mat = this.createFoliageMaterial(s, csmController);
      const geo0 = builders[s]!(0);
      const geo1 = builders[s]!(1);

      const lod0 = new THREE.InstancedMesh(geo0, mat, MAX_TREES_PER_SPECIES);
      lod0.count = 0;
      lod0.castShadow = true;
      lod0.receiveShadow = true;
      lod0.frustumCulled = false;

      const lod1 = new THREE.InstancedMesh(geo1, mat, MAX_TREES_PER_SPECIES);
      lod1.count = 0;
      lod1.castShadow = false;
      lod1.receiveShadow = true;
      lod1.frustumCulled = false;

      this.group.add(lod0, lod1);
      this.speciesMeshes.push({ lod0, lod1, material: mat });
    }

    scene.add(this.group);
  }

  public getTreeCount(): number {
    return this.trees.length;
  }

  public getVisibleTreeCount(): number {
    return this.visibleTreeCount;
  }

  public setBiome(biome: BiomeId): void {
    this.biome = biome;
    const tints = BIOME_TREE_TINTS[biome];
    for (let s = 0; s < this.speciesMeshes.length; s++) {
      this.speciesMeshes[s]!.material.color.copy(tints[s]!);
    }
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public clear(): void {
    this.trees.length = 0;
    for (const b of this.buckets) b.length = 0;
    this.dirtyInstances = true;
  }

  /**
   * Deterministically scatters realistic biome forests across dry, forested, non-cliff terrain.
   */
  public scatterForMap(
    heightfield: Heightfield,
    resources: Uint8Array,
    resourceRes: number,
    seaLevel: number,
    biome: BiomeId,
    seed: string,
    targetCount = 16500,
  ): void {
    this.clear();
    this.setBiome(biome);

    const rng = createRng(`${seed}:foliage`);
    const attempts = targetCount * 5;
    const spacingCell = 14;
    const occupied = new Set<number>();

    const biomeDensity = biome === 'desert' ? 0.24 : biome === 'boreal' ? 1.05 : 1.0;
    const goal = Math.round(targetCount * biomeDensity);

    for (let i = 0; i < attempts && this.trees.length < goal; i++) {
      const x = (rng.nextFloat() * 2 - 1) * (MAP_HALF_SIZE_METERS - 24);
      const z = (rng.nextFloat() * 2 - 1) * (MAP_HALF_SIZE_METERS - 24);

      // Fast spatial hash spacing check (~14m minimum spacing)
      const cx = Math.floor((x + MAP_HALF_SIZE_METERS) / spacingCell);
      const cz = Math.floor((z + MAP_HALF_SIZE_METERS) / spacingCell);
      const cellKey = cz * 1024 + cx;
      if (occupied.has(cellKey)) continue;

      const u = (x + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
      const v = (z + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
      const rx = Math.min(resourceRes - 1, Math.max(0, Math.floor(u * (resourceRes - 1))));
      const rz = Math.min(resourceRes - 1, Math.max(0, Math.floor(v * (resourceRes - 1))));
      const forestMask = resources[(rz * resourceRes + rx) * 4 + 1]! / 255;

      const minMask = biome === 'desert' ? 0.42 : 0.22;
      if (forestMask < minMask || rng.nextFloat() > forestMask * 1.15) continue;

      const y = heightfield.sampleHeight(x, z);
      if (y < seaLevel + 2.5 || y > 230) continue;

      const slopeDeg = heightfield.sampleSlopeDeg(x, z);
      if (slopeDeg > 29) continue;

      // Choose species according to biome + elevation
      let species: TreeSpeciesId = 0;
      const roll = rng.nextFloat();
      if (biome === 'boreal') {
        species = roll < 0.86 ? 0 : 1;
      } else if (biome === 'tropical') {
        species = y < seaLevel + 24 && roll < 0.68 ? 2 : roll < 0.88 ? 1 : 0;
      } else if (biome === 'desert') {
        species = roll < 0.72 ? 2 : 1;
      } else {
        // Temperate: pines higher up, mixed oak/pine in valleys
        species = y > 95 ? (roll < 0.84 ? 0 : 1) : roll < 0.48 ? 1 : 0;
      }

      occupied.add(cellKey);
      this.addTreeInternal({
        id: this.nextTreeId++,
        x,
        y,
        z,
        scale: rng.nextRange(0.75, 1.38),
        yaw: rng.nextFloat() * Math.PI * 2,
        species,
        tint: rng.nextFloat(),
        submerged: false,
      });
    }

    this.dirtyInstances = true;
  }

  public addTrees(records: TreeRecord[]): void {
    for (const r of records) {
      this.addTreeInternal({ ...r });
    }
    this.dirtyInstances = true;
  }

  public removeTreesByIds(ids: Set<number>): TreeRecord[] {
    if (ids.size === 0) return [];
    const removed: TreeRecord[] = [];
    for (let i = this.trees.length - 1; i >= 0; i--) {
      const t = this.trees[i]!;
      if (ids.has(t.id)) {
        removed.push(t);
        this.trees.splice(i, 1);
      }
    }
    if (removed.length > 0) {
      this.rebuildBuckets();
      this.dirtyInstances = true;
    }
    return removed;
  }

  /**
   * Paints procedural trees within a world brush circle and returns newly added TreeRecords (for Undo).
   */
  public paintTreesInCircle(
    cx: number,
    cz: number,
    radius: number,
    strength: number,
    speciesChoice: TreeSpeciesId | 'auto',
    heightfield: Heightfield,
    seaLevel: number,
  ): TreeRecord[] {
    const added: TreeRecord[] = [];
    const areaFactor = Math.max(1, Math.round((radius * radius) / 2800 * strength));
    const attempts = Math.min(45, areaFactor * 2);

    for (let i = 0; i < attempts; i++) {
      if (this.trees.length >= MAX_TREES_PER_SPECIES * 2) break;
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius;
      const x = cx + Math.cos(angle) * r;
      const z = cz + Math.sin(angle) * r;

      if (Math.abs(x) >= MAP_HALF_SIZE_METERS - 10 || Math.abs(z) >= MAP_HALF_SIZE_METERS - 10) {
        continue;
      }

      const y = heightfield.sampleHeight(x, z);
      if (y < seaLevel + 1.2) continue;
      if (heightfield.sampleSlopeDeg(x, z) > 34) continue;

      // Avoid tight stacking inside local bucket
      const bucket = this.buckets[this.bucketIndex(x, z)]!;
      let tooClose = false;
      for (let j = 0; j < bucket.length; j++) {
        const other = bucket[j]!;
        const dx = other.x - x;
        const dz = other.z - z;
        if (dx * dx + dz * dz < 110) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      let species: TreeSpeciesId;
      if (speciesChoice !== 'auto') {
        species = speciesChoice;
      } else if (this.biome === 'tropical') {
        species = Math.random() < 0.55 ? 2 : 1;
      } else if (this.biome === 'boreal') {
        species = Math.random() < 0.85 ? 0 : 1;
      } else {
        species = Math.random() < 0.5 ? 0 : 1;
      }

      const rec: TreeRecord = {
        id: this.nextTreeId++,
        x,
        y,
        z,
        scale: 0.78 + Math.random() * 0.62,
        yaw: Math.random() * Math.PI * 2,
        species,
        tint: Math.random(),
        submerged: false,
      };
      this.addTreeInternal(rec);
      added.push(rec);
    }

    if (added.length > 0) {
      this.dirtyInstances = true;
    }
    return added;
  }

  /**
   * Erases all trees within a world circle and returns removed records (for Undo & road clearing).
   */
  public eraseTreesInCircle(cx: number, cz: number, radius: number): TreeRecord[] {
    const rSq = radius * radius;
    const ids = new Set<number>();

    const bx0 = Math.max(0, Math.floor((cx - radius + MAP_HALF_SIZE_METERS) / BUCKET_SIZE));
    const bx1 = Math.min(
      BUCKETS_PER_SIDE - 1,
      Math.floor((cx + radius + MAP_HALF_SIZE_METERS) / BUCKET_SIZE),
    );
    const bz0 = Math.max(0, Math.floor((cz - radius + MAP_HALF_SIZE_METERS) / BUCKET_SIZE));
    const bz1 = Math.min(
      BUCKETS_PER_SIDE - 1,
      Math.floor((cz + radius + MAP_HALF_SIZE_METERS) / BUCKET_SIZE),
    );

    for (let bz = bz0; bz <= bz1; bz++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const bucket = this.buckets[bz * BUCKETS_PER_SIDE + bx]!;
        for (let i = 0; i < bucket.length; i++) {
          const t = bucket[i]!;
          const dx = t.x - cx;
          const dz = t.z - cz;
          if (dx * dx + dz * dz <= rSq) {
            ids.add(t.id);
          }
        }
      }
    }

    return this.removeTreesByIds(ids);
  }

  /**
   * Re-snaps tree elevations to sculpted terrain inside a dirty world box and hides submerged trees.
   */
  public syncElevationsInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    heightfield: Heightfield,
    seaLevel: number,
  ): void {
    const bx0 = Math.max(0, Math.floor((minX + MAP_HALF_SIZE_METERS) / BUCKET_SIZE));
    const bx1 = Math.min(BUCKETS_PER_SIDE - 1, Math.floor((maxX + MAP_HALF_SIZE_METERS) / BUCKET_SIZE));
    const bz0 = Math.max(0, Math.floor((minZ + MAP_HALF_SIZE_METERS) / BUCKET_SIZE));
    const bz1 = Math.min(BUCKETS_PER_SIDE - 1, Math.floor((maxZ + MAP_HALF_SIZE_METERS) / BUCKET_SIZE));

    let changed = false;
    for (let bz = bz0; bz <= bz1; bz++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const bucket = this.buckets[bz * BUCKETS_PER_SIDE + bx]!;
        for (let i = 0; i < bucket.length; i++) {
          const t = bucket[i]!;
          if (t.x < minX || t.x > maxX || t.z < minZ || t.z > maxZ) continue;
          const h = heightfield.sampleHeight(t.x, t.z);
          t.y = h;
          t.submerged = h < seaLevel + 0.5;
          changed = true;
        }
      }
    }

    if (changed) {
      this.dirtyInstances = true;
    }
  }

  public syncAllElevations(heightfield: Heightfield, seaLevel: number): void {
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i]!;
      t.y = heightfield.sampleHeight(t.x, t.z);
      t.submerged = t.y < seaLevel + 0.5;
    }
    this.dirtyInstances = true;
  }

  /**
   * Compact 5-float-per-tree serialization [x, z, scale, yaw, species] for .csmap bundles.
   */
  public exportPackedTrees(): Float32Array {
    const out = new Float32Array(this.trees.length * 5);
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i]!;
      const o = i * 5;
      out[o] = t.x;
      out[o + 1] = t.z;
      out[o + 2] = t.scale;
      out[o + 3] = t.yaw;
      out[o + 4] = t.species;
    }
    return out;
  }

  public importPackedTrees(packed: Float32Array, heightfield: Heightfield, seaLevel: number): void {
    this.clear();
    const count = Math.floor(packed.length / 5);
    for (let i = 0; i < count; i++) {
      const o = i * 5;
      const x = packed[o]!;
      const z = packed[o + 1]!;
      const y = heightfield.sampleHeight(x, z);
      const rawSpecies = Math.round(packed[o + 4]!);
      const species: TreeSpeciesId = rawSpecies === 1 ? 1 : rawSpecies === 2 ? 2 : 0;
      this.addTreeInternal({
        id: this.nextTreeId++,
        x,
        y,
        z,
        scale: packed[o + 2]!,
        yaw: packed[o + 3]!,
        species,
        tint: ((i * 2654435761) >>> 0) / 4294967296,
        submerged: y < seaLevel + 0.5,
      });
    }
    this.dirtyInstances = true;
  }

  public update(camera: THREE.PerspectiveCamera, elapsedSec: number): void {
    this.windTimeUniform.value = elapsedSec;
    if (!this.group.visible) return;

    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camX = camera.position.x;
    const camZ = camera.position.z;
    let stateChanged = this.dirtyInstances;

    for (let i = 0; i < this.bucketBoxes.length; i++) {
      const box = this.bucketBoxes[i]!;
      let nextState: -1 | 0 | 1 = -1;
      if (this.frustum.intersectsBox(box)) {
        const cx = Math.max(box.min.x, Math.min(camX, box.max.x));
        const cz = Math.max(box.min.z, Math.min(camZ, box.max.z));
        const dist = Math.hypot(camX - cx, camZ - cz);
        if (dist < LOD0_MAX_DIST) {
          nextState = 0;
        } else if (dist < LOD1_MAX_DIST) {
          nextState = 1;
        }
      }
      if (this.bucketState[i] !== nextState) {
        this.bucketState[i] = nextState;
        stateChanged = true;
      }
    }

    if (stateChanged) {
      this.rebuildInstanceBuffers();
      this.dirtyInstances = false;
    }
  }

  private bucketIndex(x: number, z: number): number {
    const bx = Math.max(
      0,
      Math.min(BUCKETS_PER_SIDE - 1, Math.floor((x + MAP_HALF_SIZE_METERS) / BUCKET_SIZE)),
    );
    const bz = Math.max(
      0,
      Math.min(BUCKETS_PER_SIDE - 1, Math.floor((z + MAP_HALF_SIZE_METERS) / BUCKET_SIZE)),
    );
    return bz * BUCKETS_PER_SIDE + bx;
  }

  private addTreeInternal(rec: TreeRecord): void {
    this.trees.push(rec);
    this.buckets[this.bucketIndex(rec.x, rec.z)]!.push(rec);
  }

  private rebuildBuckets(): void {
    for (const b of this.buckets) b.length = 0;
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i]!;
      this.buckets[this.bucketIndex(t.x, t.z)]!.push(t);
    }
  }

  private rebuildInstanceBuffers(): void {
    const counts0 = [0, 0, 0];
    const counts1 = [0, 0, 0];

    for (let bi = 0; bi < this.buckets.length; bi++) {
      const state = this.bucketState[bi]!;
      if (state < 0) continue;

      const bucket = this.buckets[bi]!;
      for (let i = 0; i < bucket.length; i++) {
        const t = bucket[i]!;
        if (t.submerged) continue;

        const sp = t.species;
        const sm = this.speciesMeshes[sp]!;

        this.dummyPos.set(t.x, t.y - 0.35, t.z);
        this.dummyQuat.setFromAxisAngle(this.upAxis, t.yaw);
        this.dummyScale.setScalar(t.scale);
        this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);

        const shade = 0.82 + t.tint * 0.32;
        this.scratchColor.setRGB(shade, shade * (0.96 + t.tint * 0.08), shade * 0.94);

        if (state === 0) {
          const idx = counts0[sp]!;
          if (idx >= MAX_TREES_PER_SPECIES) continue;
          sm.lod0.setMatrixAt(idx, this.dummyMatrix);
          sm.lod0.setColorAt(idx, this.scratchColor);
          counts0[sp] = idx + 1;
        } else {
          const idx = counts1[sp]!;
          if (idx >= MAX_TREES_PER_SPECIES) continue;
          sm.lod1.setMatrixAt(idx, this.dummyMatrix);
          sm.lod1.setColorAt(idx, this.scratchColor);
          counts1[sp] = idx + 1;
        }
      }
    }

    let totalVis = 0;
    for (let s = 0; s < this.speciesMeshes.length; s++) {
      const sm = this.speciesMeshes[s]!;
      sm.lod0.count = counts0[s]!;
      sm.lod1.count = counts1[s]!;
      sm.lod0.instanceMatrix.needsUpdate = true;
      sm.lod1.instanceMatrix.needsUpdate = true;
      if (sm.lod0.instanceColor) sm.lod0.instanceColor.needsUpdate = true;
      if (sm.lod1.instanceColor) sm.lod1.instanceColor.needsUpdate = true;
      totalVis += counts0[s]! + counts1[s]!;
    }
    this.visibleTreeCount = totalVis;
  }

  private createFoliageMaterial(
    speciesIndex: number,
    csmController: CSMController,
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: BIOME_TREE_TINTS.temperate[speciesIndex]!.clone(),
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.02,
      flatShading: true,
    });

    const csmCompile = csmController.setupMaterial(mat);
    mat.customProgramCacheKey = () => `foliage-wind-csm-v1-s${speciesIndex}`;

    mat.onBeforeCompile = (shader, renderer) => {
      csmCompile.call(mat, shader, renderer);
      shader.uniforms['uWindTime'] = this.windTimeUniform;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uWindTime;
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vec3 transformed = vec3(position);
          #ifdef USE_INSTANCING
            vec2 treeOriginXZ = instanceMatrix[3].xz;
            float swayWeight = smoothstep(1.8, 11.0, position.y);
            float phase = dot(treeOriginXZ, vec2(0.035, 0.028)) + uWindTime * 1.45;
            transformed.x += sin(phase) * 0.24 * swayWeight;
            transformed.z += cos(phase * 0.85) * 0.18 * swayWeight;
          #endif
          `,
        );
    };

    return mat;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    for (const sm of this.speciesMeshes) {
      sm.lod0.geometry.dispose();
      sm.lod1.geometry.dispose();
      sm.material.dispose();
    }
    this.speciesMeshes.length = 0;
  }
}
