import * as THREE from 'three';
import type { FoliageSystem, TreeRecord } from '../buildings/foliageSystem';
import type { CommandStack } from '../core/commandStack';
import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import {
  applySubRectFloat32,
  applySubRectUint8,
  extractSubRectFloat32,
  extractSubRectUint8,
  type GridRect,
} from '../map/heightfield';
import type { WaterSourceSpec } from '../map/types';
import { raycastHeightfield, type TerrainRayHit } from '../render/raycaster';
import type { TerrainRenderer } from '../render/terrainRenderer';
import type { HoverTelemetry, ToolSettings } from './types';
import { applyResourceBrush, applyTerraformBrush, unionRect } from './terrainBrushes';

export interface EditorControllerHooks {
  onHoverChange?: (hover: HoverTelemetry) => void;
  onTerrainStrokeCommitted?: (dirtyRect: GridRect, patch: Float32Array) => void;
  onWaterSourcesChanged?: (sources: WaterSourceSpec[]) => void;
  onTreeCountChanged?: (count: number) => void;
}

const RETICLE_SEGMENTS = 64;

/**
 * Interactive Phase 2 Map Editor Controller:
 * - Left-click/drag applies the active tool (Terraform, Water Source, Resource, Foliage)
 * - Right-drag / Middle-drag / Shift+Left / Scroll remain owned by CameraRig
 * - Draws a terrain-conforming 3D brush ring, slope ramp preview, and water source markers
 * - Records compact delta Undo/Redo commands into CommandStack
 */
export class EditorController {
  public readonly overlayGroup = new THREE.Group();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly terrain: TerrainRenderer;
  private readonly foliage: FoliageSystem;
  private readonly commandStack: CommandStack;
  private readonly hooks: EditorControllerHooks;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();

  private readonly reticleRing: THREE.LineLoop;
  private readonly reticlePositions: Float32Array;
  private readonly reticleMaterial: THREE.LineBasicMaterial;
  private readonly slopeLine: THREE.Line;
  private readonly slopeLinePositions: Float32Array;
  private readonly waterMarkersGroup = new THREE.Group();

  private domElement: HTMLElement | null = null;
  private settings: ToolSettings;
  private seaLevel = 0;
  private waterSources: WaterSourceSpec[] = [];

  private currentHit: TerrainRayHit | null = null;
  private isPrimaryDown = false;
  private altHeld = false;
  private hoverThrottleMs = 0;

  // Stroke accumulation for compact single-command Undo/Redo
  private strokeBaseHeights: Float32Array | null = null;
  private strokeBaseResources: Uint8Array | null = null;
  private strokeDirtyRect: GridRect | null = null;
  private strokeLevelTargetY: number | null = null;
  private slopeAnchor: { x: number; y: number; z: number } | null = null;
  private strokeAddedTrees: TreeRecord[] = [];
  private strokeRemovedTrees: TreeRecord[] = [];

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    terrain: TerrainRenderer,
    foliage: FoliageSystem,
    commandStack: CommandStack,
    initialSettings: ToolSettings,
    hooks: EditorControllerHooks = {},
  ) {
    this.renderer = renderer;
    this.camera = camera;
    this.terrain = terrain;
    this.foliage = foliage;
    this.commandStack = commandStack;
    this.settings = { ...initialSettings };
    this.hooks = hooks;

    this.overlayGroup.name = 'EditorToolOverlays';

    // Terrain-conforming circular brush reticle
    this.reticlePositions = new Float32Array(RETICLE_SEGMENTS * 3);
    const ringGeo = new THREE.BufferGeometry();
    ringGeo.setAttribute('position', new THREE.BufferAttribute(this.reticlePositions, 3));
    this.reticleMaterial = new THREE.LineBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.reticleRing = new THREE.LineLoop(ringGeo, this.reticleMaterial);
    this.reticleRing.visible = false;
    this.reticleRing.renderOrder = 20;
    this.overlayGroup.add(this.reticleRing);

    // Slope ramp guide line
    this.slopeLinePositions = new Float32Array(24 * 3);
    const slopeGeo = new THREE.BufferGeometry();
    slopeGeo.setAttribute('position', new THREE.BufferAttribute(this.slopeLinePositions, 3));
    const slopeMat = new THREE.LineBasicMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.slopeLine = new THREE.Line(slopeGeo, slopeMat);
    this.slopeLine.visible = false;
    this.slopeLine.renderOrder = 21;
    this.overlayGroup.add(this.slopeLine);

    this.overlayGroup.add(this.waterMarkersGroup);
    scene.add(this.overlayGroup);
  }

  public attach(element: HTMLElement): void {
    this.detach();
    this.domElement = element;
    element.addEventListener('pointerdown', this.onPointerDown);
    element.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    element.addEventListener('pointerleave', this.onPointerLeave);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  public detach(): void {
    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this.onPointerDown);
      this.domElement.removeEventListener('pointermove', this.onPointerMove);
      this.domElement.removeEventListener('pointerleave', this.onPointerLeave);
      this.domElement = null;
    }
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.isPrimaryDown = false;
  }

  public setSettings(next: ToolSettings): void {
    const prevTool = this.settings.activeTool;
    this.settings = { ...next };
    if (prevTool !== next.activeTool) {
      this.slopeAnchor = null;
      this.slopeLine.visible = false;
    }
    this.rebuildWaterSourceMarkers();
    this.refreshReticleVisual();
  }

  public setSeaLevel(seaLevel: number): void {
    this.seaLevel = seaLevel;
  }

  public setWaterSources(sources: WaterSourceSpec[]): void {
    this.waterSources = sources.map((s) => ({ ...s }));
    this.rebuildWaterSourceMarkers();
  }

  public getWaterSources(): WaterSourceSpec[] {
    return this.waterSources.map((s) => ({ ...s }));
  }

  /**
   * Called each frame by SceneManager to continuously apply held brushes smoothly.
   */
  public update(deltaSec: number): void {
    if (!this.isPrimaryDown || !this.currentHit) return;

    const tool = this.settings.activeTool;
    if (tool === 'terraform') {
      this.applyActiveTerraformStep(deltaSec);
    } else if (tool === 'resource') {
      this.applyActiveResourceStep(deltaSec);
    } else if (tool === 'foliage') {
      this.applyActiveFoliageStep();
    }
  }

  private sampleWaterDepthAt(worldX: number, worldZ: number): number {
    const { data, resolution } = this.terrain.getWaterData();
    const u = (worldX + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    const v = (worldZ + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
    const gx = Math.min(resolution - 1, Math.max(0, Math.round(u * (resolution - 1))));
    const gz = Math.min(resolution - 1, Math.max(0, Math.round(v * (resolution - 1))));
    return data[(gz * resolution + gx) * 4 + 1] ?? 0;
  }

  private updateRayHit(clientX: number, clientY: number): TerrainRayHit | null {
    if (!this.domElement) return null;
    const rect = this.domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = raycastHeightfield(this.raycaster.ray, this.terrain.getHeightfield(), this.seaLevel);
    this.currentHit = hit;
    this.refreshReticleVisual();

    const now = performance.now();
    if (now - this.hoverThrottleMs > 50) {
      this.hoverThrottleMs = now;
      if (hit) {
        this.hooks.onHoverChange?.({
          active: true,
          x: hit.point.x,
          z: hit.point.z,
          elevation: hit.elevation,
          slopeDeg: hit.slopeDeg,
          waterDepth: this.sampleWaterDepthAt(hit.point.x, hit.point.z),
        });
      } else {
        this.hooks.onHoverChange?.({
          active: false,
          x: 0,
          z: 0,
          elevation: 0,
          slopeDeg: 0,
          waterDepth: 0,
        });
      }
    }

    return hit;
  }

  private refreshReticleVisual(): void {
    const tool = this.settings.activeTool;
    if (
      !this.currentHit ||
      tool === 'inspect' ||
      tool === 'roads' ||
      tool === 'bulldoze' ||
      tool === 'zone' ||
      tool === 'plop'
    ) {
      this.reticleRing.visible = false;
      this.slopeLine.visible = false;
      return;
    }

    const radius =
      tool === 'water-source' ? this.settings.waterSourceRadius : this.settings.brushRadius;
    const hf = this.terrain.getHeightfield();
    const cx = this.currentHit.point.x;
    const cz = this.currentHit.point.z;

    for (let i = 0; i < RETICLE_SEGMENTS; i++) {
      const a = (i / RETICLE_SEGMENTS) * Math.PI * 2;
      const px = cx + Math.cos(a) * radius;
      const pz = cz + Math.sin(a) * radius;
      const py = Math.max(hf.sampleHeight(px, pz), this.seaLevel) + 1.1;
      this.reticlePositions[i * 3] = px;
      this.reticlePositions[i * 3 + 1] = py;
      this.reticlePositions[i * 3 + 2] = pz;
    }
    this.reticleRing.geometry.attributes['position']!.needsUpdate = true;
    this.reticleRing.visible = true;

    // Color-code reticle by active mode
    if (tool === 'water-source') {
      this.reticleMaterial.color.set(this.altHeld ? '#f87171' : '#22d3ee');
    } else if (tool === 'foliage') {
      this.reticleMaterial.color.set(
        this.settings.foliageErase || this.altHeld ? '#f87171' : '#4ade80',
      );
    } else if (tool === 'resource') {
      this.reticleMaterial.color.set(
        this.settings.resourceErase || this.altHeld ? '#f87171' : '#fbbf24',
      );
    } else if (this.settings.terraformBrush === 'lower' || (this.settings.terraformBrush === 'raise' && this.altHeld)) {
      this.reticleMaterial.color.set('#fb923c');
    } else {
      this.reticleMaterial.color.set('#38bdf8');
    }

    // Slope ramp preview line
    if (tool === 'terraform' && this.settings.terraformBrush === 'slope' && this.slopeAnchor) {
      const steps = 24;
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1);
        const px = this.slopeAnchor.x + (cx - this.slopeAnchor.x) * t;
        const pz = this.slopeAnchor.z + (cz - this.slopeAnchor.z) * t;
        const py = Math.max(hf.sampleHeight(px, pz), this.seaLevel) + 1.8;
        this.slopeLinePositions[i * 3] = px;
        this.slopeLinePositions[i * 3 + 1] = py;
        this.slopeLinePositions[i * 3 + 2] = pz;
      }
      this.slopeLine.geometry.attributes['position']!.needsUpdate = true;
      this.slopeLine.visible = true;
    } else {
      this.slopeLine.visible = false;
    }
  }

  private rebuildWaterSourceMarkers(): void {
    while (this.waterMarkersGroup.children.length > 0) {
      const child = this.waterMarkersGroup.children.pop()!;
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }

    if (this.settings.activeTool !== 'water-source') {
      this.waterMarkersGroup.visible = false;
      return;
    }

    this.waterMarkersGroup.visible = true;
    const hf = this.terrain.getHeightfield();

    for (const src of this.waterSources) {
      const groundY = hf.sampleHeight(src.x, src.z);
      const colHeight = Math.max(6, src.targetLevel - groundY + 12);

      // Translucent cyan water column showing spring emitter radius and target water elevation
      const cylGeo = new THREE.CylinderGeometry(src.radius, src.radius, colHeight, 32, 1, true);
      const cylMat = new THREE.MeshBasicMaterial({
        color: '#22d3ee',
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const cyl = new THREE.Mesh(cylGeo, cylMat);
      cyl.position.set(src.x, groundY + colHeight * 0.5 - 4, src.z);
      this.waterMarkersGroup.add(cyl);

      // Target level disc cap
      const discGeo = new THREE.CircleGeometry(src.radius, 32);
      discGeo.rotateX(-Math.PI / 2);
      const discMat = new THREE.MeshBasicMaterial({
        color: '#67e8f9',
        transparent: true,
        opacity: 0.36,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.set(src.x, src.targetLevel + 0.4, src.z);
      this.waterMarkersGroup.add(disc);
    }
  }

  private applyActiveTerraformStep(deltaSec: number): void {
    if (!this.currentHit) return;
    const hf = this.terrain.getHeightfield();
    let brush = this.settings.terraformBrush;
    if (this.altHeld && brush === 'raise') brush = 'lower';
    else if (this.altHeld && brush === 'lower') brush = 'raise';

    const dirty = applyTerraformBrush(hf, {
      brush,
      worldX: this.currentHit.point.x,
      worldZ: this.currentHit.point.z,
      radiusMeters: this.settings.brushRadius,
      strength: this.settings.brushStrength,
      deltaSec,
      levelTargetY: this.strokeLevelTargetY ?? undefined,
      slopeAnchor: this.slopeAnchor ?? undefined,
    });

    if (dirty) {
      this.strokeDirtyRect = unionRect(this.strokeDirtyRect, dirty);
      this.terrain.syncDirtyHeightRect(this.renderer, dirty);

      // Keep trees snapped smoothly to newly sculpted hills
      const spacing = hf.cellSpacing;
      const minX = -MAP_HALF_SIZE_METERS + dirty.x0 * spacing;
      const maxX = -MAP_HALF_SIZE_METERS + dirty.x1 * spacing;
      const minZ = -MAP_HALF_SIZE_METERS + dirty.z0 * spacing;
      const maxZ = -MAP_HALF_SIZE_METERS + dirty.z1 * spacing;
      this.foliage.syncElevationsInBounds(minX, minZ, maxX, maxZ, hf, this.seaLevel);
      this.refreshReticleVisual();
    }
  }

  private applyActiveResourceStep(deltaSec: number): void {
    if (!this.currentHit) return;
    const { data, resolution } = this.terrain.getResourceData();
    const erase = this.settings.resourceErase || this.altHeld;

    const dirty = applyResourceBrush(
      data,
      resolution,
      this.currentHit.point.x,
      this.currentHit.point.z,
      this.settings.brushRadius,
      this.settings.brushStrength,
      this.settings.resourceBrush,
      erase,
      deltaSec,
    );

    if (dirty) {
      this.strokeDirtyRect = unionRect(this.strokeDirtyRect, dirty);
      this.terrain.syncDirtyResourceRect(this.renderer, dirty);
    }
  }

  private applyActiveFoliageStep(): void {
    if (!this.currentHit) return;
    const erase = this.settings.foliageErase || this.altHeld;

    if (erase) {
      const removed = this.foliage.eraseTreesInCircle(
        this.currentHit.point.x,
        this.currentHit.point.z,
        this.settings.brushRadius,
      );
      if (removed.length > 0) {
        this.strokeRemovedTrees.push(...removed);
        this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
      }
    } else {
      const added = this.foliage.paintTreesInCircle(
        this.currentHit.point.x,
        this.currentHit.point.z,
        this.settings.brushRadius,
        this.settings.brushStrength,
        this.settings.foliageSpecies,
        this.terrain.getHeightfield(),
        this.seaLevel,
      );
      if (added.length > 0) {
        this.strokeAddedTrees.push(...added);
        this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
      }
    }
  }

  private handleWaterSourceClick(hit: TerrainRayHit, removeMode: boolean): void {
    const prevSources = this.waterSources.map((s) => ({ ...s }));
    let nextSources: WaterSourceSpec[];
    let label: string;

    if (removeMode) {
      // Remove closest water source within click radius
      let closestIdx = -1;
      let closestDist = Infinity;
      for (let i = 0; i < this.waterSources.length; i++) {
        const s = this.waterSources[i]!;
        const d = Math.hypot(s.x - hit.point.x, s.z - hit.point.z);
        if (d < Math.max(s.radius * 1.4, 180) && d < closestDist) {
          closestDist = d;
          closestIdx = i;
        }
      }
      if (closestIdx < 0) return;
      nextSources = prevSources.filter((_, idx) => idx !== closestIdx);
      label = 'Remove Water Source';
    } else {
      const groundY = this.terrain.getHeightfield().sampleHeight(hit.point.x, hit.point.z);
      const newSrc: WaterSourceSpec = {
        x: Math.round(hit.point.x),
        z: Math.round(hit.point.z),
        radius: this.settings.waterSourceRadius,
        targetLevel: Math.round(
          Math.max(groundY, this.seaLevel) + this.settings.waterSourceHeadMeters,
        ),
        strength: 0.78,
      };
      nextSources = [...prevSources, newSrc];
      label = 'Add Water Source';
    }

    this.commandStack.execute({
      label,
      execute: () => {
        this.setWaterSources(nextSources);
        this.hooks.onWaterSourcesChanged?.(this.getWaterSources());
      },
      undo: () => {
        this.setWaterSources(prevSources);
        this.hooks.onWaterSourcesChanged?.(this.getWaterSources());
      },
    });
  }

  private finishStroke(): void {
    if (!this.isPrimaryDown) return;
    this.isPrimaryDown = false;

    const tool = this.settings.activeTool;

    if (tool === 'terraform' && this.strokeDirtyRect && this.strokeBaseHeights) {
      const rect = { ...this.strokeDirtyRect };
      const hf = this.terrain.getHeightfield();
      const res = hf.resolution;
      const beforePatch = extractSubRectFloat32(this.strokeBaseHeights, res, rect);
      const afterPatch = extractSubRectFloat32(hf.heights, res, rect);
      const brushName = this.settings.terraformBrush;

      const applyPatch = (patch: Float32Array) => {
        const curHf = this.terrain.getHeightfield();
        applySubRectFloat32(curHf.heights, curHf.resolution, rect, patch);
        this.terrain.syncDirtyHeightRect(this.renderer, rect);
        const spacing = curHf.cellSpacing;
        this.foliage.syncElevationsInBounds(
          -MAP_HALF_SIZE_METERS + rect.x0 * spacing,
          -MAP_HALF_SIZE_METERS + rect.z0 * spacing,
          -MAP_HALF_SIZE_METERS + rect.x1 * spacing,
          -MAP_HALF_SIZE_METERS + rect.z1 * spacing,
          curHf,
          this.seaLevel,
        );
        this.hooks.onTerrainStrokeCommitted?.(rect, new Float32Array(patch));
      };

      this.commandStack.record({
        label: `Terraform (${brushName})`,
        execute: () => applyPatch(afterPatch),
        undo: () => applyPatch(beforePatch),
      });

      this.hooks.onTerrainStrokeCommitted?.(rect, new Float32Array(afterPatch));
    } else if (tool === 'resource' && this.strokeDirtyRect && this.strokeBaseResources) {
      const rect = { ...this.strokeDirtyRect };
      const { data, resolution } = this.terrain.getResourceData();
      const beforePatch = extractSubRectUint8(this.strokeBaseResources, resolution, rect, 4);
      const afterPatch = extractSubRectUint8(data, resolution, rect, 4);
      const resName = this.settings.resourceBrush;

      const applyPatch = (patch: Uint8Array) => {
        const current = this.terrain.getResourceData();
        applySubRectUint8(current.data, current.resolution, rect, patch, 4);
        this.terrain.syncDirtyResourceRect(this.renderer, rect);
      };

      this.commandStack.record({
        label: `Paint Resource (${resName})`,
        execute: () => applyPatch(afterPatch),
        undo: () => applyPatch(beforePatch),
      });
    } else if (tool === 'foliage') {
      if (this.strokeAddedTrees.length > 0) {
        const added = [...this.strokeAddedTrees];
        const ids = new Set(added.map((t) => t.id));
        this.commandStack.record({
          label: `Plant ${added.length} Trees`,
          execute: () => {
            this.foliage.addTrees(added);
            this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
          },
          undo: () => {
            this.foliage.removeTreesByIds(ids);
            this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
          },
        });
      } else if (this.strokeRemovedTrees.length > 0) {
        const removed = [...this.strokeRemovedTrees];
        const ids = new Set(removed.map((t) => t.id));
        this.commandStack.record({
          label: `Clear ${removed.length} Trees`,
          execute: () => {
            this.foliage.removeTreesByIds(ids);
            this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
          },
          undo: () => {
            this.foliage.addTrees(removed);
            this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
          },
        });
      }
    }

    this.strokeBaseHeights = null;
    this.strokeBaseResources = null;
    this.strokeDirtyRect = null;
    this.strokeLevelTargetY = null;
    this.slopeAnchor = null;
    this.slopeLine.visible = false;
    this.strokeAddedTrees = [];
    this.strokeRemovedTrees = [];
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Only intercept primary left click without Shift (Shift+Left pans CameraRig)
    if (event.button !== 0 || event.shiftKey) return;
    const tool = this.settings.activeTool;
    if (
      tool === 'inspect' ||
      tool === 'roads' ||
      tool === 'bulldoze' ||
      tool === 'zone' ||
      tool === 'plop'
    ) {
      return;
    }

    this.altHeld = event.altKey;
    const hit = this.updateRayHit(event.clientX, event.clientY);
    if (!hit) return;

    if (tool === 'water-source') {
      this.handleWaterSourceClick(hit, event.altKey);
      return;
    }

    this.isPrimaryDown = true;
    this.strokeDirtyRect = null;

    if (tool === 'terraform') {
      const hf = this.terrain.getHeightfield();
      this.strokeBaseHeights = new Float32Array(hf.heights);
      this.strokeLevelTargetY = hit.elevation;
      if (this.settings.terraformBrush === 'slope') {
        this.slopeAnchor = { x: hit.point.x, y: hit.elevation, z: hit.point.z };
      } else {
        this.applyActiveTerraformStep(0.025);
      }
    } else if (tool === 'resource') {
      this.strokeBaseResources = new Uint8Array(this.terrain.getResourceData().data);
      this.applyActiveResourceStep(0.03);
    } else if (tool === 'foliage') {
      this.strokeAddedTrees = [];
      this.strokeRemovedTrees = [];
      this.applyActiveFoliageStep();
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    this.altHeld = event.altKey;
    this.updateRayHit(event.clientX, event.clientY);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button === 0 && this.isPrimaryDown) {
      this.finishStroke();
    }
  };

  private readonly onPointerLeave = (): void => {
    if (!this.isPrimaryDown) {
      this.currentHit = null;
      this.reticleRing.visible = false;
      this.hooks.onHoverChange?.({
        active: false,
        x: 0,
        z: 0,
        elevation: 0,
        slopeDeg: 0,
        waterDepth: 0,
      });
    }
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Alt') {
      this.altHeld = true;
      this.refreshReticleVisual();
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Alt') {
      this.altHeld = false;
      this.refreshReticleVisual();
    }
  };

  public dispose(scene: THREE.Scene): void {
    this.detach();
    this.setWaterSources([]);
    scene.remove(this.overlayGroup);
    this.reticleRing.geometry.dispose();
    this.reticleMaterial.dispose();
    this.slopeLine.geometry.dispose();
    (this.slopeLine.material as THREE.Material).dispose();
  }
}
