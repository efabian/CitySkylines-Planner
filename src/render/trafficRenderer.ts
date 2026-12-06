import * as THREE from 'three';
import type { Heightfield } from '../map/heightfield';
import { sampleBezierUniform } from '../network/bezier';
import type { RoadGraph } from '../network/roadGraph';
import { computeSegmentDeckY } from '../network/roadMeshBuilder';
import { ROAD_TYPES } from '../network/roadTypes';
import type { LaneGraph } from '../sim/laneGraph';
import {
  evaluateSignalLight,
  type TrafficSim,
  type VehicleAgent,
} from '../sim/trafficSim';
import type { CSMController } from './csmController';

const MAX_SEDANS = 700;
const MAX_VANS = 300;
const MAX_BUSES = 200;
const MAX_TRAINS = 32;
const MAX_TOTAL_LIGHTS = 1200;
const MAX_SIGNALS = 512;

const VEHICLE_PALETTE: readonly THREE.Color[] = [
  new THREE.Color('#dce3ea'), // pearl silver
  new THREE.Color('#2c4d75'), // midnight blue
  new THREE.Color('#b5332d'), // crimson
  new THREE.Color('#3b424c'), // charcoal
  new THREE.Color('#e2b338'), // taxi amber
  new THREE.Color('#2f664b'), // forest green
  new THREE.Color('#d2c7b4'), // champagne
  new THREE.Color('#4a7aa8'), // steel blue
  new THREE.Color('#7a3e54'), // burgundy
  new THREE.Color('#f0f4f8'), // white
];

const BUS_PALETTE: readonly THREE.Color[] = [
  new THREE.Color('#2b8cbe'), // transit cyan-blue
  new THREE.Color('#d97724'), // freight orange
  new THREE.Color('#e2e8f0'), // white cargo
  new THREE.Color('#3f8f5c'), // eco transit green
];

interface ColoredBoxSpec {
  w: number;
  h: number;
  l: number;
  y: number;
  z: number;
  tint: number; // 1.0 = takes instance paint color, < 0.35 = dark tinted glass/wheels
}

function mergeVehicleBoxes(specs: readonly ColoredBoxSpec[]): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (const s of specs) {
    const g = new THREE.BoxGeometry(s.w, s.h, s.l).toNonIndexed();
    g.translate(0, s.y, s.z);
    geos.push(g);
    totalVerts += g.attributes['position']!.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let off = 0;
  for (let i = 0; i < geos.length; i++) {
    const g = geos[i]!;
    const s = specs[i]!;
    const pos = g.attributes['position']!;
    const norm = g.attributes['normal']!;
    const cnt = pos.count;

    for (let k = 0; k < cnt; k++) {
      const vi = (off + k) * 3;
      positions[vi] = pos.getX(k);
      positions[vi + 1] = pos.getY(k);
      positions[vi + 2] = pos.getZ(k);
      normals[vi] = norm.getX(k);
      normals[vi + 1] = norm.getY(k);
      normals[vi + 2] = norm.getZ(k);
      colors[vi] = s.tint;
      colors[vi + 1] = s.tint;
      colors[vi + 2] = s.tint * (s.tint < 0.4 ? 1.25 : 1.0);
    }
    off += cnt;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return merged;
}

function createTwinLightBarGeometry(halfSpanX: number, y: number, z: number, barW: number, barH: number): THREE.BufferGeometry {
  const left = new THREE.BoxGeometry(barW, barH, 0.22).toNonIndexed();
  left.translate(-halfSpanX, y, z);
  const right = new THREE.BoxGeometry(barW, barH, 0.22).toNonIndexed();
  right.translate(halfSpanX, y, z);

  const lPos = left.attributes['position']!;
  const rPos = right.attributes['position']!;
  const total = lPos.count + rPos.count;
  const positions = new Float32Array(total * 3);
  positions.set(lPos.array as Float32Array, 0);
  positions.set(rPos.array as Float32Array, lPos.count * 3);
  left.dispose();
  right.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geo;
}

/**
 * Instanced Vehicle, Commuter Train, HDR Headlight/Taillight, Traffic Signal &
 * Congestion Heat-Overlay Renderer (only ~8 draw calls for 1,000+ animated vehicles).
 */
export class TrafficRenderer {
  public readonly group = new THREE.Group();

  private readonly sedanMesh: THREE.InstancedMesh;
  private readonly vanMesh: THREE.InstancedMesh;
  private readonly busMesh: THREE.InstancedMesh;
  private readonly trainMesh: THREE.InstancedMesh;
  private readonly headlightMesh: THREE.InstancedMesh;
  private readonly taillightMesh: THREE.InstancedMesh;
  private readonly signalMesh: THREE.InstancedMesh;

  private readonly vehicleMaterial: THREE.MeshStandardMaterial;
  private readonly headlightMaterial: THREE.MeshBasicMaterial;
  private readonly taillightMaterial: THREE.MeshBasicMaterial;
  private readonly signalMaterial: THREE.MeshBasicMaterial;

  private trafficOverlayMesh: THREE.Mesh | null = null;
  private readonly trafficOverlayMaterial: THREE.MeshBasicMaterial;

  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly dummyScale = new THREE.Vector3(1, 1, 1);
  private readonly scratchColor = new THREE.Color();

  private nightFactor = 0;
  private trafficInfoViewActive = false;
  private overlayRefreshAccum = 0;

  constructor(scene: THREE.Scene, csmController: CSMController) {
    this.group.name = 'TrafficSystemGroup';

    this.vehicleMaterial = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.35,
    });
    csmController.setupMaterial(this.vehicleMaterial);

    // 1. Procedural Sedan, Van/SUV, Bus/Truck, and Commuter Train silhouettes
    const sedanGeo = mergeVehicleBoxes([
      { w: 1.9, h: 0.72, l: 4.3, y: 0.52, z: 0, tint: 1.0 }, // lower body
      { w: 1.62, h: 0.62, l: 2.2, y: 1.12, z: -0.15, tint: 0.28 }, // tinted cabin
    ]);
    const vanGeo = mergeVehicleBoxes([
      { w: 2.1, h: 1.48, l: 5.1, y: 0.92, z: 0, tint: 1.0 },
      { w: 1.95, h: 0.52, l: 1.4, y: 1.32, z: 1.35, tint: 0.28 },
    ]);
    const busGeo = mergeVehicleBoxes([
      { w: 2.48, h: 2.55, l: 9.1, y: 1.45, z: 0, tint: 1.0 },
      { w: 2.52, h: 0.82, l: 7.8, y: 1.95, z: 0.35, tint: 0.25 },
    ]);
    const trainGeo = mergeVehicleBoxes([
      { w: 2.85, h: 3.15, l: 18.6, y: 1.85, z: 0, tint: 1.0 },
      { w: 2.9, h: 0.95, l: 16.4, y: 2.35, z: 0, tint: 0.22 },
    ]);

    const makeInst = (geo: THREE.BufferGeometry, max: number, castShadow: boolean) => {
      const m = new THREE.InstancedMesh(geo, this.vehicleMaterial, max);
      m.count = 0;
      m.castShadow = castShadow;
      m.receiveShadow = true;
      m.frustumCulled = false;
      return m;
    };

    this.sedanMesh = makeInst(sedanGeo, MAX_SEDANS, true);
    this.vanMesh = makeInst(vanGeo, MAX_VANS, true);
    this.busMesh = makeInst(busGeo, MAX_BUSES, true);
    this.trainMesh = makeInst(trainGeo, MAX_TRAINS, true);

    // 2. HDR Headlights & Braking Taillights (glow beautifully under UnrealBloomPass at night!)
    const headGeo = createTwinLightBarGeometry(0.65, 0.72, 2.2, 0.42, 0.26);
    this.headlightMaterial = new THREE.MeshBasicMaterial({ color: '#fff3d6' });
    this.headlightMesh = new THREE.InstancedMesh(headGeo, this.headlightMaterial, MAX_TOTAL_LIGHTS);
    this.headlightMesh.count = 0;
    this.headlightMesh.frustumCulled = false;

    const tailGeo = createTwinLightBarGeometry(0.65, 0.74, -2.2, 0.46, 0.26);
    this.taillightMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    this.taillightMesh = new THREE.InstancedMesh(tailGeo, this.taillightMaterial, MAX_TOTAL_LIGHTS);
    this.taillightMesh.count = 0;
    this.taillightMesh.frustumCulled = false;

    // 3. Intersection Traffic Signal Phase Pips
    const sigGeo = new THREE.SphereGeometry(0.85, 8, 6);
    this.signalMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    this.signalMesh = new THREE.InstancedMesh(sigGeo, this.signalMaterial, MAX_SIGNALS);
    this.signalMesh.count = 0;
    this.signalMesh.frustumCulled = false;

    // 4. Traffic Congestion Road Overlay Material (visible in Traffic Info View)
    this.trafficOverlayMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.group.add(
      this.sedanMesh,
      this.vanMesh,
      this.busMesh,
      this.trainMesh,
      this.headlightMesh,
      this.taillightMesh,
      this.signalMesh,
    );

    scene.add(this.group);
  }

  public setVisible(visible: boolean): void {
    this.sedanMesh.visible = visible;
    this.vanMesh.visible = visible;
    this.busMesh.visible = visible;
    this.trainMesh.visible = visible;
    this.headlightMesh.visible = visible;
    this.taillightMesh.visible = visible;
    this.signalMesh.visible = visible;
  }

  public setNightFactor(nightFactor: number): void {
    this.nightFactor = nightFactor;
    const t = THREE.MathUtils.smoothstep(nightFactor, 0.05, 0.85);
    // Warm HDR radiance (> 1.0) at dusk/night for glowing highway headlight streams!
    this.headlightMaterial.color.setRGB(
      THREE.MathUtils.lerp(0.85, 2.35, t),
      THREE.MathUtils.lerp(0.85, 2.1, t),
      THREE.MathUtils.lerp(0.8, 1.55, t),
    );
  }

  public setTrafficInfoView(
    active: boolean,
    roadGraph: RoadGraph,
    trafficSim: TrafficSim,
    heightfield: Heightfield,
    seaLevel: number,
  ): void {
    this.trafficInfoViewActive = active;
    if (active) {
      this.rebuildTrafficOverlay(roadGraph, trafficSim, heightfield, seaLevel);
    } else if (this.trafficOverlayMesh) {
      this.trafficOverlayMesh.visible = false;
    }
  }

  /**
   * Uploads all active vehicle transforms, HDR headlight/brake-light colors, and live
   * signal states to GPU InstancedMeshes each frame.
   */
  public syncFromSim(
    trafficSim: TrafficSim,
    laneGraph: LaneGraph,
    roadGraph: RoadGraph,
    heightfield: Heightfield,
    seaLevel: number,
    deltaSec: number,
  ): void {
    const vehicles = trafficSim.vehicles;
    let sedanIdx = 0;
    let vanIdx = 0;
    let busIdx = 0;
    let trainIdx = 0;
    let headIdx = 0;
    let tailIdx = 0;

    const showHeadlights = this.nightFactor > 0.08;
    const nightTailBoost = THREE.MathUtils.lerp(0.45, 1.55, THREE.MathUtils.smoothstep(this.nightFactor, 0.05, 0.85));

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]!;
      this.composeVehicleMatrix(v);

      if (v.type === 0 && sedanIdx < MAX_SEDANS) {
        this.sedanMesh.setMatrixAt(sedanIdx, this.dummyMatrix);
        this.sedanMesh.setColorAt(sedanIdx, VEHICLE_PALETTE[v.colorIdx % VEHICLE_PALETTE.length]!);
        sedanIdx += 1;
      } else if (v.type === 1 && vanIdx < MAX_VANS) {
        this.vanMesh.setMatrixAt(vanIdx, this.dummyMatrix);
        this.vanMesh.setColorAt(vanIdx, VEHICLE_PALETTE[(v.colorIdx + 3) % VEHICLE_PALETTE.length]!);
        vanIdx += 1;
      } else if (v.type === 2 && busIdx < MAX_BUSES) {
        this.busMesh.setMatrixAt(busIdx, this.dummyMatrix);
        this.busMesh.setColorAt(busIdx, BUS_PALETTE[v.colorIdx % BUS_PALETTE.length]!);
        busIdx += 1;
      } else if (v.type === 3 && trainIdx < MAX_TRAINS) {
        this.trainMesh.setMatrixAt(trainIdx, this.dummyMatrix);
        this.scratchColor.set('#d2e4f2');
        this.trainMesh.setColorAt(trainIdx, this.scratchColor);
        trainIdx += 1;
      }

      // Scale light bars longitudinally to match sedan/van/bus/train length
      const lenScale = v.lengthMeters / 4.4;
      this.dummyScale.set(v.type >= 2 ? 1.25 : 1.0, v.type === 3 ? 1.45 : 1.0, lenScale);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);

      if (showHeadlights && headIdx < MAX_TOTAL_LIGHTS) {
        this.headlightMesh.setMatrixAt(headIdx, this.dummyMatrix);
        headIdx += 1;
      }

      if ((showHeadlights || v.braking) && tailIdx < MAX_TOTAL_LIGHTS) {
        this.taillightMesh.setMatrixAt(tailIdx, this.dummyMatrix);
        if (v.braking) {
          // Intense HDR crimson flare when braking for traffic or red signals
          this.scratchColor.setRGB(3.1, 0.22, 0.14);
        } else {
          this.scratchColor.setRGB(nightTailBoost, 0.12 * nightTailBoost, 0.09 * nightTailBoost);
        }
        this.taillightMesh.setColorAt(tailIdx, this.scratchColor);
        tailIdx += 1;
      }
    }

    this.sedanMesh.count = sedanIdx;
    this.vanMesh.count = vanIdx;
    this.busMesh.count = busIdx;
    this.trainMesh.count = trainIdx;
    this.headlightMesh.count = headIdx;
    this.taillightMesh.count = tailIdx;

    this.sedanMesh.instanceMatrix.needsUpdate = true;
    this.vanMesh.instanceMatrix.needsUpdate = true;
    this.busMesh.instanceMatrix.needsUpdate = true;
    this.trainMesh.instanceMatrix.needsUpdate = true;
    this.headlightMesh.instanceMatrix.needsUpdate = true;
    this.taillightMesh.instanceMatrix.needsUpdate = true;

    if (this.sedanMesh.instanceColor) this.sedanMesh.instanceColor.needsUpdate = true;
    if (this.vanMesh.instanceColor) this.vanMesh.instanceColor.needsUpdate = true;
    if (this.busMesh.instanceColor) this.busMesh.instanceColor.needsUpdate = true;
    if (this.trainMesh.instanceColor) this.trainMesh.instanceColor.needsUpdate = true;
    if (this.taillightMesh.instanceColor) this.taillightMesh.instanceColor.needsUpdate = true;

    // Sync glowing intersection traffic light phase indicators
    let sigIdx = 0;
    const simT = trafficSim.getSimTimeSec();
    this.dummyQuat.identity();
    this.dummyScale.set(1, 1, 1);

    for (const sig of laneGraph.signals.values()) {
      if (sigIdx + 2 > MAX_SIGNALS) break;
      const nsState = evaluateSignalLight(sig, 0, simT);
      const ewState = evaluateSignalLight(sig, 1, simT);

      const colorFor = (state: 'green' | 'amber' | 'red') => {
        if (state === 'green') this.scratchColor.setRGB(0.25, 1.85, 0.62);
        else if (state === 'amber') this.scratchColor.setRGB(2.0, 1.35, 0.22);
        else this.scratchColor.setRGB(2.0, 0.24, 0.22);
      };

      // Group 0 (N/S) indicator pip
      this.dummyPos.set(sig.x, sig.y + 7.2, sig.z + 5.5);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.signalMesh.setMatrixAt(sigIdx, this.dummyMatrix);
      colorFor(nsState);
      this.signalMesh.setColorAt(sigIdx, this.scratchColor);
      sigIdx += 1;

      // Group 1 (E/W) indicator pip
      this.dummyPos.set(sig.x + 5.5, sig.y + 7.2, sig.z);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.signalMesh.setMatrixAt(sigIdx, this.dummyMatrix);
      colorFor(ewState);
      this.signalMesh.setColorAt(sigIdx, this.scratchColor);
      sigIdx += 1;
    }

    this.signalMesh.count = sigIdx;
    this.signalMesh.instanceMatrix.needsUpdate = true;
    if (this.signalMesh.instanceColor) this.signalMesh.instanceColor.needsUpdate = true;

    // Periodically refresh Traffic Congestion road ribbons when Traffic Info View is active
    if (this.trafficInfoViewActive) {
      this.overlayRefreshAccum += deltaSec;
      if (this.overlayRefreshAccum >= 0.45) {
        this.overlayRefreshAccum = 0;
        this.rebuildTrafficOverlay(roadGraph, trafficSim, heightfield, seaLevel);
      }
    }
  }

  private composeVehicleMatrix(v: VehicleAgent): void {
    this.dummyPos.set(v.x, v.y, v.z);
    // Negative pitch around local X tilts nose upward when climbing (+pitch)
    this.dummyEuler.set(-v.pitch, v.yaw, 0, 'YXZ');
    this.dummyQuat.setFromEuler(this.dummyEuler);
    this.dummyScale.set(1, 1, 1);
    this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
  }

  private rebuildTrafficOverlay(
    roadGraph: RoadGraph,
    trafficSim: TrafficSim,
    heightfield: Heightfield,
    seaLevel: number,
  ): void {
    if (this.trafficOverlayMesh) {
      this.group.remove(this.trafficOverlayMesh);
      this.trafficOverlayMesh.geometry.dispose();
      this.trafficOverlayMesh = null;
    }

    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const green = new THREE.Color('#22c55e');
    const amber = new THREE.Color('#f59e0b');
    const red = new THREE.Color('#ef4444');
    const c = new THREE.Color();

    for (const seg of roadGraph.getAllSegments()) {
      if (seg.mode === 'tunnel') continue;
      const sNode = roadGraph.getNode(seg.startNodeId);
      const eNode = roadGraph.getNode(seg.endNodeId);
      if (!sNode || !eNode) continue;

      const congestion = trafficSim.segmentCongestion.get(seg.id) ?? 0;
      if (congestion < 0.45) {
        c.copy(green).lerp(amber, congestion / 0.45);
      } else {
        c.copy(amber).lerp(red, Math.min(1, (congestion - 0.45) / 0.45));
      }

      const spec = ROAD_TYPES[seg.roadTypeId];
      const halfW = spec.asphaltWidth * 0.48;
      const samples = sampleBezierUniform(roadGraph.getSegmentBezier(seg), 8.0);
      if (samples.length < 2) continue;

      const ys = samples.map(
        (s) => computeSegmentDeckY(seg, sNode, eNode, s, heightfield, seaLevel) + 0.55,
      );

      for (let i = 0; i < samples.length - 1; i++) {
        const s0 = samples[i]!;
        const s1 = samples[i + 1]!;
        const y0 = ys[i]!;
        const y1 = ys[i + 1]!;
        const base = positions.length / 3;

        positions.push(
          s0.x - s0.rx * halfW, y0, s0.z - s0.rz * halfW,
          s0.x + s0.rx * halfW, y0, s0.z + s0.rz * halfW,
          s1.x + s1.rx * halfW, y1, s1.z + s1.rz * halfW,
          s1.x - s1.rx * halfW, y1, s1.z - s1.rz * halfW,
        );
        for (let k = 0; k < 4; k++) {
          colors.push(c.r, c.g, c.b);
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }

    if (indices.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);

    this.trafficOverlayMesh = new THREE.Mesh(geo, this.trafficOverlayMaterial);
    this.trafficOverlayMesh.renderOrder = 8;
    this.trafficOverlayMesh.visible = this.trafficInfoViewActive;
    this.group.add(this.trafficOverlayMesh);
  }

  public dispose(scene: THREE.Scene): void {
    if (this.trafficOverlayMesh) {
      this.group.remove(this.trafficOverlayMesh);
      this.trafficOverlayMesh.geometry.dispose();
      this.trafficOverlayMesh = null;
    }
    scene.remove(this.group);
    this.sedanMesh.geometry.dispose();
    this.vanMesh.geometry.dispose();
    this.busMesh.geometry.dispose();
    this.trainMesh.geometry.dispose();
    this.headlightMesh.geometry.dispose();
    this.taillightMesh.geometry.dispose();
    this.signalMesh.geometry.dispose();
    this.vehicleMaterial.dispose();
    this.headlightMaterial.dispose();
    this.taillightMaterial.dispose();
    this.signalMaterial.dispose();
    this.trafficOverlayMaterial.dispose();
  }
}
