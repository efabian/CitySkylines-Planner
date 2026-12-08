import * as THREE from 'three';
import type { FoliageSystem, TreeRecord } from '../buildings/foliageSystem';
import {
  PLOPPABLE_SPECS,
  type PloppableInstance,
  type PloppableTypeId,
} from '../buildings/ploppables';
import type { CommandStack } from '../core/commandStack';
import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import type { PloppableRenderer } from '../render/ploppableRenderer';
import { raycastHeightfield, type TerrainRayHit } from '../render/raycaster';
import type { TerrainRenderer } from '../render/terrainRenderer';
import type { ToolSettings } from './types';

export interface PlopToolHooks {
  onPloppablesChanged?: (instances: PloppableInstance[]) => void;
  onTreeCountChanged?: (count: number) => void;
  onPlacedSound?: () => void;
}

/**
 * Interactive Landmark / Park / Utility Plop Tool:
 * - Shows a 3D translucent ghost preview colored cyan (valid) or red (blocked by water/cliff/overlap)
 * - Press R to rotate 45°
 * - Click to place (auto-clears trees, updates Land Value & Noise sim fields, Undo/Redo atomic)
 * - Alt+Click (or Bulldoze tool) demolishes the closest landmark with full Undo/Redo
 */
export class PlopToolController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly terrain: TerrainRenderer;
  private readonly foliage: FoliageSystem;
  private readonly ploppableRenderer: PloppableRenderer;
  private readonly commandStack: CommandStack;
  private readonly hooks: PlopToolHooks;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();

  private domElement: HTMLElement | null = null;
  private settings: ToolSettings;
  private seaLevel = 0;
  private instances: PloppableInstance[] = [];
  private nextId = 1;
  private lastHit: TerrainRayHit | null = null;

  constructor(
    camera: THREE.PerspectiveCamera,
    terrain: TerrainRenderer,
    foliage: FoliageSystem,
    ploppableRenderer: PloppableRenderer,
    commandStack: CommandStack,
    initialSettings: ToolSettings,
    hooks: PlopToolHooks = {},
  ) {
    this.camera = camera;
    this.terrain = terrain;
    this.foliage = foliage;
    this.ploppableRenderer = ploppableRenderer;
    this.commandStack = commandStack;
    this.settings = { ...initialSettings };
    this.hooks = hooks;
  }

  public attach(element: HTMLElement): void {
    this.detach();
    this.domElement = element;
    element.addEventListener('pointerdown', this.onPointerDown);
    element.addEventListener('pointermove', this.onPointerMove);
    element.addEventListener('pointerleave', this.onPointerLeave);
  }

  public detach(): void {
    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this.onPointerDown);
      this.domElement.removeEventListener('pointermove', this.onPointerMove);
      this.domElement.removeEventListener('pointerleave', this.onPointerLeave);
      this.domElement = null;
    }
    this.ploppableRenderer.clearGhost();
  }

  public setSettings(next: ToolSettings): void {
    this.settings = { ...next };
    if (next.activeTool !== 'plop') {
      this.ploppableRenderer.clearGhost();
    } else if (this.lastHit) {
      this.refreshGhost(this.lastHit);
    }
  }

  public setSeaLevel(seaLevel: number): void {
    this.seaLevel = seaLevel;
  }

  public getInstances(): PloppableInstance[] {
    return this.instances.map((i) => ({ ...i }));
  }

  public setInstances(next: PloppableInstance[]): void {
    this.instances = next.map((i) => ({ ...i }));
    let maxId = 0;
    for (const i of this.instances) {
      if (i.id > maxId) maxId = i.id;
    }
    this.nextId = Math.max(this.nextId, maxId + 1);
    this.ploppableRenderer.rebuildAll(this.instances, this.terrain.getHeightfield());
  }

  /**
   * Programmatically places a landmark (used by Showcase Gallery presets) if terrain is valid.
   */
  public addLandmarkDirect(
    typeId: PloppableTypeId,
    x: number,
    z: number,
    yaw = 0,
  ): PloppableInstance | null {
    const hf = this.terrain.getHeightfield();
    const y = hf.sampleHeight(x, z);
    if (!this.isPlacementValid(typeId, x, y, z)) return null;

    const spec = PLOPPABLE_SPECS[typeId];
    const inst: PloppableInstance = {
      id: this.nextId++,
      typeId,
      x: Math.round(x),
      y,
      z: Math.round(z),
      yaw,
    };
    this.instances.push(inst);
    this.foliage.eraseTreesInCircle(inst.x, inst.z, spec.footprintRadius + 4);
    return inst;
  }

  private sampleWaterDepth(x: number, z: number): number {
    const { data, resolution } = this.terrain.getWaterData();
    const u = (x + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    const v = (z + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
    const gx = Math.min(resolution - 1, Math.max(0, Math.round(u * (resolution - 1))));
    const gz = Math.min(resolution - 1, Math.max(0, Math.round(v * (resolution - 1))));
    return data[(gz * resolution + gx) * 4 + 1] ?? 0;
  }

  private isPlacementValid(typeId: PloppableTypeId, x: number, y: number, z: number): boolean {
    const spec = PLOPPABLE_SPECS[typeId];
    if (
      Math.abs(x) > MAP_HALF_SIZE_METERS - spec.footprintRadius - 12 ||
      Math.abs(z) > MAP_HALF_SIZE_METERS - spec.footprintRadius - 12
    ) {
      return false;
    }
    if (y < this.seaLevel + 0.8 || this.sampleWaterDepth(x, z) > 0.25) return false;
    if (this.terrain.getHeightfield().sampleSlopeDeg(x, z) > spec.maxSlopeDeg) return false;

    for (const existing of this.instances) {
      const otherSpec = PLOPPABLE_SPECS[existing.typeId];
      const minDist = spec.footprintRadius + otherSpec.footprintRadius * 0.85;
      if (Math.hypot(existing.x - x, existing.z - z) < minDist) {
        return false;
      }
    }
    return true;
  }

  private raycastPointer(clientX: number, clientY: number): TerrainRayHit | null {
    if (!this.domElement) return null;
    const rect = this.domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return raycastHeightfield(this.raycaster.ray, this.terrain.getHeightfield(), this.seaLevel);
  }

  private refreshGhost(hit: TerrainRayHit): void {
    if (this.settings.activeTool !== 'plop') {
      this.ploppableRenderer.clearGhost();
      return;
    }
    const valid = this.isPlacementValid(
      this.settings.ploppableTypeId,
      hit.point.x,
      hit.elevation,
      hit.point.z,
    );
    this.ploppableRenderer.updateGhost(
      this.settings.ploppableTypeId,
      hit.point.x,
      hit.elevation,
      hit.point.z,
      this.settings.ploppableYawRad,
      valid,
    );
  }

  private tryRemoveAt(x: number, z: number): boolean {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < this.instances.length; i++) {
      const inst = this.instances[i]!;
      const spec = PLOPPABLE_SPECS[inst.typeId];
      const d = Math.hypot(inst.x - x, inst.z - z);
      if (d <= Math.max(spec.footprintRadius * 1.25, 24) && d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return false;

    const prev = this.getInstances();
    const removed = this.instances[bestIdx]!;
    const next = prev.filter((item) => item.id !== removed.id);

    this.commandStack.execute({
      label: `Remove ${PLOPPABLE_SPECS[removed.typeId].shortLabel}`,
      execute: () => {
        this.setInstances(next);
        this.hooks.onPloppablesChanged?.(this.getInstances());
      },
      undo: () => {
        this.setInstances(prev);
        this.hooks.onPloppablesChanged?.(this.getInstances());
      },
    });
    return true;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || event.shiftKey) return;
    const tool = this.settings.activeTool;
    if (tool !== 'plop' && tool !== 'bulldoze') return;

    const hit = this.raycastPointer(event.clientX, event.clientY);
    if (!hit) return;
    this.lastHit = hit;

    // Bulldoze tool or Alt+Click in Plop mode removes existing landmarks
    if (tool === 'bulldoze' || event.altKey) {
      this.tryRemoveAt(hit.point.x, hit.point.z);
      return;
    }

    const typeId = this.settings.ploppableTypeId;
    if (!this.isPlacementValid(typeId, hit.point.x, hit.elevation, hit.point.z)) return;

    const spec = PLOPPABLE_SPECS[typeId];
    const prev = this.getInstances();
    const created: PloppableInstance = {
      id: this.nextId++,
      typeId,
      x: Math.round(hit.point.x),
      y: hit.elevation,
      z: Math.round(hit.point.z),
      yaw: this.settings.ploppableYawRad,
    };
    const next = [...prev, created];

    const clearedTrees: TreeRecord[] = this.foliage.eraseTreesInCircle(
      created.x,
      created.z,
      spec.footprintRadius + 4,
    );
    const clearedIds = new Set(clearedTrees.map((t) => t.id));

    this.setInstances(next);
    this.hooks.onPloppablesChanged?.(this.getInstances());
    if (clearedTrees.length > 0) {
      this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
    }
    this.hooks.onPlacedSound?.();

    this.commandStack.record({
      label: `Place ${spec.shortLabel}`,
      execute: () => {
        if (clearedTrees.length > 0) {
          this.foliage.removeTreesByIds(clearedIds);
          this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
        }
        this.setInstances(next);
        this.hooks.onPloppablesChanged?.(this.getInstances());
      },
      undo: () => {
        if (clearedTrees.length > 0) {
          this.foliage.addTrees(clearedTrees);
          this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
        }
        this.setInstances(prev);
        this.hooks.onPloppablesChanged?.(this.getInstances());
      },
    });

    this.refreshGhost(hit);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.settings.activeTool !== 'plop') return;
    const hit = this.raycastPointer(event.clientX, event.clientY);
    this.lastHit = hit;
    if (hit) this.refreshGhost(hit);
    else this.ploppableRenderer.clearGhost();
  };

  private readonly onPointerLeave = (): void => {
    this.ploppableRenderer.clearGhost();
  };

  public dispose(): void {
    this.detach();
  }
}
