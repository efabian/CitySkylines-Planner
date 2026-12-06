import * as THREE from 'three';
import type { CommandStack } from '../core/commandStack';
import { raycastHeightfield, type TerrainRayHit } from '../render/raycaster';
import type { TerrainRenderer } from '../render/terrainRenderer';
import type { ZoneGrid } from '../zoning/zoneGrid';
import { ZONE_TYPES, type ZoneTypeId } from '../zoning/zoneTypes';
import type { ToolSettings } from './types';

export interface ZoneToolHooks {
  onZonesMutated?: (animateRise: boolean) => void;
}

const RETICLE_SEGS = 48;

/**
 * Interactive Cities: Skylines Roadside Zoning Tool:
 * - Brush mode: drag to paint or clear 8m×8m roadside zone cells
 * - Fill mode: click any cell to flood-fill the entire contiguous roadside flank
 * - Hold Alt to de-zone instantaneously
 * - Records compact per-cell Undo/Redo commands in CommandStack
 */
export class ZoneToolController {
  public readonly overlayGroup = new THREE.Group();

  private readonly camera: THREE.PerspectiveCamera;
  private readonly terrain: TerrainRenderer;
  private readonly zoneGrid: ZoneGrid;
  private readonly commandStack: CommandStack;
  private readonly hooks: ZoneToolHooks;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly reticlePositions: Float32Array;
  private readonly reticleRing: THREE.LineLoop;
  private readonly reticleMaterial: THREE.LineBasicMaterial;

  private domElement: HTMLElement | null = null;
  private settings: ToolSettings;
  private seaLevel = 0;

  private isPainting = false;
  private altHeld = false;
  private lastHit: TerrainRayHit | null = null;
  private strokeChanges = new Map<string, { prev: ZoneTypeId; next: ZoneTypeId }>();

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    terrain: TerrainRenderer,
    zoneGrid: ZoneGrid,
    commandStack: CommandStack,
    initialSettings: ToolSettings,
    hooks: ZoneToolHooks = {},
  ) {
    this.camera = camera;
    this.terrain = terrain;
    this.zoneGrid = zoneGrid;
    this.commandStack = commandStack;
    this.settings = { ...initialSettings };
    this.hooks = hooks;

    this.reticlePositions = new Float32Array(RETICLE_SEGS * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.reticlePositions, 3));
    this.reticleMaterial = new THREE.LineBasicMaterial({
      color: '#4ade80',
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.reticleRing = new THREE.LineLoop(geo, this.reticleMaterial);
    this.reticleRing.visible = false;
    this.reticleRing.renderOrder = 22;
    this.overlayGroup.add(this.reticleRing);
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
    this.isPainting = false;
    this.reticleRing.visible = false;
  }

  public setSettings(next: ToolSettings): void {
    this.settings = { ...next };
    if (next.activeTool !== 'zone') {
      this.isPainting = false;
      this.reticleRing.visible = false;
    } else if (this.lastHit) {
      this.refreshReticle(this.lastHit);
    }
  }

  public setSeaLevel(seaLevel: number): void {
    this.seaLevel = seaLevel;
  }

  private getEffectiveZone(): ZoneTypeId {
    return this.altHeld ? 'none' : this.settings.zoneTypeId;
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

  private refreshReticle(hit: TerrainRayHit | null): void {
    if (!hit || this.settings.activeTool !== 'zone') {
      this.reticleRing.visible = false;
      return;
    }

    const radius =
      this.settings.zonePaintMode === 'fill' ? 14 : Math.max(16, Math.min(220, this.settings.brushRadius));
    const hf = this.terrain.getHeightfield();
    const cx = hit.point.x;
    const cz = hit.point.z;

    for (let i = 0; i < RETICLE_SEGS; i++) {
      const a = (i / RETICLE_SEGS) * Math.PI * 2;
      const px = cx + Math.cos(a) * radius;
      const pz = cz + Math.sin(a) * radius;
      const py = Math.max(hf.sampleHeight(px, pz), this.seaLevel) + 1.0;
      this.reticlePositions[i * 3] = px;
      this.reticlePositions[i * 3 + 1] = py;
      this.reticlePositions[i * 3 + 2] = pz;
    }
    this.reticleRing.geometry.attributes['position']!.needsUpdate = true;
    const zone = this.getEffectiveZone();
    this.reticleMaterial.color.set(zone === 'none' ? '#f87171' : ZONE_TYPES[zone].colorHex);
    this.reticleRing.visible = true;
  }

  private recordChanges(changes: Array<{ id: string; prev: ZoneTypeId; next: ZoneTypeId }>): void {
    for (const ch of changes) {
      const existing = this.strokeChanges.get(ch.id);
      if (existing) {
        existing.next = ch.next;
      } else {
        this.strokeChanges.set(ch.id, { prev: ch.prev, next: ch.next });
      }
    }
  }

  private commitStroke(): void {
    if (this.strokeChanges.size === 0) return;

    const entries = Array.from(this.strokeChanges.entries());
    this.strokeChanges.clear();

    const forward = entries.map(([id, pair]) => ({ id, zoneType: pair.next }));
    const backward = entries.map(([id, pair]) => ({ id, zoneType: pair.prev }));
    const zoneLabel = ZONE_TYPES[entries[0]![1].next].shortLabel;

    this.commandStack.record({
      label: `Zone ${zoneLabel} (${entries.length} cells)`,
      execute: () => {
        this.zoneGrid.applyChanges(forward);
        this.hooks.onZonesMutated?.(true);
      },
      undo: () => {
        this.zoneGrid.applyChanges(backward);
        this.hooks.onZonesMutated?.(false);
      },
    });

    this.hooks.onZonesMutated?.(true);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.settings.activeTool !== 'zone') return;
    if (event.button !== 0 || event.shiftKey) return;

    this.altHeld = event.altKey;
    const hit = this.raycastPointer(event.clientX, event.clientY);
    if (!hit) return;
    this.lastHit = hit;
    this.refreshReticle(hit);

    const targetZone = this.getEffectiveZone();

    if (this.settings.zonePaintMode === 'fill') {
      const changes = this.zoneGrid.fillBlockAt(hit.point.x, hit.point.z, targetZone);
      if (changes.length > 0) {
        this.strokeChanges.clear();
        this.recordChanges(changes);
        this.commitStroke();
      }
      return;
    }

    this.isPainting = true;
    this.strokeChanges.clear();
    const radius = Math.max(16, Math.min(220, this.settings.brushRadius));
    const changes = this.zoneGrid.paintInCircle(hit.point.x, hit.point.z, radius, targetZone);
    if (changes.length > 0) {
      this.recordChanges(changes);
      this.hooks.onZonesMutated?.(false);
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.settings.activeTool !== 'zone') return;
    this.altHeld = event.altKey;
    const hit = this.raycastPointer(event.clientX, event.clientY);
    this.lastHit = hit;
    this.refreshReticle(hit);

    if (this.isPainting && hit && this.settings.zonePaintMode === 'brush') {
      const radius = Math.max(16, Math.min(220, this.settings.brushRadius));
      const changes = this.zoneGrid.paintInCircle(
        hit.point.x,
        hit.point.z,
        radius,
        this.getEffectiveZone(),
      );
      if (changes.length > 0) {
        this.recordChanges(changes);
        this.hooks.onZonesMutated?.(false);
      }
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button === 0 && this.isPainting) {
      this.isPainting = false;
      this.commitStroke();
    }
  };

  private readonly onPointerLeave = (): void => {
    if (!this.isPainting) {
      this.reticleRing.visible = false;
    }
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Alt') {
      this.altHeld = true;
      this.refreshReticle(this.lastHit);
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Alt') {
      this.altHeld = false;
      this.refreshReticle(this.lastHit);
    }
  };

  public dispose(scene: THREE.Scene): void {
    this.detach();
    scene.remove(this.overlayGroup);
    this.reticleRing.geometry.dispose();
    this.reticleMaterial.dispose();
  }
}
