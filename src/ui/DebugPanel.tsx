import { TERRAIN_CHUNKS_PER_SIDE } from '../core/constants';
import { useAppStore } from '../store/useAppStore';

export function DebugPanel() {
  const showDebugPanel = useAppStore((s) => s.showDebugPanel);
  const stats = useAppStore((s) => s.renderStats);
  const camera = useAppStore((s) => s.cameraTelemetry);
  const visibleChunks = useAppStore((s) => s.visibleChunks);
  const treeCount = useAppStore((s) => s.treeCount);
  const visibleTrees = useAppStore((s) => s.visibleTrees);
  const roadNodeCount = useAppStore((s) => s.roadNodeCount);
  const roadSegmentCount = useAppStore((s) => s.roadSegmentCount);
  const cityMetrics = useAppStore((s) => s.cityMetrics);
  const citySimMetrics = useAppStore((s) => s.citySimMetrics);
  const traffic = useAppStore((s) => s.trafficTelemetry);
  const worker = useAppStore((s) => s.workerStatus);
  const mapStats = useAppStore((s) => s.mapStats);

  if (!showDebugPanel) return null;

  const fpsClass =
    stats.fps >= 55 ? 'metric-good' : stats.fps >= 30 ? 'metric-warn' : 'metric-bad';
  const totalChunks = TERRAIN_CHUNKS_PER_SIDE * TERRAIN_CHUNKS_PER_SIDE;

  return (
    <aside className="glass-panel debug-panel" aria-label="Render and camera telemetry">
      <div className="panel-header">
        <span className="panel-title">ENGINE TELEMETRY</span>
        <span className="kbd-badge">F3</span>
      </div>

      <div className="debug-grid">
        <div className="debug-row">
          <span className="debug-label">FPS / Frame</span>
          <span className={`debug-value ${fpsClass}`}>
            {stats.fps} fps · {stats.frameTimeMs.toFixed(1)} ms
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Draw Calls</span>
          <span className="debug-value">{stats.drawCalls}</span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Triangles</span>
          <span className="debug-value">{stats.triangles.toLocaleString()}</span>
        </div>
        <div className="debug-row">
          <span className="debug-label">CDLOD Chunks</span>
          <span className="debug-value">
            {visibleChunks} / {totalChunks}
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Trees (Vis/Tot)</span>
          <span className="debug-value">
            {visibleTrees.toLocaleString()} / {treeCount.toLocaleString()}
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Roads (Seg/Nod)</span>
          <span className="debug-value">
            {roadSegmentCount} / {roadNodeCount}
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Buildings / Pop</span>
          <span className="debug-value">
            {cityMetrics.buildingCount} · {cityMetrics.estimatedPopulation.toLocaleString()}
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Traffic / Flow</span>
          <span className="debug-value">
            {traffic.activeVehicles} cars · {traffic.trafficFlowPct}%
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Landmarks</span>
          <span className="debug-value">{cityMetrics.ploppableCount}</span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Land Value</span>
          <span className="debug-value">${citySimMetrics.averageLandValue}/m²</span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Geo / Tex</span>
          <span className="debug-value">
            {stats.geometries} / {stats.textures}
          </span>
        </div>
      </div>

      <div className="debug-divider" />

      <div className="debug-grid">
        <div className="debug-row">
          <span className="debug-label">Target XZ</span>
          <span className="debug-value">
            {Math.round(camera.targetX)}m, {Math.round(camera.targetZ)}m
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Dist / Alt</span>
          <span className="debug-value">
            {Math.round(camera.distance)}m · {Math.round(camera.altitude)}m
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Yaw / Pitch</span>
          <span className="debug-value">
            {Math.round(camera.yawDeg)}° · {Math.round(camera.pitchDeg)}°
          </span>
        </div>
        <div className="debug-row">
          <span className="debug-label">Active Tile</span>
          <span className="debug-value">
            {camera.insidePlayable
              ? `(${camera.activeTileX}, ${camera.activeTileZ})`
              : 'Outer Horizon'}
          </span>
        </div>
      </div>

      <div className="debug-divider" />

      <div className="debug-grid">
        <div className="debug-row">
          <span className="debug-label">Worker RPC</span>
          <span className="debug-value">
            {worker.state === 'ready'
              ? `${worker.latencyMs.toFixed(1)} ms (#${worker.tickCount})`
              : worker.state}
          </span>
        </div>
        {mapStats && (
          <div className="debug-row">
            <span className="debug-label">Last Gen</span>
            <span className="debug-value">{mapStats.generationMs} ms</span>
          </div>
        )}
        <div className="debug-renderer-name" title={stats.rendererLabel}>
          {stats.rendererLabel}
        </div>
      </div>
    </aside>
  );
}
