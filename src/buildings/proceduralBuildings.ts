import * as THREE from 'three';
import { CELL_SIZE_METERS } from '../core/constants';
import { hash2D, hashSeed } from '../core/prng';
import type { Heightfield } from '../map/heightfield';
import type { BuildingLot } from '../zoning/lotPacker';
import type { ZoneGrid } from '../zoning/zoneGrid';
import { ZONE_TYPES, type ZoneTypeId } from '../zoning/zoneTypes';

interface FacadeAccumulator {
  positions: number[];
  normals: number[];
  colors: number[];
  tileUvs: number[];
  /** (tileIndex, buildingSeed, zoneIndex, baseGroundY) */
  meta: number[];
  indices: number[];
}

interface RoofAccumulator {
  positions: number[];
  normals: number[];
  colors: number[];
  /** (zoneIndex, baseGroundY) */
  meta: number[];
  indices: number[];
}

interface BeaconAccumulator {
  positions: number[];
  colors: number[];
  indices: number[];
}

const ZONE_SHADER_INDEX: Record<ZoneTypeId, number> = {
  none: 0,
  'res-low': 1,
  'res-high': 2,
  'com-low': 3,
  'com-high': 4,
  industrial: 5,
  office: 6,
};

const RES_LOW_TINTS = ['#f0e6d6', '#e6d8c3', '#dce4e8', '#e8d4c8', '#d9e3d5', '#ebe2c9'];
const ROOF_PITCH_COLORS = ['#7c4635', '#525b66', '#694a3c', '#424b54', '#8b5742'];
const FLAT_ROOF_COLORS = ['#646b73', '#565d65', '#707780', '#4d545c'];
const TOWER_TINTS = ['#dce9f5', '#e4ecf2', '#d2dfeb', '#e8e2d8', '#cfd8e3', '#e0d6cb'];

function createFacadeAcc(): FacadeAccumulator {
  return { positions: [], normals: [], colors: [], tileUvs: [], meta: [], indices: [] };
}

function createRoofAcc(): RoofAccumulator {
  return { positions: [], normals: [], colors: [], meta: [], indices: [] };
}

function createBeaconAcc(): BeaconAccumulator {
  return { positions: [], colors: [], indices: [] };
}

interface Transform2D {
  cx: number;
  cz: number;
  tanX: number;
  tanZ: number;
  outX: number;
  outZ: number;
}

function toWorldXZ(tr: Transform2D, lx: number, lz: number): [number, number] {
  return [tr.cx + tr.tanX * lx + tr.outX * lz, tr.cz + tr.tanZ * lx + tr.outZ * lz];
}

function toWorldNormalXZ(tr: Transform2D, nx: number, nz: number): [number, number] {
  return [tr.tanX * nx + tr.outX * nz, tr.tanZ * nx + tr.outZ * nz];
}

/**
 * Appends an extruded vertical polygon prism with continuous world-scaled facade UVs
 * (12m horizontal repeat, 24m vertical repeat) plus a flat roof cap.
 */
function appendExtrudedVolume(
  facadeAcc: FacadeAccumulator,
  roofAcc: RoofAccumulator,
  tr: Transform2D,
  polygonLocalXZ: ReadonlyArray<readonly [number, number]>, // ordered CCW in (lx, lz) -> outward normals!
  yBottom: number,
  yTop: number,
  baseGroundY: number,
  tileIndex: number,
  buildingSeed: number,
  zoneIdx: number,
  wallTint: THREE.Color,
  roofColor: THREE.Color,
  addRoofCap = true,
): void {
  const height = yTop - yBottom;
  if (height <= 0.1 || polygonLocalXZ.length < 3) return;

  // Verify local polygon signed area so outward wall normals always point outward in Y-up!
  let area2 = 0;
  for (let i = 0; i < polygonLocalXZ.length; i++) {
    const a = polygonLocalXZ[i]!;
    const b = polygonLocalXZ[(i + 1) % polygonLocalXZ.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const poly = area2 < 0 ? [...polygonLocalXZ].reverse() : polygonLocalXZ;

  // World-space orientation check (det([tan, out])) in case side == -1 flipped basis handedness
  const basisDet = tr.tanX * tr.outZ - tr.tanZ * tr.outX;
  const worldPoly = poly.map(([lx, lz]) => toWorldXZ(tr, lx, lz));
  const orderedWorld = basisDet < 0 ? [...worldPoly].reverse() : worldPoly;

  // 1. Extrude side facade walls
  const vRepeat = height / 24;
  for (let i = 0; i < orderedWorld.length; i++) {
    const p0 = orderedWorld[i]!;
    const p1 = orderedWorld[(i + 1) % orderedWorld.length]!;
    const ex = p1[0] - p0[0];
    const ez = p1[1] - p0[1];
    const edgeLen = Math.hypot(ex, ez);
    if (edgeLen < 0.05) continue;

    // Outward normal for CW-in-XZ (positive signed area in X-Z) is (ez, 0, -ex) normalized
    // Let's verify: edge (1, 0) along +X on bottom edge z=-1 -> outward is (0, 0, -1) = (ez=0, -ex=-1)!
    const nx = ez / edgeLen;
    const nz = -ex / edgeLen;
    const uRepeat = edgeLen / 12;

    const base = facadeAcc.positions.length / 3;
    facadeAcc.positions.push(
      p0[0], yBottom, p0[1],
      p1[0], yBottom, p1[1],
      p1[0], yTop, p1[1],
      p0[0], yTop, p0[1],
    );
    for (let k = 0; k < 4; k++) {
      facadeAcc.normals.push(nx, 0, nz);
      facadeAcc.colors.push(wallTint.r, wallTint.g, wallTint.b);
      facadeAcc.meta.push(tileIndex, buildingSeed, zoneIdx, baseGroundY);
    }
    facadeAcc.tileUvs.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
    // Outward-facing CCW triangle check: (p1 - p0) x (up) = (ex, 0, ez) x (0, 1, 0) = (-ez, 0, ex) -> flip to (0, 3, 2), (0, 2, 1)!
    // Wait: check (p0Top - p0Bot) x (p1Bot - p0Bot) = (0, h, 0) x (ex, 0, ez) = (h*ez, 0, -h*ex) = +OUTWARD!
    facadeAcc.indices.push(base, base + 3, base + 2, base, base + 2, base + 1);
  }

  // 2. Flat roof cap (fan from polygon centroid, +Y normal)
  if (addRoofCap) {
    let sumX = 0;
    let sumZ = 0;
    for (const p of orderedWorld) {
      sumX += p[0];
      sumZ += p[1];
    }
    const rcx = sumX / orderedWorld.length;
    const rcz = sumZ / orderedWorld.length;

    const centerIdx = roofAcc.positions.length / 3;
    roofAcc.positions.push(rcx, yTop, rcz);
    roofAcc.normals.push(0, 1, 0);
    roofAcc.colors.push(roofColor.r, roofColor.g, roofColor.b);
    roofAcc.meta.push(zoneIdx, baseGroundY);

    const ringBase = roofAcc.positions.length / 3;
    for (const p of orderedWorld) {
      roofAcc.positions.push(p[0], yTop, p[1]);
      roofAcc.normals.push(0, 1, 0);
      roofAcc.colors.push(roofColor.r, roofColor.g, roofColor.b);
      roofAcc.meta.push(zoneIdx, baseGroundY);
    }

    // orderedWorld has clockwise order viewed from +Y -> (center, next, curr) gives +Y normal
    for (let i = 0; i < orderedWorld.length; i++) {
      const curr = ringBase + i;
      const next = ringBase + ((i + 1) % orderedWorld.length);
      roofAcc.indices.push(centerIdx, next, curr);
    }
  }
}

/**
 * Appends a solid vertex-colored oriented box into the roof/trim accumulator
 * (used for foundations, awnings, rooftop HVACs, spires, parapets, and industrial silos).
 */
function appendRoofBox(
  roofAcc: RoofAccumulator,
  tr: Transform2D,
  lx: number,
  lz: number,
  w: number,
  d: number,
  yBottom: number,
  yTop: number,
  baseGroundY: number,
  zoneIdx: number,
  color: THREE.Color,
): void {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const localCorners: ReadonlyArray<readonly [number, number]> = [
    [lx - hw, lz - hd],
    [lx + hw, lz - hd],
    [lx + hw, lz + hd],
    [lx - hw, lz + hd],
  ];

  const basisDet = tr.tanX * tr.outZ - tr.tanZ * tr.outX;
  const worldPoly = localCorners.map(([x, z]) => toWorldXZ(tr, x, z));
  const ordered = basisDet < 0 ? [...worldPoly].reverse() : worldPoly;

  // 4 side walls
  for (let i = 0; i < 4; i++) {
    const p0 = ordered[i]!;
    const p1 = ordered[(i + 1) % 4]!;
    const ex = p1[0] - p0[0];
    const ez = p1[1] - p0[1];
    const len = Math.hypot(ex, ez) || 1;
    const nx = ez / len;
    const nz = -ex / len;

    const base = roofAcc.positions.length / 3;
    roofAcc.positions.push(
      p0[0], yBottom, p0[1],
      p1[0], yBottom, p1[1],
      p1[0], yTop, p1[1],
      p0[0], yTop, p0[1],
    );
    for (let k = 0; k < 4; k++) {
      roofAcc.normals.push(nx, 0, nz);
      roofAcc.colors.push(color.r, color.g, color.b);
      roofAcc.meta.push(zoneIdx, baseGroundY);
    }
    roofAcc.indices.push(base, base + 3, base + 2, base, base + 2, base + 1);
  }

  // Top face (+Y)
  const tBase = roofAcc.positions.length / 3;
  for (const p of ordered) {
    roofAcc.positions.push(p[0], yTop, p[1]);
    roofAcc.normals.push(0, 1, 0);
    roofAcc.colors.push(color.r, color.g, color.b);
    roofAcc.meta.push(zoneIdx, baseGroundY);
  }
  roofAcc.indices.push(tBase, tBase + 2, tBase + 1, tBase, tBase + 3, tBase + 2);
}

/**
 * Appends a hipped/pitched residential roof pyramid/ridge on top of a house volume.
 */
function appendPitchedRoof(
  roofAcc: RoofAccumulator,
  tr: Transform2D,
  lx: number,
  lz: number,
  w: number,
  d: number,
  yEave: number,
  ridgeHeight: number,
  baseGroundY: number,
  zoneIdx: number,
  color: THREE.Color,
): void {
  const hw = w * 0.5 + 0.45; // subtle roof overhang
  const hd = d * 0.5 + 0.45;
  const ridgeHalf = Math.max(0.5, hw * 0.52);

  const c0 = toWorldXZ(tr, lx - hw, lz - hd);
  const c1 = toWorldXZ(tr, lx + hw, lz - hd);
  const c2 = toWorldXZ(tr, lx + hw, lz + hd);
  const c3 = toWorldXZ(tr, lx - hw, lz + hd);
  const r0 = toWorldXZ(tr, lx - ridgeHalf, lz);
  const r1 = toWorldXZ(tr, lx + ridgeHalf, lz);

  const yPeak = yEave + ridgeHeight;

  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    // Ensure upward-facing normal (+Y)
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const flip = ny < 0;
    if (flip) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    const base = roofAcc.positions.length / 3;
    if (flip) {
      roofAcc.positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    } else {
      roofAcc.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    }
    for (let k = 0; k < 3; k++) {
      roofAcc.normals.push(nx, ny, nz);
      roofAcc.colors.push(color.r, color.g, color.b);
      roofAcc.meta.push(zoneIdx, baseGroundY);
    }
    roofAcc.indices.push(base, base + 1, base + 2);
  };

  const p0: [number, number, number] = [c0[0], yEave, c0[1]];
  const p1: [number, number, number] = [c1[0], yEave, c1[1]];
  const p2: [number, number, number] = [c2[0], yEave, c2[1]];
  const p3: [number, number, number] = [c3[0], yEave, c3[1]];
  const pr0: [number, number, number] = [r0[0], yPeak, r0[1]];
  const pr1: [number, number, number] = [r1[0], yPeak, r1[1]];

  // Front & back slopes
  pushTri(p0, p1, pr1);
  pushTri(p0, pr1, pr0);
  pushTri(p2, p3, pr0);
  pushTri(p2, pr0, pr1);
  // Hip gable ends
  pushTri(p1, p2, pr1);
  pushTri(p3, p0, pr0);
}

function appendBeaconBox(
  acc: BeaconAccumulator,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: THREE.Color,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const base = acc.positions.length / 3;
  const verts: Array<[number, number, number]> = [
    [x - hx, y - hy, z - hz],
    [x + hx, y - hy, z - hz],
    [x + hx, y + hy, z - hz],
    [x - hx, y + hy, z - hz],
    [x - hx, y - hy, z + hz],
    [x + hx, y - hy, z + hz],
    [x + hx, y + hy, z + hz],
    [x - hx, y + hy, z + hz],
  ];
  for (const v of verts) {
    acc.positions.push(v[0], v[1], v[2]);
    acc.colors.push(color.r, color.g, color.b);
  }
  const faces = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
    3, 7, 6, 3, 6, 2,
    0, 1, 5, 0, 5, 4,
  ];
  for (const f of faces) acc.indices.push(base + f);
}

function rectPoly(lx: number, lz: number, w: number, d: number): Array<[number, number]> {
  const hw = w * 0.5;
  const hd = d * 0.5;
  return [
    [lx - hw, lz - hd],
    [lx + hw, lz - hd],
    [lx + hw, lz + hd],
    [lx - hw, lz + hd],
  ];
}

function chamferRectPoly(
  lx: number,
  lz: number,
  w: number,
  d: number,
  chamfer: number,
): Array<[number, number]> {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const c = Math.min(chamfer, hw * 0.4, hd * 0.4);
  return [
    [lx - hw + c, lz - hd],
    [lx + hw - c, lz - hd],
    [lx + hw, lz - hd + c],
    [lx + hw, lz + hd - c],
    [lx + hw - c, lz + hd],
    [lx - hw + c, lz + hd],
    [lx - hw, lz + hd - c],
    [lx - hw, lz - hd + c],
  ];
}

export interface BuiltCityGeometry {
  facades: THREE.BufferGeometry | null;
  roofsAndTrims: THREE.BufferGeometry | null;
  beacons: THREE.BufferGeometry | null;
  buildingCount: number;
  estimatedPopulation: number;
}

/**
 * Compiles all packed BuildingLots into 3 draw-call-minimized geometries:
 * 1) Textured architectural facades (curtain glass, bronze, limestone, brick, concrete, cladding)
 * 2) Pitched roofs, retaining foundations, setbacks, rooftop HVACs, spires, and industrial silos
 * 3) HDR glowing crown strips & aviation beacons for tall downtown skyscrapers
 */
export function buildProceduralCityGeometry(
  lots: BuildingLot[],
  worldSeed: string,
): BuiltCityGeometry {
  const facadeAcc = createFacadeAcc();
  const roofAcc = createRoofAcc();
  const beaconAcc = createBeaconAcc();

  const seedNum = hashSeed(worldSeed);
  const concretePlinthCol = new THREE.Color('#7c828a');
  const hvacCol = new THREE.Color('#959ea8');
  const spireCol = new THREE.Color('#cbd5e1');
  const warmBeacon = new THREE.Color('#ff5a52');
  const cyanCrown = new THREE.Color('#7ee8ff');
  const goldCrown = new THREE.Color('#ffd98a');

  let estimatedPopulation = 0;

  for (let i = 0; i < lots.length; i++) {
    const lot = lots[i]!;
    const r1 = hash2D(Math.round(lot.x), Math.round(lot.z), seedNum + 11);
    const r2 = hash2D(Math.round(lot.x), Math.round(lot.z), seedNum + 37);
    const r3 = hash2D(Math.round(lot.x), Math.round(lot.z), seedNum + 79);

    const tr: Transform2D = {
      cx: lot.x,
      cz: lot.z,
      tanX: lot.tanX,
      tanZ: lot.tanZ,
      outX: lot.outX,
      outZ: lot.outZ,
    };

    const zoneIdx = ZONE_SHADER_INDEX[lot.zoneType];
    const baseY = lot.y;
    const h = lot.heightMeters;
    const w = Math.max(5.2, lot.widthMeters - 2.4);
    const d = Math.max(5.2, lot.depthMeters - 2.4);

    // Retaining plinth foundation so hillside buildings sit anchored solidly into terrain
    appendRoofBox(
      roofAcc,
      tr,
      0,
      0,
      w + 0.8,
      d + 0.8,
      baseY - 6.5,
      baseY + 0.35,
      baseY,
      zoneIdx,
      concretePlinthCol,
    );

    if (lot.zoneType === 'res-low') {
      // Suburban detached house with yard setback, pitched roof, and occasional garage wing
      estimatedPopulation += Math.round(4 + lot.widthCells * 2);
      const houseW = Math.min(w * 0.78, 12.5);
      const houseD = Math.min(d * 0.68, 11.5);
      const eaveH = Math.max(3.8, h * 0.68);
      const wallCol = new THREE.Color(RES_LOW_TINTS[Math.floor(r1 * RES_LOW_TINTS.length)]!);
      const roofCol = new THREE.Color(
        ROOF_PITCH_COLORS[Math.floor(r2 * ROOF_PITCH_COLORS.length)]!,
      );

      appendExtrudedVolume(
        facadeAcc,
        roofAcc,
        tr,
        rectPoly(0, -d * 0.06, houseW, houseD),
        baseY + 0.3,
        baseY + eaveH,
        baseY,
        5, // suburban facade tile
        lot.seed,
        zoneIdx,
        wallCol,
        roofCol,
        false,
      );
      appendPitchedRoof(
        roofAcc,
        tr,
        0,
        -d * 0.06,
        houseW,
        houseD,
        baseY + eaveH,
        Math.max(2.2, h * 0.34),
        baseY,
        zoneIdx,
        roofCol,
      );
    } else if (lot.zoneType === 'com-low') {
      // Streetfront retail storefront with awning + rooftop HVAC
      estimatedPopulation += Math.round(8 + lot.widthCells * 3);
      const wallCol = new THREE.Color(RES_LOW_TINTS[Math.floor(r1 * RES_LOW_TINTS.length)]!);
      const flatRoof = new THREE.Color(FLAT_ROOF_COLORS[Math.floor(r2 * FLAT_ROOF_COLORS.length)]!);
      const retailD = d * 0.82;

      appendExtrudedVolume(
        facadeAcc,
        roofAcc,
        tr,
        rectPoly(0, -d * 0.06, w * 0.94, retailD),
        baseY + 0.3,
        baseY + h,
        baseY,
        6, // commercial retail tile
        lot.seed,
        zoneIdx,
        wallCol,
        flatRoof,
      );
      // Front entrance canopy awning facing the street (-out direction)
      appendRoofBox(
        roofAcc,
        tr,
        0,
        -d * 0.06 - retailD * 0.5 - 0.85,
        w * 0.86,
        1.9,
        baseY + 3.4,
        baseY + 4.0,
        baseY,
        zoneIdx,
        new THREE.Color(r3 < 0.5 ? '#2f5f8a' : '#8a3e36'),
      );
      // Rooftop HVAC unit
      appendRoofBox(
        roofAcc,
        tr,
        w * 0.15,
        0,
        3.2,
        2.6,
        baseY + h,
        baseY + h + 1.5,
        baseY,
        zoneIdx,
        hvacCol,
      );
    } else if (lot.zoneType === 'industrial') {
      // Industrial warehouse bay + smokestack or cylindrical concrete silo
      estimatedPopulation += Math.round(6 + lot.widthCells * 3);
      const wallCol = new THREE.Color(r1 < 0.5 ? '#cbd2d9' : '#c7c1b6');
      const roofCol = new THREE.Color('#5a626b');

      appendExtrudedVolume(
        facadeAcc,
        roofAcc,
        tr,
        rectPoly(0, 0, w * 0.92, d * 0.86),
        baseY + 0.3,
        baseY + h * 0.72,
        baseY,
        7, // industrial cladding
        lot.seed,
        zoneIdx,
        wallCol,
        roofCol,
      );
      // Clerestory monitor ridge
      appendRoofBox(
        roofAcc,
        tr,
        0,
        0,
        w * 0.65,
        d * 0.34,
        baseY + h * 0.72,
        baseY + h * 0.95,
        baseY,
        zoneIdx,
        new THREE.Color('#6f7780'),
      );
      // Smokestack or storage silo tower on corner
      if (r2 > 0.35) {
        appendRoofBox(
          roofAcc,
          tr,
          w * 0.3,
          d * 0.22,
          2.8,
          2.8,
          baseY + 0.3,
          baseY + h * 1.45,
          baseY,
          zoneIdx,
          new THREE.Color('#8e8982'),
        );
      }
    } else if (lot.zoneType === 'res-high') {
      // High-density residential apartment tower (modern concrete or brick) with podium & penthouse
      estimatedPopulation += Math.round((w * d * h) / 260);
      const tile = r1 < 0.58 ? 3 : 4;
      const wallCol = new THREE.Color(TOWER_TINTS[Math.floor(r2 * TOWER_TINTS.length)]!);
      const roofCol = new THREE.Color(FLAT_ROOF_COLORS[Math.floor(r3 * FLAT_ROOF_COLORS.length)]!);
      const podiumH = Math.min(10, h * 0.22);

      // Street podium
      appendExtrudedVolume(
        facadeAcc,
        roofAcc,
        tr,
        rectPoly(0, 0, w * 0.95, d * 0.92),
        baseY + 0.3,
        baseY + podiumH,
        baseY,
        tile,
        lot.seed,
        zoneIdx,
        wallCol,
        roofCol,
      );
      // Main residential shaft (slightly recessed for balcony terrace)
      const shaftW = w * 0.82;
      const shaftD = d * 0.78;
      appendExtrudedVolume(
        facadeAcc,
        roofAcc,
        tr,
        rectPoly(0, 0, shaftW, shaftD),
        baseY + podiumH,
        baseY + h,
        baseY,
        tile,
        lot.seed,
        zoneIdx,
        wallCol,
        roofCol,
      );
      // Rooftop mechanical penthouse
      appendRoofBox(
        roofAcc,
        tr,
        0,
        0,
        shaftW * 0.52,
        shaftD * 0.48,
        baseY + h,
        baseY + h + 3.6,
        baseY,
        zoneIdx,
        hvacCol,
      );
    } else {
      // High-Density Commercial & Office Skyline Towers!
      estimatedPopulation += Math.round((w * d * h) / 210);
      const tile =
        lot.zoneType === 'office'
          ? r1 < 0.45
            ? 0
            : r1 < 0.78
              ? 1
              : 2
          : r1 < 0.35
            ? 0
            : r1 < 0.68
              ? 2
              : 1;
      const wallCol = new THREE.Color(TOWER_TINTS[Math.floor(r2 * TOWER_TINTS.length)]!);
      const roofCol = new THREE.Color(FLAT_ROOF_COLORS[Math.floor(r3 * FLAT_ROOF_COLORS.length)]!);

      const podiumH = Math.min(16, Math.max(8, h * 0.14));
      const archetype = Math.floor(r3 * 3); // 0 = Setback Art-Deco, 1 = Chamfered Glass Prism, 2 = Twin/Stepped Modern

      // Wide retail/lobby podium
      appendExtrudedVolume(
        facadeAcc,
        roofAcc,
        tr,
        rectPoly(0, 0, w * 0.96, d * 0.94),
        baseY + 0.3,
        baseY + podiumH,
        baseY,
        tile,
        lot.seed,
        zoneIdx,
        wallCol,
        roofCol,
      );

      let crownTopY = baseY + h;

      if (archetype === 0) {
        // Classic 3-tier wedding-cake setback skyscraper
        const midTop = baseY + h * 0.68;
        const upperTop = baseY + h;
        appendExtrudedVolume(
          facadeAcc,
          roofAcc,
          tr,
          rectPoly(0, 0, w * 0.84, d * 0.82),
          baseY + podiumH,
          midTop,
          baseY,
          tile,
          lot.seed,
          zoneIdx,
          wallCol,
          roofCol,
        );
        appendExtrudedVolume(
          facadeAcc,
          roofAcc,
          tr,
          rectPoly(0, 0, w * 0.62, d * 0.62),
          midTop,
          upperTop,
          baseY,
          tile,
          lot.seed,
          zoneIdx,
          wallCol,
          roofCol,
        );
        // Mechanical crown cap
        appendRoofBox(
          roofAcc,
          tr,
          0,
          0,
          w * 0.38,
          d * 0.38,
          upperTop,
          upperTop + Math.min(8, h * 0.06),
          baseY,
          zoneIdx,
          hvacCol,
        );
        crownTopY = upperTop + Math.min(8, h * 0.06);
      } else if (archetype === 1) {
        // Sleek chamfered 8-sided glass skyscraper catching sunset glints
        const poly = chamferRectPoly(0, 0, w * 0.84, d * 0.84, Math.min(w, d) * 0.18);
        const upperSplit = baseY + h * 0.84;
        appendExtrudedVolume(
          facadeAcc,
          roofAcc,
          tr,
          poly,
          baseY + podiumH,
          upperSplit,
          baseY,
          tile,
          lot.seed,
          zoneIdx,
          wallCol,
          roofCol,
        );
        const crownPoly = chamferRectPoly(0, 0, w * 0.64, d * 0.64, Math.min(w, d) * 0.14);
        appendExtrudedVolume(
          facadeAcc,
          roofAcc,
          tr,
          crownPoly,
          upperSplit,
          baseY + h,
          baseY,
          tile,
          lot.seed,
          zoneIdx,
          wallCol,
          roofCol,
        );
        crownTopY = baseY + h;
      } else {
        // Asymmetrical stepped twin-mass modernist tower
        const tallH = baseY + h;
        const wingH = baseY + h * (0.62 + r1 * 0.22);
        appendExtrudedVolume(
          facadeAcc,
          roofAcc,
          tr,
          rectPoly(-w * 0.12, 0, w * 0.66, d * 0.78),
          baseY + podiumH,
          tallH,
          baseY,
          tile,
          lot.seed,
          zoneIdx,
          wallCol,
          roofCol,
        );
        appendExtrudedVolume(
          facadeAcc,
          roofAcc,
          tr,
          rectPoly(w * 0.22, d * 0.06, w * 0.42, d * 0.66),
          baseY + podiumH,
          wingH,
          baseY,
          tile,
          lot.seed,
          zoneIdx,
          wallCol,
          roofCol,
        );
        crownTopY = tallH;
      }

      // Tall hero towers (> 105m) receive architectural antenna spires & HDR glowing crown beacons!
      if (h > 105) {
        const spireH = Math.min(34, h * 0.18);
        appendRoofBox(
          roofAcc,
          tr,
          0,
          0,
          1.1,
          1.1,
          crownTopY,
          crownTopY + spireH,
          baseY,
          zoneIdx,
          spireCol,
        );
        // Subtle glowing crown light bar + red aviation beacon tip
        const [bx, bz] = toWorldXZ(tr, 0, 0);
        appendBeaconBox(beaconAcc, bx, crownTopY + spireH + 0.6, bz, 1.5, 1.5, 1.5, warmBeacon);
        const crownGlow = r2 < 0.5 ? cyanCrown : goldCrown;
        appendBeaconBox(
          beaconAcc,
          bx,
          crownTopY - 0.6,
          bz,
          Math.min(w * 0.55, 12),
          1.1,
          Math.min(d * 0.55, 12),
          crownGlow,
        );
      }
    }
  }

  let facades: THREE.BufferGeometry | null = null;
  if (facadeAcc.indices.length > 0) {
    facades = new THREE.BufferGeometry();
    facades.setAttribute('position', new THREE.Float32BufferAttribute(facadeAcc.positions, 3));
    facades.setAttribute('normal', new THREE.Float32BufferAttribute(facadeAcc.normals, 3));
    facades.setAttribute('color', new THREE.Float32BufferAttribute(facadeAcc.colors, 3));
    facades.setAttribute('aTileUv', new THREE.Float32BufferAttribute(facadeAcc.tileUvs, 2));
    facades.setAttribute('aBuildingMeta', new THREE.Float32BufferAttribute(facadeAcc.meta, 4));
    facades.setIndex(facadeAcc.indices);
  }

  let roofsAndTrims: THREE.BufferGeometry | null = null;
  if (roofAcc.indices.length > 0) {
    roofsAndTrims = new THREE.BufferGeometry();
    roofsAndTrims.setAttribute('position', new THREE.Float32BufferAttribute(roofAcc.positions, 3));
    roofsAndTrims.setAttribute('normal', new THREE.Float32BufferAttribute(roofAcc.normals, 3));
    roofsAndTrims.setAttribute('color', new THREE.Float32BufferAttribute(roofAcc.colors, 3));
    roofsAndTrims.setAttribute('aRoofMeta', new THREE.Float32BufferAttribute(roofAcc.meta, 2));
    roofsAndTrims.setIndex(roofAcc.indices);
  }

  let beacons: THREE.BufferGeometry | null = null;
  if (beaconAcc.indices.length > 0) {
    beacons = new THREE.BufferGeometry();
    beacons.setAttribute('position', new THREE.Float32BufferAttribute(beaconAcc.positions, 3));
    beacons.setAttribute('color', new THREE.Float32BufferAttribute(beaconAcc.colors, 3));
    beacons.setIndex(beaconAcc.indices);
  }

  return {
    facades,
    roofsAndTrims,
    beacons,
    buildingCount: lots.length,
    estimatedPopulation,
  };
}

/**
 * Builds the terrain-draped translucent 8m×8m Cities: Skylines roadside zoning overlay mesh.
 */
export function buildZoneGridOverlayGeometry(
  zoneGrid: ZoneGrid,
  heightfield: Heightfield,
  seaLevel: number,
): THREE.BufferGeometry | null {
  const cells = zoneGrid.getAllCells();
  if (cells.length === 0) return null;

  const positions: number[] = [];
  const colors: number[] = [];
  const alphas: number[] = [];
  const indices: number[] = [];

  const half = CELL_SIZE_METERS * 0.45; // crisp 0.8m gap between 8m cells

  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!;
    const spec = ZONE_TYPES[c.zoneType];
    const [r, g, b] = spec.rgb;
    const alpha = c.zoneType === 'none' ? 0.24 : 0.62;

    const tr: Transform2D = {
      cx: c.x,
      cz: c.z,
      tanX: c.tanX,
      tanZ: c.tanZ,
      outX: c.outX,
      outZ: c.outZ,
    };
    const basisDet = tr.tanX * tr.outZ - tr.tanZ * tr.outX;
    const corners: Array<[number, number]> = [
      toWorldXZ(tr, -half, -half),
      toWorldXZ(tr, half, -half),
      toWorldXZ(tr, half, half),
      toWorldXZ(tr, -half, half),
    ];
    const ordered = basisDet < 0 ? [...corners].reverse() : corners;

    const base = positions.length / 3;
    for (const [wx, wz] of ordered) {
      const wy = Math.max(heightfield.sampleHeight(wx, wz), seaLevel) + 0.42;
      positions.push(wx, wy, wz);
      colors.push(r, g, b);
      alphas.push(alpha);
    }

    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alphas, 1));
  geo.setIndex(indices);
  return geo;
}

export { toWorldNormalXZ };
