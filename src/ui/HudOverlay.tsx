import { CELL_SIZE_METERS, MAP_SIZE_METERS, MAP_TILES_PER_SIDE } from '../core/constants';
import { TIME_PRESETS } from '../core/types';
import type { MapPresetId } from '../map/types';
import { useAppStore, type TimeSpeed } from '../store/useAppStore';
import { DebugPanel } from './DebugPanel';
import { EditorToolbar } from './EditorToolbar';
import { MapEditorPanel } from './MapEditorPanel';

interface HudOverlayProps {
  onResetCamera: () => void;
  onGenerateMap: (override?: { preset?: MapPresetId; seed?: string }) => void;
  onSeaLevelCommit: (seaLevel: number) => void;
  onImportHeightmap: (file: File) => void;
  onExportHeightmap: () => void;
  onSaveLocalMap: () => void;
  onLoadLocalMap: () => void;
  onExportCsMap: () => void;
  onImportCsMap: (file: File) => void;
  onGrowShowcaseCity: () => void;
  onClearCity: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

function formatClock(hours: number): string {
  const wrapped = ((hours % 24) + 24) % 24;
  const h = Math.floor(wrapped);
  const m = Math.floor((wrapped - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function HudOverlay({
  onResetCamera,
  onGenerateMap,
  onSeaLevelCommit,
  onImportHeightmap,
  onExportHeightmap,
  onSaveLocalMap,
  onLoadLocalMap,
  onExportCsMap,
  onImportCsMap,
  onGrowShowcaseCity,
  onClearCity,
  onUndo,
  onRedo,
}: HudOverlayProps) {
  const hudHidden = useAppStore((s) => s.hudHidden);
  const worldSeed = useAppStore((s) => s.worldSeed);
  const timeOfDayHours = useAppStore((s) => s.timeOfDayHours);
  const isTimePlaying = useAppStore((s) => s.isTimePlaying);
  const timeSpeed = useAppStore((s) => s.timeSpeed);
  const showDebugPanel = useAppStore((s) => s.showDebugPanel);
  const showMapPanel = useAppStore((s) => s.showMapPanel);
  const showContours = useAppStore((s) => s.showContours);
  const showTileGrid = useAppStore((s) => s.showTileGrid);
  const showTrees = useAppStore((s) => s.showTrees);
  const bloomEnabled = useAppStore((s) => s.bloomEnabled);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const generationProgress = useAppStore((s) => s.generationProgress);
  const worker = useAppStore((s) => s.workerStatus);

  const setTimeOfDayHours = useAppStore((s) => s.setTimeOfDayHours);
  const toggleTimePlaying = useAppStore((s) => s.toggleTimePlaying);
  const setTimeSpeed = useAppStore((s) => s.setTimeSpeed);
  const toggleDebugPanel = useAppStore((s) => s.toggleDebugPanel);
  const toggleMapPanel = useAppStore((s) => s.toggleMapPanel);
  const toggleContours = useAppStore((s) => s.toggleContours);
  const toggleTileGrid = useAppStore((s) => s.toggleTileGrid);
  const toggleTrees = useAppStore((s) => s.toggleTrees);
  const toggleBloom = useAppStore((s) => s.toggleBloom);
  const toggleHudHidden = useAppStore((s) => s.toggleHudHidden);

  if (hudHidden) {
    return (
      <button
        type="button"
        className="glass-panel hud-restore-pill"
        onClick={toggleHudHidden}
      >
        Show HUD <span className="kbd-badge">Tab</span>
      </button>
    );
  }

  const workerDotClass =
    worker.state === 'ready'
      ? 'status-dot ready'
      : worker.state === 'error'
        ? 'status-dot error'
        : 'status-dot pending';

  return (
    <div className="hud-root">
      <header className="hud-top-bar">
        <div className="left-column">
          <div className="glass-panel brand-card">
            <div className="brand-title-row">
              <span className="brand-title">CITY PLANNER</span>
              <span className="phase-pill">PHASE 4 · SKYLINE SHOWCASE</span>
            </div>
            <div className="brand-meta">
              <span>
                {(MAP_SIZE_METERS / 1000).toFixed(2)}×{(MAP_SIZE_METERS / 1000).toFixed(2)} km
              </span>
              <span>·</span>
              <span>
                {MAP_TILES_PER_SIDE}×{MAP_TILES_PER_SIDE} Tiles
              </span>
              <span>·</span>
              <span>{CELL_SIZE_METERS}m Cells</span>
              <span>·</span>
              <span className="mono-text">{worldSeed}</span>
            </div>
            <div className="worker-pill">
              <span className={workerDotClass} />
              <span>
                Worker:{' '}
                {worker.state === 'ready'
                  ? `Online (${worker.latencyMs.toFixed(1)}ms)`
                  : worker.state === 'error'
                    ? worker.errorMessage ?? 'Error'
                    : 'Connecting...'}
              </span>
            </div>
          </div>

          <MapEditorPanel
            onGenerateMap={onGenerateMap}
            onSeaLevelCommit={onSeaLevelCommit}
            onImportHeightmap={onImportHeightmap}
            onExportHeightmap={onExportHeightmap}
            onSaveLocalMap={onSaveLocalMap}
            onLoadLocalMap={onLoadLocalMap}
            onExportCsMap={onExportCsMap}
            onImportCsMap={onImportCsMap}
            onGrowShowcaseCity={onGrowShowcaseCity}
            onClearCity={onClearCity}
          />
        </div>

        <DebugPanel />
      </header>

      {isGenerating && generationProgress && (
        <div className="generation-toast glass-panel" role="status">
          <div className="gen-toast-row">
            <span>{generationProgress.label}</span>
            <span className="mono-text">{generationProgress.percent}%</span>
          </div>
          <div className="gen-progress-track">
            <div
              className="gen-progress-fill"
              style={{ width: `${generationProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      <footer className="hud-bottom-dock">
        <EditorToolbar onUndo={onUndo} onRedo={onRedo} />

        <div className="glass-panel control-dock">
          <div className="dock-section time-section">
            <div className="time-header">
              <span className="dock-label">ATMOSPHERE</span>
              <span className="clock-readout">{formatClock(timeOfDayHours)}</span>
              <div className="time-transport">
                <button
                  type="button"
                  className={`dock-btn compact ${isTimePlaying ? 'active' : ''}`}
                  onClick={toggleTimePlaying}
                >
                  {isTimePlaying ? 'Pause' : 'Play'}
                </button>
                {([1, 2, 4] as TimeSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    className={`dock-btn compact ${timeSpeed === spd && isTimePlaying ? 'active' : ''}`}
                    onClick={() => setTimeSpeed(spd)}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
            </div>

            <input
              type="range"
              min={0}
              max={24}
              step={0.05}
              value={timeOfDayHours}
              onChange={(e) => setTimeOfDayHours(Number(e.target.value))}
              className="time-slider"
              aria-label="Time of day in hours"
            />

            <div className="preset-row">
              {TIME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="preset-chip"
                  onClick={() => setTimeOfDayHours(preset.hours)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="dock-divider" />

          <div className="dock-section tools-section">
            <span className="dock-label">LAYERS &amp; VIEWPORT</span>
            <div className="tool-btn-row">
              <button
                type="button"
                className={`dock-btn ${showMapPanel ? 'active' : ''}`}
                onClick={toggleMapPanel}
              >
                Map <span className="kbd-badge">M</span>
              </button>
              <button
                type="button"
                className={`dock-btn ${showTrees ? 'active' : ''}`}
                onClick={toggleTrees}
              >
                Trees
              </button>
              <button
                type="button"
                className={`dock-btn ${showContours ? 'active' : ''}`}
                onClick={toggleContours}
              >
                Contours
              </button>
              <button
                type="button"
                className={`dock-btn ${showTileGrid ? 'active' : ''}`}
                onClick={toggleTileGrid}
              >
                5×5 Tiles
              </button>
              <button
                type="button"
                className={`dock-btn ${bloomEnabled ? 'active' : ''}`}
                onClick={toggleBloom}
              >
                HDR Bloom
              </button>
              <button type="button" className="dock-btn" onClick={onResetCamera}>
                Reset <span className="kbd-badge">Home</span>
              </button>
              <button
                type="button"
                className={`dock-btn ${showDebugPanel ? 'active' : ''}`}
                onClick={toggleDebugPanel}
              >
                Stats <span className="kbd-badge">F3</span>
              </button>
              <button type="button" className="dock-btn" onClick={toggleHudHidden}>
                Hide <span className="kbd-badge">Tab</span>
              </button>
            </div>
          </div>
        </div>

        <div className="controls-hint">
          <span>1–8: Tools</span>
          <span>·</span>
          <span>PgUp/PgDn: Road Elev</span>
          <span>·</span>
          <span>WASD / MMB: Pan</span>
          <span>·</span>
          <span>RMB: Orbit</span>
          <span>·</span>
          <span>⌘Z: Undo</span>
          <span>·</span>
          <span>Tab: Cinematic</span>
        </div>
      </footer>
    </div>
  );
}
