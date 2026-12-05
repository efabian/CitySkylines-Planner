import * as THREE from 'three';
import type { FoliageSystem, TreeRecord } from '../buildings/foliageSystem';
import type { CommandStack } from '../core/commandStack';
import { CELL_SIZE_METERS, MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import {
  applySubRectFloat32,
  extractSubRectFloat32,
  type GridRect,
} from '../map/heightfield';
import {
  evalBezierTangent2D,
  makeQuadraticCurveBezier,
  makeStraightBezier,
  makeTangentBezier,
  type CubicBezier2D,
  type Vec2,
} from '../network/bezier';
import type { RoadGraph, SerializedRoadGraph } from '../network/roadGraph';
import { ROAD_TYPES, type RoadElevationMode } from '../network/roadTypes';
import { resolveRoadSnap, type SnapResult } from '../network/snapping';
import { clearTreesAlongRoad, gradeTerrainAlongRoad } from '../network/terrainGrading';
import { raycastHeightfield, type TerrainRayHit } from '../render/raycaster';
import type { RoadRenderer } from '../render/roadRenderer';
import type { TerrainRenderer } from '../render/terrainRenderer';
import type { RoadDraftTelemetry, ToolSettings } from './types';

interface AnchorPoint {
  point: Vec2;
  y: number;
  elevationOffset: number;
  nodeId?: number;
  segmentId?: number;
  segmentT?: number;
}

export interface RoadToolHooks {
  onRoadDraftChange?: (draft: RoadDraftTelemetry) => void;
  onRoadGraphChanged?: (nodeCount: number, segmentCount: number) => void;
  onTerrainGraded?: (rect: GridRect, patch: Float32Array) => void;
  onTreeCountChanged?: (count: number) => void;
}

const EMPTY_DRAFT: RoadDraftTelemetry = {
  active: false,
  valid: true,
  reason: null,
  lengthMeters: 0,
  cells: 0,
  mode: 'ground',
  elevationOffset: 0,
  snapKind: 'none',
  stepHint: '',
};

/**
 * Interactive Road Construction, Upgrade & Bulldoze controller:
 * - Straight (2-click chained), Curve (3-click quadratic->cubic Bezier), Freeform (C1 tangent), Upgrade, Bulldoze
 * - Priority snapping to nodes, auto-splitting segments, 90°/45° guides & 8m cell lengths
 * - PageUp/PageDown elevation stepping -> automatic ground / bridge / tunnel transitions
 * - Atomic Undo/Redo recording graph topology + cut-and-fill terrain grading + cleared trees together
 */
export class RoadToolController {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly terrain: TerrainRenderer;
  private readonly foliage: FoliageSystem;
  private readonly roadGraph: RoadGraph;
  private readonly roadRenderer: RoadRenderer;
  private readonly commandStack: CommandStack;
  private readonly hooks: RoadToolHooks;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();

  private domElement: HTMLElement | null = null;
  private settings: ToolSettings;
  private seaLevel = 0;

  private startAnchor: AnchorPoint | null = null;
  private bendPoint: { point: Vec2; y: number } | null = null;
  private lastChainTangent: Vec2 | null = null;
  private lastHit: TerrainRayHit | null = null;

  constructor(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    terrain: TerrainRenderer,
    foliage: FoliageSystem,
    roadGraph: RoadGraph,
    roadRenderer: RoadRenderer,
    commandStack: CommandStack,
    initialSettings: ToolSettings,
    hooks: RoadToolHooks = {},
  ) {
    this.renderer = renderer;
    this.camera = camera;
    this.terrain = terrain;
    this.foliage = foliage;
    this.roadGraph = roadGraph;
    this.roadRenderer = roadRenderer;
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
    this.cancelDraft();
  }

  public setSettings(next: ToolSettings): void {
    const toolChanged = next.activeTool !== this.settings.activeTool;
    const modeChanged = next.roadDrawMode !== this.settings.roadDrawMode;
    this.settings = { ...next };

    if (toolChanged || modeChanged) {
      this.cancelDraft();
    } else if (this.isRoadToolActive() && this.lastHit) {
      this.refreshPreview(this.lastHit);
    }
  }

  public setSeaLevel(seaLevel: number): void {
    this.seaLevel = seaLevel;
  }

  public hasActiveChain(): boolean {
    return this.startAnchor !== null;
  }

  public cancelDraft(): void {
    this.startAnchor = null;
    this.bendPoint = null;
    this.lastChainTangent = null;
    this.roadRenderer.clearGhostPreview();
    this.hooks.onRoadDraftChange?.(EMPTY_DRAFT);
  }

  private isRoadToolActive(): boolean {
    return this.settings.activeTool === 'roads' || this.settings.activeTool === 'bulldoze';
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

  private computeTargetY(snap: SnapResult): number {
    if (snap.snappedNodeId !== undefined) {
      const node = this.roadGraph.getNode(snap.snappedNodeId);
      if (node) return node.y;
    }
    if (snap.snappedSegmentId !== undefined && snap.snappedSegmentT !== undefined) {
      const seg = this.roadGraph.getSegment(snap.snappedSegmentId);
      if (seg) {
        const sNode = this.roadGraph.getNode(seg.startNodeId);
        const eNode = this.roadGraph.getNode(seg.endNodeId);
        if (sNode && eNode) {
          return sNode.y + (eNode.y - sNode.y) * snap.snappedSegmentT;
        }
      }
    }
    const ground = this.terrain.getHeightfield().sampleHeight(snap.point.x, snap.point.z);
    const base = Math.max(ground, this.seaLevel);
    return base + this.settings.roadElevationOffset;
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

  private buildDraftBezier(endPt: Vec2): CubicBezier2D | null {
    if (!this.startAnchor) return null;
    const p0 = this.startAnchor.point;

    if (this.settings.roadDrawMode === 'curve') {
      if (this.bendPoint) {
        return makeQuadraticCurveBezier(p0, this.bendPoint.point, endPt);
      }
      return makeStraightBezier(p0, endPt);
    }

    if (this.settings.roadDrawMode === 'freeform') {
      let tangent = this.lastChainTangent;
      if (!tangent && this.startAnchor.nodeId !== undefined) {
        const node = this.roadGraph.getNode(this.startAnchor.nodeId);
        const segId = node?.segmentIds[0];
        if (node && segId !== undefined) {
          const outT = this.roadGraph.getOutgoingTangent(node.id, segId);
          tangent = { x: -outT.x, z: -outT.z };
        }
      }
      if (tangent) {
        return makeTangentBezier(p0, tangent, endPt);
      }
      return makeStraightBezier(p0, endPt);
    }

    return makeStraightBezier(p0, endPt);
  }

  private refreshPreview(hit: TerrainRayHit): void {
    const hf = this.terrain.getHeightfield();

    // Bulldoze or Upgrade hover preview highlights the nearest existing road segment
    if (
      this.settings.activeTool === 'bulldoze' ||
      (this.settings.activeTool === 'roads' && this.settings.roadDrawMode === 'upgrade')
    ) {
      const segHit = this.roadGraph.findClosestSegment({ x: hit.point.x, z: hit.point.z }, 22);
      if (segHit) {
        const seg = segHit.segment;
        const sNode = this.roadGraph.getNode(seg.startNodeId)!;
        const eNode = this.roadGraph.getNode(seg.endNodeId)!;
        const isBulldoze = this.settings.activeTool === 'bulldoze';

        this.roadRenderer.updateGhostPreview({
          bezier: this.roadGraph.getSegmentBezier(seg),
          startY: sNode.y,
          endY: eNode.y,
          roadTypeId: isBulldoze ? seg.roadTypeId : this.settings.roadTypeId,
          mode: seg.mode,
          valid: !isBulldoze, // red highlight for bulldoze, cyan for upgrade
          snapPoint: null,
          snapY: 0,
          snapKind: 'none',
          bendPoint: null,
          bendY: 0,
          guideLines: [],
          heightfield: hf,
          seaLevel: this.seaLevel,
        });

        this.hooks.onRoadDraftChange?.({
          active: true,
          valid: true,
          reason: null,
          lengthMeters: Math.round(seg.length),
          cells: Math.round(seg.length / CELL_SIZE_METERS),
          mode: seg.mode,
          elevationOffset: 0,
          snapKind: 'segment',
          stepHint: isBulldoze
            ? `Click to bulldoze ${ROAD_TYPES[seg.roadTypeId].label}`
            : `Click to upgrade to ${ROAD_TYPES[this.settings.roadTypeId].label}`,
        });
      } else {
        this.roadRenderer.clearGhostPreview();
        this.hooks.onRoadDraftChange?.({
          ...EMPTY_DRAFT,
          active: true,
          stepHint:
            this.settings.activeTool === 'bulldoze'
              ? 'Hover a road segment and click to demolish'
              : `Hover a road and click to upgrade to ${ROAD_TYPES[this.settings.roadTypeId].label}`,
        });
      }
      return;
    }

    // Road build preview (Straight, Curve, Freeform)
    const snap = resolveRoadSnap({ x: hit.point.x, z: hit.point.z }, this.roadGraph, {
      enableSnapping: this.settings.roadSnapping,
      snapToGridLength: true,
      anchorPoint: this.bendPoint ? this.bendPoint.point : this.startAnchor?.point,
      anchorNodeId: this.bendPoint ? undefined : this.startAnchor?.nodeId,
      referenceTangent: this.lastChainTangent ?? undefined,
    });
    const targetY = this.computeTargetY(snap);

    if (!this.startAnchor) {
      this.roadRenderer.updateGhostPreview({
        bezier: null,
        startY: targetY,
        endY: targetY,
        roadTypeId: this.settings.roadTypeId,
        mode: this.modeFromOffset(this.settings.roadElevationOffset),
        valid: true,
        snapPoint: snap.point,
        snapY: targetY,
        snapKind: snap.kind,
        bendPoint: null,
        bendY: 0,
        guideLines: snap.guideLines,
        heightfield: hf,
        seaLevel: this.seaLevel,
      });

      this.hooks.onRoadDraftChange?.({
        active: true,
        valid: true,
        reason: null,
        lengthMeters: 0,
        cells: 0,
        mode: this.modeFromOffset(this.settings.roadElevationOffset),
        elevationOffset: this.settings.roadElevationOffset,
        snapKind: snap.kind,
        stepHint: 'Click to set road start · PgUp/PgDn elevation',
      });
      return;
    }

    // Curve mode step 2: waiting for bend control point B
    if (this.settings.roadDrawMode === 'curve' && !this.bendPoint) {
      const guideBezier = makeStraightBezier(this.startAnchor.point, snap.point);
      this.roadRenderer.updateGhostPreview({
        bezier: guideBezier,
        startY: this.startAnchor.y,
        endY: targetY,
        roadTypeId: this.settings.roadTypeId,
        mode: this.modeFromOffset(this.settings.roadElevationOffset),
        valid: true,
        snapPoint: snap.point,
        snapY: targetY,
        snapKind: snap.kind,
        bendPoint: snap.point,
        bendY: targetY,
        guideLines: snap.guideLines,
        heightfield: hf,
        seaLevel: this.seaLevel,
      });

      const len = Math.hypot(
        snap.point.x - this.startAnchor.point.x,
        snap.point.z - this.startAnchor.point.z,
      );
      this.hooks.onRoadDraftChange?.({
        active: true,
        valid: true,
        reason: null,
        lengthMeters: Math.round(len),
        cells: Math.round(len / CELL_SIZE_METERS),
        mode: this.modeFromOffset(this.settings.roadElevationOffset),
        elevationOffset: this.settings.roadElevationOffset,
        snapKind: snap.kind,
        stepHint: 'Click curve bend point (2/3) · Esc to cancel',
      });
      return;
    }

    // Final segment preview + full validation
    const bezier = this.buildDraftBezier(snap.point);
    if (!bezier) return;

    const ignoreIds = new Set<number>();
    if (this.startAnchor.segmentId !== undefined) ignoreIds.add(this.startAnchor.segmentId);
    if (snap.snappedSegmentId !== undefined) ignoreIds.add(snap.snappedSegmentId);

    const validation = this.roadGraph.validateDraft({
      bezier,
      startY: this.startAnchor.y,
      endY: targetY,
      elevationOffset: this.settings.roadElevationOffset,
      roadTypeId: this.settings.roadTypeId,
      startNodeId: this.startAnchor.nodeId,
      endNodeId: snap.snappedNodeId,
      ignoreSegmentIds: ignoreIds,
      sampleGroundHeight: (x, z) => hf.sampleHeight(x, z),
      sampleWaterDepth: (x, z) => this.sampleWaterDepth(x, z),
    });

    this.roadRenderer.updateGhostPreview({
      bezier,
      startY: this.startAnchor.y,
      endY: targetY,
      roadTypeId: this.settings.roadTypeId,
      mode: validation.autoMode,
      valid: validation.valid,
      snapPoint: snap.point,
      snapY: targetY,
      snapKind: snap.kind,
      bendPoint: this.bendPoint ? this.bendPoint.point : null,
      bendY: this.bendPoint ? this.bendPoint.y : 0,
      guideLines: snap.guideLines,
      heightfield: hf,
      seaLevel: this.seaLevel,
    });

    this.hooks.onRoadDraftChange?.({
      active: true,
      valid: validation.valid,
      reason: validation.reason,
      lengthMeters: Math.round(validation.length),
      cells: Math.round(validation.length / CELL_SIZE_METERS),
      mode: validation.autoMode,
      elevationOffset: this.settings.roadElevationOffset,
      snapKind: snap.kind,
      stepHint: validation.valid
        ? `Click to build ${ROAD_TYPES[this.settings.roadTypeId].shortLabel} · Esc to end chain`
        : validation.reason ?? 'Invalid placement',
    });
  }

  private modeFromOffset(offset: number): RoadElevationMode {
    if (offset <= -5.5) return 'tunnel';
    if (offset >= 4.5) return 'bridge';
    return 'ground';
  }

  private commitRoadSegment(endSnap: SnapResult): void {
    if (!this.startAnchor) return;
    const hf = this.terrain.getHeightfield();
    const endY = this.computeTargetY(endSnap);
    const bezier = this.buildDraftBezier(endSnap.point);
    if (!bezier) return;

    const ignoreIds = new Set<number>();
    if (this.startAnchor.segmentId !== undefined) ignoreIds.add(this.startAnchor.segmentId);
    if (endSnap.snappedSegmentId !== undefined) ignoreIds.add(endSnap.snappedSegmentId);

    const validation = this.roadGraph.validateDraft({
      bezier,
      startY: this.startAnchor.y,
      endY,
      elevationOffset: this.settings.roadElevationOffset,
      roadTypeId: this.settings.roadTypeId,
      startNodeId: this.startAnchor.nodeId,
      endNodeId: endSnap.snappedNodeId,
      ignoreSegmentIds: ignoreIds,
      sampleGroundHeight: (x, z) => hf.sampleHeight(x, z),
      sampleWaterDepth: (x, z) => this.sampleWaterDepth(x, z),
    });

    if (!validation.valid) return;

    const beforeGraph: SerializedRoadGraph = this.roadGraph.serialize();
    const preHeights =
      validation.autoMode === 'ground' ? new Float32Array(hf.heights) : null;

    // 1. Resolve or create Start Node (auto-splitting if snapped to an existing segment!)
    let startNodeId = this.startAnchor.nodeId;
    let endSnapSegId = endSnap.snappedSegmentId;
    let endSnapSegT = endSnap.snappedSegmentT;

    if (startNodeId === undefined && this.startAnchor.segmentId !== undefined && this.startAnchor.segmentT !== undefined) {
      const split = this.roadGraph.splitSegmentAt(
        this.startAnchor.segmentId,
        this.startAnchor.segmentT,
        this.startAnchor.y,
        this.startAnchor.elevationOffset,
      );
      startNodeId = split.node.id;
      // If end also snapped onto the same segment, remap to the right split half
      if (endSnapSegId === this.startAnchor.segmentId && endSnapSegT !== undefined) {
        if (endSnapSegT < this.startAnchor.segmentT) {
          endSnapSegId = split.first.id;
          endSnapSegT = endSnapSegT / this.startAnchor.segmentT;
        } else {
          endSnapSegId = split.second.id;
          endSnapSegT = (endSnapSegT - this.startAnchor.segmentT) / (1 - this.startAnchor.segmentT);
        }
      }
    } else if (startNodeId === undefined) {
      const sNode = this.roadGraph.addNode(
        this.startAnchor.point.x,
        this.startAnchor.y,
        this.startAnchor.point.z,
        this.startAnchor.elevationOffset,
        validation.autoMode,
      );
      startNodeId = sNode.id;
    }

    // 2. Resolve or create End Node (auto-splitting if snapped to an existing segment!)
    let endNodeId = endSnap.snappedNodeId;
    if (endNodeId === undefined && endSnapSegId !== undefined && endSnapSegT !== undefined) {
      const split = this.roadGraph.splitSegmentAt(
        endSnapSegId,
        endSnapSegT,
        endY,
        this.settings.roadElevationOffset,
      );
      endNodeId = split.node.id;
    } else if (endNodeId === undefined) {
      const eNode = this.roadGraph.addNode(
        endSnap.point.x,
        endY,
        endSnap.point.z,
        this.settings.roadElevationOffset,
        validation.autoMode,
      );
      endNodeId = eNode.id;
    }

    if (startNodeId === endNodeId) return;

    this.roadGraph.addSegment(
      startNodeId,
      endNodeId,
      bezier.c1,
      bezier.c2,
      this.settings.roadTypeId,
      validation.autoMode,
    );

    const afterGraph: SerializedRoadGraph = this.roadGraph.serialize();

    // 3. Grade terrain underneath ground roads + clear overlapping trees
    const spec = ROAD_TYPES[this.settings.roadTypeId];
    let dirtyRect: GridRect | null = null;
    let beforeHeightPatch: Float32Array | null = null;
    let afterHeightPatch: Float32Array | null = null;

    if (validation.autoMode === 'ground' && preHeights) {
      dirtyRect = gradeTerrainAlongRoad(
        hf,
        bezier,
        this.startAnchor.y,
        endY,
        spec.totalWidth,
      );
      if (dirtyRect) {
        beforeHeightPatch = extractSubRectFloat32(preHeights, hf.resolution, dirtyRect);
        afterHeightPatch = extractSubRectFloat32(hf.heights, hf.resolution, dirtyRect);
        this.terrain.syncDirtyHeightRect(this.renderer, dirtyRect);
        this.hooks.onTerrainGraded?.(dirtyRect, new Float32Array(afterHeightPatch));
      }
    }

    let clearedTrees: TreeRecord[] = [];
    if (validation.autoMode !== 'tunnel') {
      clearedTrees = clearTreesAlongRoad(this.foliage, bezier, spec.totalWidth);
      if (clearedTrees.length > 0) {
        this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
      }
    }

    this.roadRenderer.rebuildFromGraph(this.roadGraph, hf, this.seaLevel);
    this.hooks.onRoadGraphChanged?.(this.roadGraph.getNodeCount(), this.roadGraph.getSegmentCount());

    // 4. Record atomic Undo/Redo command restoring graph + terrain + trees in lockstep
    const clearedIds = new Set(clearedTrees.map((t) => t.id));
    const applyState = (
      graphSnap: SerializedRoadGraph,
      heightPatch: Float32Array | null,
      restoreTrees: boolean,
    ) => {
      const curHf = this.terrain.getHeightfield();
      if (dirtyRect && heightPatch) {
        applySubRectFloat32(curHf.heights, curHf.resolution, dirtyRect, heightPatch);
        this.terrain.syncDirtyHeightRect(this.renderer, dirtyRect);
        this.hooks.onTerrainGraded?.(dirtyRect, new Float32Array(heightPatch));
      }
      if (clearedTrees.length > 0) {
        if (restoreTrees) this.foliage.addTrees(clearedTrees);
        else this.foliage.removeTreesByIds(clearedIds);
        this.hooks.onTreeCountChanged?.(this.foliage.getTreeCount());
      }
      this.roadGraph.deserialize(graphSnap);
      this.roadRenderer.rebuildFromGraph(this.roadGraph, curHf, this.seaLevel);
      this.hooks.onRoadGraphChanged?.(
        this.roadGraph.getNodeCount(),
        this.roadGraph.getSegmentCount(),
      );
    };

    this.commandStack.record({
      label: `Build ${spec.shortLabel}`,
      execute: () => applyState(afterGraph, afterHeightPatch, false),
      undo: () => applyState(beforeGraph, beforeHeightPatch, true),
    });

    // 5. Chain smoothly to the newly placed endpoint unless we snapped into an existing junction
    const endTan = evalBezierTangent2D(bezier, 0.99);
    if (endSnap.kind === 'node' || endSnap.kind === 'segment') {
      this.cancelDraft();
    } else {
      const nextNode = this.roadGraph.getNode(endNodeId);
      this.startAnchor = nextNode
        ? {
            point: { x: nextNode.x, z: nextNode.z },
            y: nextNode.y,
            elevationOffset: this.settings.roadElevationOffset,
            nodeId: nextNode.id,
          }
        : null;
      this.bendPoint = null;
      this.lastChainTangent = endTan;
      if (this.lastHit) this.refreshPreview(this.lastHit);
    }
  }

  private handleUpgradeOrBulldozeClick(hit: TerrainRayHit): void {
    const segHit = this.roadGraph.findClosestSegment({ x: hit.point.x, z: hit.point.z }, 22);
    if (!segHit) return;

    const beforeGraph = this.roadGraph.serialize();
    const seg = segHit.segment;
    const isBulldoze = this.settings.activeTool === 'bulldoze';

    if (isBulldoze) {
      if (!this.roadGraph.removeSegment(seg.id)) return;
    } else {
      if (!this.roadGraph.upgradeSegment(seg.id, this.settings.roadTypeId)) return;
    }

    const afterGraph = this.roadGraph.serialize();
    const hf = this.terrain.getHeightfield();
    this.roadRenderer.rebuildFromGraph(this.roadGraph, hf, this.seaLevel);
    this.hooks.onRoadGraphChanged?.(this.roadGraph.getNodeCount(), this.roadGraph.getSegmentCount());

    const label = isBulldoze
      ? `Bulldoze ${ROAD_TYPES[seg.roadTypeId].shortLabel}`
      : `Upgrade to ${ROAD_TYPES[this.settings.roadTypeId].shortLabel}`;

    this.commandStack.record({
      label,
      execute: () => {
        this.roadGraph.deserialize(afterGraph);
        this.roadRenderer.rebuildFromGraph(
          this.roadGraph,
          this.terrain.getHeightfield(),
          this.seaLevel,
        );
        this.hooks.onRoadGraphChanged?.(
          this.roadGraph.getNodeCount(),
          this.roadGraph.getSegmentCount(),
        );
      },
      undo: () => {
        this.roadGraph.deserialize(beforeGraph);
        this.roadRenderer.rebuildFromGraph(
          this.roadGraph,
          this.terrain.getHeightfield(),
          this.seaLevel,
        );
        this.hooks.onRoadGraphChanged?.(
          this.roadGraph.getNodeCount(),
          this.roadGraph.getSegmentCount(),
        );
      },
    });

    this.refreshPreview(hit);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.isRoadToolActive()) return;
    if (event.button !== 0 || event.shiftKey) return;

    const hit = this.raycastPointer(event.clientX, event.clientY);
    if (!hit) return;
    this.lastHit = hit;

    if (
      this.settings.activeTool === 'bulldoze' ||
      this.settings.roadDrawMode === 'upgrade'
    ) {
      this.handleUpgradeOrBulldozeClick(hit);
      return;
    }

    const snap = resolveRoadSnap({ x: hit.point.x, z: hit.point.z }, this.roadGraph, {
      enableSnapping: this.settings.roadSnapping,
      snapToGridLength: true,
      anchorPoint: this.bendPoint ? this.bendPoint.point : this.startAnchor?.point,
      anchorNodeId: this.bendPoint ? undefined : this.startAnchor?.nodeId,
      referenceTangent: this.lastChainTangent ?? undefined,
    });
    const y = this.computeTargetY(snap);

    // Step 1: Set start anchor
    if (!this.startAnchor) {
      this.startAnchor = {
        point: { ...snap.point },
        y,
        elevationOffset: this.settings.roadElevationOffset,
        nodeId: snap.snappedNodeId,
        segmentId: snap.snappedSegmentId,
        segmentT: snap.snappedSegmentT,
      };
      this.bendPoint = null;
      this.refreshPreview(hit);
      return;
    }

    // Step 2 (Curve mode): Set bend control point B
    if (this.settings.roadDrawMode === 'curve' && !this.bendPoint) {
      this.bendPoint = { point: { ...snap.point }, y };
      this.refreshPreview(hit);
      return;
    }

    // Final step: Commit segment to RoadGraph
    this.commitRoadSegment(snap);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.isRoadToolActive()) return;
    const hit = this.raycastPointer(event.clientX, event.clientY);
    this.lastHit = hit;
    if (hit) {
      this.refreshPreview(hit);
    } else {
      this.roadRenderer.clearGhostPreview();
    }
  };

  private readonly onPointerLeave = (): void => {
    if (!this.isRoadToolActive()) return;
    this.roadRenderer.clearGhostPreview();
  };

  public dispose(): void {
    this.detach();
  }
}
