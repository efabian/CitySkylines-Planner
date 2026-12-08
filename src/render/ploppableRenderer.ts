import * as THREE from 'three';
import type { Heightfield } from '../map/heightfield';
import type { InfoViewMode } from '../map/types';
import {
  PLOPPABLE_SPECS,
  type PloppableInstance,
  type PloppableTypeId,
} from '../buildings/ploppables';
import type { CSMController } from './csmController';

interface AnimatedRotor {
  group: THREE.Object3D;
  speedRadPerSec: number;
}

interface EmissiveTag {
  material: THREE.MeshBasicMaterial;
  dayColor: THREE.Color;
  nightColor: THREE.Color;
}

/**
 * 100% Procedural Landmark, Park & Facility Renderer:
 * - Renders Wind Turbines (with spinning elevation-boosted rotors), Central Plaza Parks,
 *   Waterfront Stadiums (HDR night floodlights), 295m Sky Needles, Water Towers, and Solar Farms
 * - Full CSM shadow casting/receiving, retaining foundations, night HDR bloom lights, and ghost preview
 */
export class PloppableRenderer {
  public readonly group = new THREE.Group();

  private readonly instancesGroup = new THREE.Group();
  private readonly ghostGroup = new THREE.Group();
  private readonly csmController: CSMController;

  private readonly animatedRotors: AnimatedRotor[] = [];
  private readonly emissiveTags: EmissiveTag[] = [];
  private readonly ownedDisposables: Array<{ dispose(): void }> = [];

  private ghostMesh: THREE.Group | null = null;
  private ghostTypeId: PloppableTypeId | null = null;
  private readonly ghostMaterial: THREE.MeshBasicMaterial;

  private nightFactor = 0;

  constructor(scene: THREE.Scene, csmController: CSMController) {
    this.group.name = 'PloppablesGroup';
    this.csmController = csmController;

    this.ghostMaterial = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.45,
      wireframe: false,
      depthWrite: false,
    });

    this.group.add(this.instancesGroup, this.ghostGroup);
    scene.add(this.group);
  }

  public rebuildAll(instances: PloppableInstance[], heightfield: Heightfield): void {
    this.clearInstances();

    for (const inst of instances) {
      const y = heightfield.sampleHeight(inst.x, inst.z);
      const obj = this.buildLandmarkObject(inst.typeId, y, false);
      obj.position.set(inst.x, y, inst.z);
      obj.rotation.y = inst.yaw;
      this.instancesGroup.add(obj);
    }

    this.applyNightEmissives();
  }

  public updateGhost(
    typeId: PloppableTypeId | null,
    x: number,
    y: number,
    z: number,
    yaw: number,
    valid: boolean,
  ): void {
    if (!typeId) {
      this.clearGhost();
      return;
    }

    if (this.ghostTypeId !== typeId || !this.ghostMesh) {
      this.clearGhost();
      this.ghostMesh = this.buildLandmarkObject(typeId, y, true);
      this.ghostTypeId = typeId;
      this.ghostGroup.add(this.ghostMesh);
    }

    this.ghostMaterial.color.set(valid ? '#38bdf8' : '#f87171');
    this.ghostMesh.position.set(x, y + 0.3, z);
    this.ghostMesh.rotation.y = yaw;
    this.ghostMesh.visible = true;
  }

  public clearGhost(): void {
    if (this.ghostMesh) {
      this.ghostGroup.remove(this.ghostMesh);
      this.disposeObjectTree(this.ghostMesh, true);
      this.ghostMesh = null;
      this.ghostTypeId = null;
    }
  }

  public setNightFactor(nightFactor: number): void {
    this.nightFactor = nightFactor;
    this.applyNightEmissives();
  }

  public setInfoView(mode: InfoViewMode): void {
    // Keep landmarks subtly dimmed in non-normal info views so data heatmaps stay legible
    this.instancesGroup.visible = mode !== 'contours';
  }

  public update(deltaSec: number, simSpeed: number): void {
    const dt = deltaSec * Math.max(0.25, simSpeed);
    for (let i = 0; i < this.animatedRotors.length; i++) {
      const r = this.animatedRotors[i]!;
      r.group.rotation.z -= r.speedRadPerSec * dt;
    }
  }

  private applyNightEmissives(): void {
    const t = THREE.MathUtils.smoothstep(this.nightFactor, 0.05, 0.85);
    for (let i = 0; i < this.emissiveTags.length; i++) {
      const tag = this.emissiveTags[i]!;
      tag.material.color.copy(tag.dayColor).lerp(tag.nightColor, t);
    }
  }

  private makeStdMat(
    color: string,
    roughness = 0.72,
    metalness = 0.12,
    isGhost = false,
  ): THREE.Material {
    if (isGhost) return this.ghostMaterial;
    const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    this.csmController.setupMaterial(mat);
    this.ownedDisposables.push(mat);
    return mat;
  }

  private makeGlowMat(
    dayRgb: [number, number, number],
    nightHdrRgb: [number, number, number],
    isGhost = false,
  ): THREE.Material {
    if (isGhost) return this.ghostMaterial;
    const dayColor = new THREE.Color().setRGB(dayRgb[0], dayRgb[1], dayRgb[2]);
    const nightColor = new THREE.Color().setRGB(nightHdrRgb[0], nightHdrRgb[1], nightHdrRgb[2]);
    const mat = new THREE.MeshBasicMaterial({ color: dayColor.clone() });
    this.ownedDisposables.push(mat);
    this.emissiveTags.push({ material: mat, dayColor, nightColor });
    return mat;
  }

  private addMesh(
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    castShadow: boolean,
    isGhost: boolean,
  ): THREE.Mesh {
    if (!isGhost) this.ownedDisposables.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = castShadow && !isGhost;
    m.receiveShadow = !isGhost;
    parent.add(m);
    return m;
  }

  private buildLandmarkObject(
    typeId: PloppableTypeId,
    groundY: number,
    isGhost: boolean,
  ): THREE.Group {
    const root = new THREE.Group();
    const spec = PLOPPABLE_SPECS[typeId];

    // Retaining foundation slab (sinks -5m below terrain so sloped placements never float)
    const concreteMat = this.makeStdMat('#8b939c', 0.88, 0.04, isGhost);

    if (typeId === 'wind-turbine') {
      const whiteSteel = this.makeStdMat('#eef3f8', 0.38, 0.35, isGhost);
      const darkSteel = this.makeStdMat('#4c5560', 0.45, 0.5, isGhost);
      const beaconMat = this.makeGlowMat([0.7, 0.2, 0.2], [2.9, 0.25, 0.2], isGhost);

      this.addMesh(root, new THREE.CylinderGeometry(3.8, 4.6, 6, 12), concreteMat, 0, -2.5, 0, false, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(1.15, 2.35, 68, 12), whiteSteel, 0, 34, 0, true, isGhost);
      this.addMesh(root, new THREE.BoxGeometry(3.4, 3.2, 8.2), whiteSteel, 0, 68.5, -0.6, true, isGhost);
      this.addMesh(root, new THREE.SphereGeometry(0.65, 8, 6), beaconMat, 0, 70.6, -2.8, false, isGhost);

      const hub = new THREE.Group();
      hub.position.set(0, 68.5, 3.8);
      this.addMesh(hub, new THREE.ConeGeometry(1.5, 3.4, 10), darkSteel, 0, 0, 1.4, true, isGhost).rotation.x =
        Math.PI / 2;

      for (let b = 0; b < 3; b++) {
        const bladeWrap = new THREE.Group();
        bladeWrap.rotation.z = (b / 3) * Math.PI * 2;
        const bladeGeo = new THREE.BoxGeometry(1.35, 29, 0.38);
        bladeGeo.translate(0, 14.8, 0);
        const blade = this.addMesh(bladeWrap, bladeGeo, whiteSteel, 0, 0, 0, true, isGhost);
        blade.rotation.y = 0.22;
        hub.add(bladeWrap);
      }
      root.add(hub);

      if (!isGhost) {
        // Higher mountain elevation -> noticeably brisker turbine rotation!
        const windBoost = 1 + Math.max(0, Math.min(1.3, groundY / 150));
        this.animatedRotors.push({ group: hub, speedRadPerSec: 1.55 * windBoost });
      }
    } else if (typeId === 'central-park') {
      const grassMat = this.makeStdMat('#4b8c42', 0.92, 0.02, isGhost);
      const pathMat = this.makeStdMat('#d4cdc0', 0.85, 0.02, isGhost);
      const poolMat = this.makeStdMat('#2da5bd', 0.14, 0.32, isGhost);
      const treeMat = this.makeStdMat('#2f6435', 0.88, 0.02, isGhost);
      const trunkMat = this.makeStdMat('#5c4330', 0.9, 0.02, isGhost);
      const lampGlow = this.makeGlowMat([0.9, 0.85, 0.7], [2.3, 1.85, 1.1], isGhost);

      // Retaining plaza base + lush lawn
      this.addMesh(root, new THREE.BoxGeometry(48, 6.2, 48), concreteMat, 0, -2.8, 0, false, isGhost);
      this.addMesh(root, new THREE.BoxGeometry(45.5, 0.45, 45.5), grassMat, 0, 0.4, 0, false, isGhost);

      // Cross stone promenades + central octagonal plaza
      this.addMesh(root, new THREE.BoxGeometry(46, 0.55, 6.5), pathMat, 0, 0.44, 0, false, isGhost);
      this.addMesh(root, new THREE.BoxGeometry(6.5, 0.55, 46), pathMat, 0, 0.44, 0, false, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(11.5, 12.2, 0.7, 16), pathMat, 0, 0.46, 0, false, isGhost);

      // Turquoise reflection pool & sculptural tiered fountain
      this.addMesh(root, new THREE.CylinderGeometry(7.2, 7.2, 0.75, 20), poolMat, 0, 0.52, 0, false, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(1.1, 1.8, 3.6, 10), pathMat, 0, 2.2, 0, true, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(3.4, 2.2, 0.65, 12), pathMat, 0, 3.3, 0, true, isGhost);

      // 8 sculpted ornamental trees + 4 glowing park lamps in corners
      const treeSpots: Array<[number, number]> = [
        [-16, -16], [16, -16], [-16, 16], [16, 16],
        [-17, -7], [17, -7], [-17, 7], [17, 7],
      ];
      for (const [tx, tz] of treeSpots) {
        this.addMesh(root, new THREE.CylinderGeometry(0.35, 0.5, 3.2, 6), trunkMat, tx, 2.1, tz, true, isGhost);
        this.addMesh(root, new THREE.DodecahedronGeometry(3.1, 0), treeMat, tx, 5.4, tz, true, isGhost);
      }
      const lampSpots: Array<[number, number]> = [[-11, -11], [11, -11], [-11, 11], [11, 11]];
      for (const [lx, lz] of lampSpots) {
        this.addMesh(root, new THREE.CylinderGeometry(0.14, 0.18, 5.2, 5), concreteMat, lx, 3.0, lz, true, isGhost);
        this.addMesh(root, new THREE.SphereGeometry(0.55, 8, 6), lampGlow, lx, 5.8, lz, false, isGhost);
      }
    } else if (typeId === 'stadium') {
      const shellMat = this.makeStdMat('#e2e8f0', 0.48, 0.2, isGhost);
      const seatMat = this.makeStdMat('#264c7d', 0.72, 0.08, isGhost);
      const pitchMat = this.makeStdMat('#368a42', 0.9, 0.02, isGhost);
      const pylonMat = this.makeStdMat('#4b5563', 0.45, 0.55, isGhost);
      const floodGlow = this.makeGlowMat([0.9, 0.92, 0.95], [3.2, 3.0, 2.45], isGhost);

      // Retaining stadium podium + emerald pitch
      this.addMesh(root, new THREE.BoxGeometry(84, 7, 66), concreteMat, 0, -3.2, 0, false, isGhost);
      this.addMesh(root, new THREE.BoxGeometry(52, 0.6, 36), pitchMat, 0, 0.45, 0, false, isGhost);

      // 4 sculpted tiered stadium stands + sweeping white roof canopies
      const addStand = (x: number, z: number, w: number, d: number) => {
        this.addMesh(root, new THREE.BoxGeometry(w, 12.5, d), shellMat, x, 6.4, z, true, isGhost);
        this.addMesh(root, new THREE.BoxGeometry(w * 0.92, 6.5, d * 0.72), seatMat, x, 4.2, z, false, isGhost);
        this.addMesh(root, new THREE.BoxGeometry(w + 2.5, 1.4, d + 4.5), shellMat, x, 13.8, z, true, isGhost);
      };
      addStand(0, -23.5, 62, 13);
      addStand(0, 23.5, 62, 13);
      addStand(-33, 0, 14, 42);
      addStand(33, 0, 14, 42);

      // 4 iconic towering stadium floodlight masts blazing with HDR light at night!
      const masts: Array<[number, number]> = [[-36, -27], [36, -27], [-36, 27], [36, 27]];
      for (const [mx, mz] of masts) {
        this.addMesh(root, new THREE.CylinderGeometry(0.65, 1.1, 34, 6), pylonMat, mx, 17, mz, true, isGhost);
        const bank = this.addMesh(root, new THREE.BoxGeometry(6.8, 3.4, 1.6), floodGlow, mx, 34.5, mz, false, isGhost);
        bank.lookAt(0, 2, 0);
      }
    } else if (typeId === 'observation-tower') {
      const steelMat = this.makeStdMat('#dce3ec', 0.35, 0.52, isGhost);
      const glassMat = this.makeStdMat('#264c6b', 0.14, 0.68, isGhost);
      const ringGlow = this.makeGlowMat([0.65, 0.88, 0.98], [1.6, 2.8, 3.4], isGhost);
      const tipGlow = this.makeGlowMat([0.8, 0.25, 0.22], [3.2, 0.3, 0.24], isGhost);

      // Base pavilion + concrete foundation
      this.addMesh(root, new THREE.CylinderGeometry(18, 20, 7, 16), concreteMat, 0, -3.2, 0, false, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(14, 16.5, 14, 12), glassMat, 0, 7, 0, true, isGhost);

      // Slender tapering concrete/steel central core shaft rising to 220m
      this.addMesh(root, new THREE.CylinderGeometry(3.8, 7.6, 215, 12), steelMat, 0, 114, 0, true, isGhost);

      // 3 sculptural diagonal buttress legs flaring out from the base
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        const leg = this.addMesh(
          root,
          new THREE.BoxGeometry(2.6, 86, 4.2),
          steelMat,
          Math.cos(a) * 9.5,
          40,
          Math.sin(a) * 9.5,
          true,
          isGhost,
        );
        leg.rotation.y = -a;
        leg.rotation.z = 0.14;
      }

      // Dramatic cantilevered observation saucer pod at 218m!
      this.addMesh(root, new THREE.CylinderGeometry(20, 8.5, 9, 24), steelMat, 0, 214, 0, true, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(21.5, 20.5, 9.5, 24), glassMat, 0, 223, 0, true, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(14, 22.5, 6.5, 24), steelMat, 0, 231, 0, true, isGhost);

      // Glowing HDR panoramic sky-ring + 60m spire mast (total height ~295m!)
      this.addMesh(root, new THREE.TorusGeometry(21.8, 0.85, 8, 32), ringGlow, 0, 223, 0, false, isGhost).rotation.x =
        Math.PI / 2;
      this.addMesh(root, new THREE.CylinderGeometry(0.45, 2.2, 62, 8), steelMat, 0, 264, 0, true, isGhost);
      this.addMesh(root, new THREE.SphereGeometry(1.4, 10, 8), tipGlow, 0, 295.5, 0, false, isGhost);
    } else if (typeId === 'water-tower') {
      const steelMat = this.makeStdMat('#64748b', 0.48, 0.58, isGhost);
      const tankMat = this.makeStdMat('#2d729c', 0.42, 0.35, isGhost);
      const capMat = this.makeStdMat('#cbd5e1', 0.45, 0.45, isGhost);

      this.addMesh(root, new THREE.CylinderGeometry(10, 11.5, 6, 12), concreteMat, 0, -2.8, 0, false, isGhost);
      this.addMesh(root, new THREE.CylinderGeometry(1.8, 2.2, 24, 8), steelMat, 0, 12, 0, true, isGhost);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        this.addMesh(
          root,
          new THREE.CylinderGeometry(0.55, 0.75, 24, 6),
          steelMat,
          Math.cos(a) * 6.2,
          12,
          Math.sin(a) * 6.2,
          true,
          isGhost,
        );
      }
      this.addMesh(root, new THREE.CylinderGeometry(8.2, 7.6, 10.5, 16), tankMat, 0, 28, 0, true, isGhost);
      this.addMesh(root, new THREE.ConeGeometry(8.8, 4.5, 16), capMat, 0, 35.5, 0, true, isGhost);
    } else {
      // Solar Power Array
      const panelMat = this.makeStdMat('#1a3366', 0.14, 0.72, isGhost);
      const frameMat = this.makeStdMat('#94a3b8', 0.48, 0.55, isGhost);

      this.addMesh(root, new THREE.BoxGeometry(54, 5.5, 46), concreteMat, 0, -2.5, 0, false, isGhost);
      for (let rz = -16; rz <= 16; rz += 10.5) {
        for (let rx = -18; rx <= 18; rx += 12) {
          this.addMesh(root, new THREE.BoxGeometry(1.1, 2.2, 1.1), frameMat, rx, 1.3, rz, true, isGhost);
          const panel = this.addMesh(
            root,
            new THREE.BoxGeometry(9.8, 0.35, 6.4),
            panelMat,
            rx,
            2.9,
            rz,
            true,
            isGhost,
          );
          panel.rotation.x = 0.36;
        }
      }
    }

    // Subtle footprint placement ring on ghost preview
    if (isGhost) {
      const ringGeo = new THREE.RingGeometry(spec.footprintRadius - 1.5, spec.footprintRadius, 36);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, this.ghostMaterial);
      ring.position.y = 0.7;
      root.add(ring);
    }

    return root;
  }

  private clearInstances(): void {
    while (this.instancesGroup.children.length > 0) {
      this.instancesGroup.remove(this.instancesGroup.children[0]!);
    }
    for (const d of this.ownedDisposables) d.dispose();
    this.ownedDisposables.length = 0;
    this.animatedRotors.length = 0;
    this.emissiveTags.length = 0;
  }

  private disposeObjectTree(obj: THREE.Object3D, skipSharedGhostMat: boolean): void {
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (!skipSharedGhostMat && child.material instanceof THREE.Material) {
          child.material.dispose();
        }
      }
    });
  }

  public dispose(scene: THREE.Scene): void {
    this.clearGhost();
    this.clearInstances();
    scene.remove(this.group);
    this.ghostMaterial.dispose();
  }
}
