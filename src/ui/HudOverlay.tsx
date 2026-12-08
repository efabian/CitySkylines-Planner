import { CELL_SIZE_METERS, MAP_SIZE_METERS, MAP_TILES_PER_SIDE } from '../core/constants';
import { TIME_PRESETS } from '../core/types';
import type { ShowcaseGalleryPreset } from '../map/galleryPresets';
import type { MapPresetId } from '../map/types';
import { useAppStore, type SimSpeed, type TimeSpeed } from '../store/useAppStore';
import { DebugPanel } from './DebugPanel';
import { EditorToolbar } from './EditorToolbar';
import { MapEditorPanel } from './MapEditorPanel';

interface HudOverlayProps {
  onResetCamera: () => void;
  onGenerateMap: (override?: { preset?: MapPresetId; seed?: string }) => void;
  onLaunchGalleryPreset: (preset: ShowcaseGalleryPreset) => void;
  onSeaLevelCommit: (seaLevel: number) => void;
  onImportHeightmap: (file: File) => void;
  onExportHeightmap: () => void;
  onSaveLocalMap: () => void;
  onLoadLocalMap: () => void;
  onExportCsMap: () => void;
  onImportCsMap: (file: File) => void;
  onGrowShowcaseCity: () => void;
  onClearCity: () => void;
  onToggleFollowVehicle: () => void;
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
  onLaunchGalleryPreset,
  onSeaLevelCommit,
  onImportHeightmap,
  onExportHeightmap,
  onSaveLocalMap,
  onLoadLocalMap,
  onExportCsMap,
  onImportCsMap,
  onGrowShowcaseCity,
  onClearCity,
  onToggleFollowVehicle,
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
  const showTraffic = useAppStore((s) => s.showTraffic);
  const bloomEnabled = useAppStore((s) => s.bloomEnabled);
  const audioEnabled = useAppStore((s) => s.audioEnabled);
  const simSpeed = useAppStore((s) => s.simSpeed);
  const isFollowingVehicle = useAppStore((s) => s.isFollowingVehicle);
  const citySimMetrics = useAppStore((s) => s.citySimMetrics);
  const traffic = useAppStore((s) => s.trafficTelemetry);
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
  const toggleTraffic = useAppStore((s) => s.toggleTraffic);
  const toggleBloom = useAppStore((s) => s.toggleBloom);
  const toggleAudio = useAppStore((s) => s.toggleAudio);
  const setSimSpeed = useAppStore((s) => s.setSimSpeed);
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
              <span className="phase-pill">TERRAIN · SKYLINE · LIVE SIM</span>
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
            onLaunchGalleryPreset={onLaunchGalleryPreset}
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

          {/* Cities: Skylines RCI Demand Bars & Simulation Speed */}
          <div className="dock-section sim-section">
            <div className="time-header">
              <span className="dock-label">SIM &amp; RCI</span>
              <span className="mono-text" style={{ fontSize: 11 }}>
                {traffic.activeVehicles} cars · {traffic.trafficFlowPct}% flow
              </span>
            </div>
            <div className="sim-row">
              <div className="rci-meter" title="Residential / Commercial / Industrial-Office Demand">
                <div className="rci-bar-wrap">
                  <div
                    className="rci-bar rci-r"
                    style={{ height: `${Math.max(8, Math.round((citySimMetrics.rci.residential + 40) / 1.4))}%` }}
                  />
                  <span>R</span>
                </div>
                <div className="rci-bar-wrap">
                  <div
                    className="rci-bar rci-c"
                    style={{ height: `${Math.max(8, Math.round((citySimMetrics.rci.commercial + 40) / 1.4))}%` }}
                  />
                  <span>C</span>
                </div>
                <div className="rci-bar-wrap">
                  <div
                    className="rci-bar rci-i"
                    style={{ height: `${Math.max(8, Math.round((citySimMetrics.rci.industrial + 40) / 1.4))}%` }}
                  />
                  <span>I</span>
                </div>
              </div>

              <div className="sim-speed-group">
                {([0, 1, 2, 3] as SimSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    className={`dock-btn compact ${simSpeed === spd ? 'active' : ''}`}
                    onClick={() => setSimSpeed(spd)}
                    title={spd === 0 ? 'Pause traffic simulation (Space)' : `${spd}× traffic speed`}
                  >
                    {spd === 0 ? '❚❚' : `${spd}×`}
                  </button>
                ))}
                <button
                  type="button"
                  className={`dock-btn compact ${isFollowingVehicle ? 'active' : ''}`}
                  onClick={onToggleFollowVehicle}
                  title="Follow a live vehicle through the city (V)"
                >
                  Follow Car <span className="kbd-badge">V</span>
                </button>
              </div>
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
                className={`dock-btn ${showTraffic ? 'active' : ''}`}
                onClick={toggleTraffic}
              >
                Traffic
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
                Tiles
              </button>
              <button
                type="button"
                className={`dock-btn ${bloomEnabled ? 'active' : ''}`}
                onClick={toggleBloom}
              >
                Bloom
              </button>
              <button
                type="button"
                className={`dock-btn ${audioEnabled ? 'active' : ''}`}
                onClick={toggleAudio}
                title="Toggle procedural wind, city & water ambient soundscape"
              >
                {audioEnabled ? 'Audio ON' : 'Audio'}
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
          <span>1–9: Tools</span>
          <span>·</span>
          <span>R: Rotate Landmark</span>
          <span>·</span>
          <span>Space: Pause Sim</span>
          <span>·</span>
          <span>V: Follow Car</span>
          <span>·</span>
          <span>WASD / MMB: Pan</span>
          <span>·</span>
          <span>⌘Z: Undo</span>
          <span>·</span>
          <span>Tab: Cinematic</span>
        </div>
      </footer>
    </div>
  );
}
