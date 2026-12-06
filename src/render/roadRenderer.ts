import * as THREE from 'three';
import type { Heightfield } from '../map/heightfield';
import type { CubicBezier2D, Vec2 } from '../network/bezier';
import type { RoadGraph } from '../network/roadGraph';
import {
  buildRoadGhostGeometry,
  buildRoadNetworkGeometry,
  type StreetlightPlacement,
} from '../network/roadMeshBuilder';
import { ROAD_TYPES, type RoadElevationMode, type RoadTypeId } from '../network/roadTypes';
import type { GuideLine2D } from '../network/snapping';
import type { CSMController } from './csmController';

const MAX_STREETLIGHTS = 6000;

/**
 * Generates crisp procedural canvas textures for every road/rail archetype (asphalt grain,
 * sidewalks, curbs, lane markings, planted medians, railway ties & steel rails).
 */
function createRoadTexture(typeId: RoadTypeId, maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const spec = ROAD_TYPES[typeId];

  // Fill asphalt / gravel base
  ctx.fillStyle = typeId === 'rail-2' ? '#5e5a54' : typeId === 'highway-3' ? '#363b42' : '#3d434b';
  ctx.fillRect(0, 0, w, h);

  // Subtle procedural aggregate speckle
  for (let i = 0; i < 6500; i++) {
    const px = ((i * 73856093) >>> 0) % w;
    const py = ((i * 19349663) >>> 0) % h;
    const v = 45 + (((i * 83492791) >>> 0) % 28);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.35)`;
    ctx.fillRect(px, py, 2, 2);
  }

  const swFrac = spec.sidewalkWidth / spec.totalWidth;
  const swPx = Math.round(w * swFrac);

  if (typeId === 'rail-2') {
    // Crushed gravel ballast edges
    ctx.fillStyle = '#736e66';
    ctx.fillRect(0, 0, swPx, h);
    ctx.fillRect(w - swPx, 0, swPx, h);

    // Timber railroad sleepers
    ctx.fillStyle = '#3d2e22';
    for (let y = 0; y < h; y += 22) {
      ctx.fillRect(swPx + 24, y, w - swPx * 2 - 48, 9);
    }

    // Twin tracks (4 steel rails)
    ctx.fillStyle = '#b8c3ce';
    const railXs = [0.27, 0.43, 0.57, 0.73];
    for (const rx of railXs) {
      ctx.fillRect(Math.round(w * rx) - 4, 0, 8, h);
    }
  } else {
    // Sidewalks or highway concrete shoulders
    ctx.fillStyle = spec.category === 'highway' ? '#8f969e' : '#aeb4bc';
    ctx.fillRect(0, 0, swPx, h);
    ctx.fillRect(w - swPx, 0, swPx, h);

    // Sidewalk paving seams on city streets
    if (spec.category !== 'highway') {
      ctx.fillStyle = 'rgba(65, 72, 82, 0.35)';
      for (let y = 0; y < h; y += 64) {
        ctx.fillRect(0, y, swPx, 2);
        ctx.fillRect(w - swPx, y, swPx, 2);
      }
    }

    // Crisp curb lines
    ctx.fillStyle = '#cbd2da';
    ctx.fillRect(swPx - 6, 0, 6, h);
    ctx.fillRect(w - swPx, 0, 6, h);

    // Subtle wheel wear darkening in driving lanes
    ctx.fillStyle = 'rgba(20, 24, 30, 0.14)';
    ctx.fillRect(swPx + 14, 0, w - swPx * 2 - 28, h);

    // Center median or divider markings
    if (spec.medianWidth > 0) {
      const medPx = Math.round((spec.medianWidth / spec.totalWidth) * w);
      const medX = Math.round((w - medPx) / 2);
      ctx.fillStyle = '#9ea6ae';
      ctx.fillRect(medX, 0, medPx, h);
      ctx.fillStyle = '#4e7744';
      ctx.fillRect(medX + 7, 0, Math.max(4, medPx - 14), h);
    } else if (!spec.oneWay) {
      // Dashed white / yellow centerline for 2-lane local street
      ctx.fillStyle = '#e8c456';
      for (let y = 24; y < h; y += 128) {
        ctx.fillRect(w / 2 - 4, y, 8, 66);
      }
    } else {
      // Highway solid shoulder stripes
      ctx.fillStyle = '#f0c74d';
      ctx.fillRect(swPx + 10, 0, 6, h);
      ctx.fillStyle = '#e8eef5';
      ctx.fillRect(w - swPx - 16, 0, 6, h);
    }

    // Dashed white lane lines between multi-lane directions
    const asphaltLeft = swPx;
    const asphaltRight = w - swPx;
    const medPx = spec.medianWidth > 0 ? Math.round((spec.medianWidth / spec.totalWidth) * w) : 0;
    const lanesPerSide = spec.oneWay ? spec.lanes : spec.lanes / 2;

    ctx.fillStyle = 'rgba(235, 242, 250, 0.85)';
    if (spec.oneWay && lanesPerSide > 1) {
      const span = asphaltRight - asphaltLeft;
      for (let l = 1; l < lanesPerSide; l++) {
        const lx = Math.round(asphaltLeft + (span * l) / lanesPerSide);
        for (let y = 20; y < h; y += 128) {
          ctx.fillRect(lx - 3, y, 6, 62);
        }
      }
    } else if (!spec.oneWay && lanesPerSide > 1) {
      const halfSpan = (asphaltRight - asphaltLeft - medPx) / 2;
      for (let l = 1; l < lanesPerSide; l++) {
        const offset = (halfSpan * l) / lanesPerSide;
        const leftLaneX = Math.round(asphaltLeft + offset);
        const rightLaneX = Math.round(w / 2 + medPx / 2 + offset);
        for (let y = 24; y < h; y += 128) {
          ctx.fillRect(leftLaneX - 3, y, 6, 58);
          ctx.fillRect(rightLaneX - 3, y, 6, 58);
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

function createAsphaltTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#3b4149';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 3500; i++) {
    const px = ((i * 73856093) >>> 0) % size;
    const py = ((i * 19349663) >>> 0) % size;
    const v = 46 + (((i * 83492791) >>> 0) % 26);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.35)`;
    ctx.fillRect(px, py, 2, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Batched CSM-enabled renderer for the entire road/bridge/tunnel network, instanced
 * night-glowing streetlights, live ghost build preview, and snapping guidelines.
 */
export class RoadRenderer {
  public readonly group = new THREE.Group();

  private readonly networkGroup = new THREE.Group();
  private readonly ghostGroup = new THREE.Group();

  private readonly surfaceMaterials: Record<RoadTypeId, THREE.MeshStandardMaterial>;
  private readonly surfaceTextures: THREE.CanvasTexture[] = [];
  private readonly junctionMaterial: THREE.MeshStandardMaterial;
  private readonly crosswalkMaterial: THREE.MeshStandardMaterial;
  private readonly concreteMaterial: THREE.MeshStandardMaterial;
  private readonly tunnelMaterial: THREE.MeshStandardMaterial;

  private readonly lampPoleMesh: THREE.InstancedMesh;
  private readonly lampBulbMesh: THREE.InstancedMesh;
  private readonly lampBulbMaterial: THREE.MeshBasicMaterial;

  private ghostMesh: THREE.Mesh | null = null;
  private readonly ghostMaterial: THREE.MeshBasicMaterial;
  private readonly snapRing: THREE.Mesh;
  private readonly bendRing: THREE.Mesh;
  private readonly guideLineObj: THREE.LineSegments;

  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3(1, 1, 1);
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    csmController: CSMController,
  ) {
    this.group.name = 'RoadNetworkGroup';
    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    const makeMat = (typeId: RoadTypeId): THREE.MeshStandardMaterial => {
      const tex = createRoadTexture(typeId, maxAniso);
      this.surfaceTextures.push(tex);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.86,
        metalness: typeId === 'rail-2' ? 0.2 : 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      csmController.setupMaterial(mat);
      return mat;
    };

    this.surfaceMaterials = {
      'local-2': makeMat('local-2'),
      'avenue-4': makeMat('avenue-4'),
      'boulevard-6': makeMat('boulevard-6'),
      'highway-3': makeMat('highway-3'),
      'ramp-1': makeMat('ramp-1'),
      'rail-2': makeMat('rail-2'),
    };

    const asphaltTex = createAsphaltTexture(maxAniso);
    this.surfaceTextures.push(asphaltTex);
    this.junctionMaterial = new THREE.MeshStandardMaterial({
      map: asphaltTex,
      roughness: 0.88,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    csmController.setupMaterial(this.junctionMaterial);

    this.crosswalkMaterial = new THREE.MeshStandardMaterial({
      color: '#e6edf5',
      roughness: 0.72,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    csmController.setupMaterial(this.crosswalkMaterial);

    this.concreteMaterial = new THREE.MeshStandardMaterial({
      color: '#9ba3ad',
      roughness: 0.88,
      metalness: 0.05,
    });
    csmController.setupMaterial(this.concreteMaterial);

    this.tunnelMaterial = new THREE.MeshStandardMaterial({
      color: '#466a88',
      roughness: 0.6,
      metalness: 0.1,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });

    // Instanced procedural streetlights (pole + glowing bulb head)
    const poleGeo = new THREE.CylinderGeometry(0.14, 0.22, 8.2, 5);
    poleGeo.translate(0, 4.1, 0);
    const poleMat = new THREE.MeshStandardMaterial({
      color: '#343c47',
      roughness: 0.55,
      metalness: 0.65,
    });
    csmController.setupMaterial(poleMat);
    this.lampPoleMesh = new THREE.InstancedMesh(poleGeo, poleMat, MAX_STREETLIGHTS);
    this.lampPoleMesh.count = 0;
    this.lampPoleMesh.castShadow = false;
    this.lampPoleMesh.frustumCulled = false;

    const bulbGeo = new THREE.BoxGeometry(1.1, 0.35, 0.55);
    bulbGeo.translate(0.5, 8.15, 0);
    this.lampBulbMaterial = new THREE.MeshBasicMaterial({ color: '#ffdfa0' });
    this.lampBulbMesh = new THREE.InstancedMesh(bulbGeo, this.lampBulbMaterial, MAX_STREETLIGHTS);
    this.lampBulbMesh.count = 0;
    this.lampBulbMesh.frustumCulled = false;

    this.group.add(this.networkGroup, this.lampPoleMesh, this.lampBulbMesh, this.ghostGroup);

    // Ghost preview & snapping indicator visuals
    this.ghostMaterial = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const ringGeo = new THREE.RingGeometry(4.5, 7.2, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const snapMat = new THREE.MeshBasicMaterial({
      color: '#22d3ee',
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.snapRing = new THREE.Mesh(ringGeo, snapMat);
    this.snapRing.visible = false;
    this.snapRing.renderOrder = 24;
    this.ghostGroup.add(this.snapRing);

    const bendGeo = new THREE.RingGeometry(3.2, 5.5, 24);
    bendGeo.rotateX(-Math.PI / 2);
    const bendMat = new THREE.MeshBasicMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.bendRing = new THREE.Mesh(bendGeo, bendMat);
    this.bendRing.visible = false;
    this.bendRing.renderOrder = 24;
    this.ghostGroup.add(this.bendRing);

    const guideGeo = new THREE.BufferGeometry();
    guideGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(60), 3));
    const guideMat = new THREE.LineBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.78,
      depthTest: false,
    });
    this.guideLineObj = new THREE.LineSegments(guideGeo, guideMat);
    this.guideLineObj.visible = false;
    this.guideLineObj.renderOrder = 23;
    this.ghostGroup.add(this.guideLineObj);

    scene.add(this.group);
  }

  /**
   * Rebuilds all batched road/bridge/junction geometries from the authoritative RoadGraph.
   */
  public rebuildFromGraph(
    graph: RoadGraph,
    heightfield: Heightfield,
    seaLevel: number,
  ): void {
    this.clearNetworkMeshes();

    const built = buildRoadNetworkGeometry(graph, heightfield, seaLevel);

    (Object.keys(built.surfaceByType) as RoadTypeId[]).forEach((typeId) => {
      const geo = built.surfaceByType[typeId];
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, this.surfaceMaterials[typeId]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.networkGroup.add(mesh);
    });

    if (built.junctionAprons) {
      const mesh = new THREE.Mesh(built.junctionAprons, this.junctionMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.networkGroup.add(mesh);
    }

    if (built.crosswalks) {
      const mesh = new THREE.Mesh(built.crosswalks, this.crosswalkMaterial);
      mesh.receiveShadow = true;
      this.networkGroup.add(mesh);
    }

    if (built.concreteStructures) {
      const mesh = new THREE.Mesh(built.concreteStructures, this.concreteMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.networkGroup.add(mesh);
    }

    if (built.tunnelTubes) {
      const mesh = new THREE.Mesh(built.tunnelTubes, this.tunnelMaterial);
      mesh.renderOrder = 3;
      this.networkGroup.add(mesh);
    }

    this.uploadStreetlights(built.streetlights);
  }

  public setNightFactor(nightFactor: number): void {
    const t = THREE.MathUtils.smoothstep(nightFactor, 0.05, 0.85);
    // HDR emissive radiance (> 1.0) at night lets streetlights pick up subtle selective bloom
    const r = THREE.MathUtils.lerp(0.65, 1.85, t);
    const g = THREE.MathUtils.lerp(0.68, 1.48, t);
    const b = THREE.MathUtils.lerp(0.72, 0.86, t);
    this.lampBulbMaterial.color.setRGB(r, g, b);
  }

  public updateGhostPreview(params: {
    bezier: CubicBezier2D | null;
    startY: number;
    endY: number;
    roadTypeId: RoadTypeId;
    mode: RoadElevationMode;
    valid: boolean;
    snapPoint: Vec2 | null;
    snapY: number;
    snapKind: string;
    bendPoint: Vec2 | null;
    bendY: number;
    guideLines: GuideLine2D[];
    heightfield: Heightfield;
    seaLevel: number;
  }): void {
    if (this.ghostMesh) {
      this.ghostGroup.remove(this.ghostMesh);
      this.ghostMesh.geometry.dispose();
      this.ghostMesh = null;
    }

    if (params.bezier) {
      const geo = buildRoadGhostGeometry(
        params.bezier,
        params.startY,
        params.endY,
        params.roadTypeId,
        params.mode,
        params.heightfield,
        params.seaLevel,
      );
      if (geo) {
        this.ghostMaterial.color.set(
          !params.valid ? '#f87171' : params.mode === 'bridge' ? '#38bdf8' : params.mode === 'tunnel' ? '#a78bfa' : '#22d3ee',
        );
        this.ghostMesh = new THREE.Mesh(geo, this.ghostMaterial);
        this.ghostMesh.renderOrder = 22;
        this.ghostGroup.add(this.ghostMesh);
      }
    }

    if (params.snapPoint) {
      this.snapRing.position.set(params.snapPoint.x, params.snapY + 0.9, params.snapPoint.z);
      (this.snapRing.material as THREE.MeshBasicMaterial).color.set(
        params.snapKind === 'node' || params.snapKind === 'segment' ? '#4ade80' : '#38bdf8',
      );
      this.snapRing.visible = true;
    } else {
      this.snapRing.visible = false;
    }

    if (params.bendPoint) {
      this.bendRing.position.set(params.bendPoint.x, params.bendY + 1.0, params.bendPoint.z);
      this.bendRing.visible = true;
    } else {
      this.bendRing.visible = false;
    }

    if (params.guideLines.length > 0) {
      const posAttr = this.guideLineObj.geometry.attributes['position'] as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      let idx = 0;
      for (const gl of params.guideLines) {
        if (idx + 6 > arr.length) break;
        const y0 = Math.max(params.heightfield.sampleHeight(gl.from.x, gl.from.z), params.seaLevel) + 1.2;
        const y1 = Math.max(params.heightfield.sampleHeight(gl.to.x, gl.to.z), params.seaLevel) + 1.2;
        arr[idx++] = gl.from.x;
        arr[idx++] = y0;
        arr[idx++] = gl.from.z;
        arr[idx++] = gl.to.x;
        arr[idx++] = y1;
        arr[idx++] = gl.to.z;
      }
      this.guideLineObj.geometry.setDrawRange(0, idx / 3);
      posAttr.needsUpdate = true;
      this.guideLineObj.visible = true;
    } else {
      this.guideLineObj.visible = false;
    }
  }

  public clearGhostPreview(): void {
    if (this.ghostMesh) {
      this.ghostGroup.remove(this.ghostMesh);
      this.ghostMesh.geometry.dispose();
      this.ghostMesh = null;
    }
    this.snapRing.visible = false;
    this.bendRing.visible = false;
    this.guideLineObj.visible = false;
  }

  private uploadStreetlights(lights: StreetlightPlacement[]): void {
    const count = Math.min(lights.length, MAX_STREETLIGHTS);
    for (let i = 0; i < count; i++) {
      const l = lights[i]!;
      this.dummyPos.set(l.x, l.y, l.z);
      this.dummyQuat.setFromAxisAngle(this.upAxis, l.yaw);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.lampPoleMesh.setMatrixAt(i, this.dummyMatrix);
      this.lampBulbMesh.setMatrixAt(i, this.dummyMatrix);
    }
    this.lampPoleMesh.count = count;
    this.lampBulbMesh.count = count;
    this.lampPoleMesh.instanceMatrix.needsUpdate = true;
    this.lampBulbMesh.instanceMatrix.needsUpdate = true;
  }

  private clearNetworkMeshes(): void {
    while (this.networkGroup.children.length > 0) {
      const child = this.networkGroup.children.pop()!;
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    }
  }

  public dispose(scene: THREE.Scene): void {
    this.clearGhostPreview();
    this.clearNetworkMeshes();
    scene.remove(this.group);

    for (const tex of this.surfaceTextures) tex.dispose();
    (Object.values(this.surfaceMaterials) as THREE.Material[]).forEach((m) => m.dispose());
    this.junctionMaterial.dispose();
    this.crosswalkMaterial.dispose();
    this.concreteMaterial.dispose();
    this.tunnelMaterial.dispose();

    this.lampPoleMesh.geometry.dispose();
    (this.lampPoleMesh.material as THREE.Material).dispose();
    this.lampBulbMesh.geometry.dispose();
    this.lampBulbMaterial.dispose();

    this.ghostMaterial.dispose();
    this.snapRing.geometry.dispose();
    (this.snapRing.material as THREE.Material).dispose();
    this.bendRing.geometry.dispose();
    (this.bendRing.material as THREE.Material).dispose();
    this.guideLineObj.geometry.dispose();
    (this.guideLineObj.material as THREE.Material).dispose();
  }
}
