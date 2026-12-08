import { useRef } from 'react';
import { BIOME_LIST } from '../map/biomes';
import { SHOWCASE_GALLERY, type ShowcaseGalleryPreset } from '../map/galleryPresets';
import { MAP_PRESETS, type InfoViewMode, type MapPresetId } from '../map/types';
import { useAppStore } from '../store/useAppStore';

interface MapEditorPanelProps {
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
}

const INFO_VIEWS: ReadonlyArray<{ id: InfoViewMode; label: string }> = [
  { id: 'none', label: 'Natural' },
  { id: 'contours', label: 'Contours' },
  { id: 'elevation', label: 'Elevation' },
  { id: 'resources', label: 'Resources' },
  { id: 'water-flow', label: 'Water Flow' },
  { id: 'slope', label: 'Buildable' },
  { id: 'zoning', label: 'Zoning' },
  { id: 'traffic', label: 'Traffic' },
  { id: 'land-value', label: 'Land Value' },
  { id: 'noise', label: 'Noise' },
];

const RANDOM_SEEDS = [
  'emerald-fjord-07',
  'cascade-delta-42',
  'solstice-bay-19',
  'nordic-sound-88',
  'pacific-atoll-23',
  'highland-fork-64',
];

export function MapEditorPanel({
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
}: MapEditorPanelProps) {
  const pngInputRef = useRef<HTMLInputElement | null>(null);
  const csmapInputRef = useRef<HTMLInputElement | null>(null);

  const showMapPanel = useAppStore((s) => s.showMapPanel);
  const worldSeed = useAppStore((s) => s.worldSeed);
  const mapPreset = useAppStore((s) => s.mapPreset);
  const biome = useAppStore((s) => s.biome);
  const seaLevel = useAppStore((s) => s.seaLevel);
  const erosionStrength = useAppStore((s) => s.erosionStrength);
  const infoViewMode = useAppStore((s) => s.infoViewMode);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const mapStats = useAppStore((s) => s.mapStats);
  const mapNotice = useAppStore((s) => s.mapNotice);
  const hasLocalSave = useAppStore((s) => s.hasLocalSave);
  const cityMetrics = useAppStore((s) => s.cityMetrics);

  const setWorldSeed = useAppStore((s) => s.setWorldSeed);
  const setMapPreset = useAppStore((s) => s.setMapPreset);
  const setBiome = useAppStore((s) => s.setBiome);
  const setSeaLevel = useAppStore((s) => s.setSeaLevel);
  const setErosionStrength = useAppStore((s) => s.setErosionStrength);
  const setInfoViewMode = useAppStore((s) => s.setInfoViewMode);

  if (!showMapPanel) return null;

  const handleRandomSeed = () => {
    const base = RANDOM_SEEDS[Math.floor(Math.random() * RANDOM_SEEDS.length)]!;
    const suffix = Math.floor(10 + Math.random() * 89);
    const nextSeed = `${base.replace(/-\d+$/, '')}-${suffix}`;
    setWorldSeed(nextSeed);
    onGenerateMap({ seed: nextSeed });
  };

  return (
    <aside className="glass-panel map-panel" aria-label="Map generator and info views">
      <div className="panel-header">
        <span className="panel-title">MAP EDITOR &amp; GALLERY</span>
        <span className="kbd-badge">M</span>
      </div>

      {/* Curated One-Click Showcase Gallery */}
      <div className="panel-section">
        <span className="section-label">Showcase Gallery</span>
        <div className="pill-grid-2">
          {SHOWCASE_GALLERY.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={isGenerating}
              title={item.subtitle}
              className="gallery-card-btn"
              onClick={() => onLaunchGalleryPreset(item)}
            >
              <strong>{item.name}</strong>
              <span>{item.subtitle}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="debug-divider" />

      {/* Map Archetype Presets */}
      <div className="panel-section">
        <span className="section-label">Terrain Archetype</span>
        <div className="pill-grid-2">
          {MAP_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={isGenerating}
              title={preset.description}
              className={`choice-pill ${mapPreset === preset.id ? 'active' : ''}`}
              onClick={() => {
                setMapPreset(preset.id);
                onGenerateMap({ preset: preset.id });
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Biome Theme */}
      <div className="panel-section">
        <span className="section-label">Biome Theme</span>
        <div className="pill-grid-2">
          {BIOME_LIST.map((b) => (
            <button
              key={b.id}
              type="button"
              className={`choice-pill ${biome === b.id ? 'active' : ''}`}
              onClick={() => setBiome(b.id)}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      {/* Seed + Sliders */}
      <div className="panel-section">
        <span className="section-label">Seed &amp; Erosion</span>
        <div className="seed-row">
          <input
            type="text"
            className="seed-input"
            value={worldSeed}
            onChange={(e) => setWorldSeed(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isGenerating) {
                onGenerateMap();
              }
            }}
            aria-label="Map generation seed"
          />
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating}
            onClick={handleRandomSeed}
          >
            Random
          </button>
        </div>

        <label className="slider-field">
          <div className="slider-header">
            <span>Hydraulic Erosion</span>
            <span className="mono-text">{Math.round(erosionStrength * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.1}
            value={erosionStrength}
            onChange={(e) => setErosionStrength(Number(e.target.value))}
            className="time-slider"
          />
        </label>

        <label className="slider-field">
          <div className="slider-header">
            <span>Sea Level</span>
            <span className="mono-text">{seaLevel > 0 ? `+${seaLevel}m` : `${seaLevel}m`}</span>
          </div>
          <input
            type="range"
            min={-24}
            max={40}
            step={1}
            value={seaLevel}
            onChange={(e) => setSeaLevel(Number(e.target.value))}
            onPointerUp={(e) => onSeaLevelCommit(Number((e.target as HTMLInputElement).value))}
            onKeyUp={(e) => onSeaLevelCommit(Number((e.target as HTMLInputElement).value))}
            className="time-slider"
          />
        </label>

        <button
          type="button"
          className="primary-action-btn"
          disabled={isGenerating}
          onClick={() => onGenerateMap()}
        >
          {isGenerating ? 'Generating Terrain...' : 'Regenerate Map'}
        </button>
      </div>

      <div className="debug-divider" />

      {/* Skyline Showcase Quick Actions */}
      <div className="panel-section">
        <span className="section-label">Skyline Showcase</span>
        <button
          type="button"
          className="showcase-action-btn"
          disabled={isGenerating}
          onClick={onGrowShowcaseCity}
        >
          Grow Showcase City
        </button>
        {cityMetrics.buildingCount > 0 && (
          <div className="city-summary-row">
            <span>
              <strong>{cityMetrics.buildingCount}</strong> bldgs ·{' '}
              <strong>{cityMetrics.estimatedPopulation.toLocaleString()}</strong> pop
            </span>
            <button
              type="button"
              className="preset-chip"
              onClick={onClearCity}
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <div className="debug-divider" />

      {/* Info Views */}
      <div className="panel-section">
        <span className="section-label">Info Views</span>
        <div className="pill-grid-3">
          {INFO_VIEWS.map((view) => (
            <button
              key={view.id}
              type="button"
              className={`choice-pill compact ${infoViewMode === view.id ? 'active' : ''}`}
              onClick={() => setInfoViewMode(view.id)}
            >
              {view.label}
            </button>
          ))}
        </div>

        {infoViewMode === 'resources' && (
          <div className="legend-row">
            <span className="legend-chip">
              <i style={{ background: '#3dbd4d' }} /> Fertile
            </span>
            <span className="legend-chip">
              <i style={{ background: '#1a7347' }} /> Forest
            </span>
            <span className="legend-chip">
              <i style={{ background: '#426be0' }} /> Ore
            </span>
            <span className="legend-chip">
              <i style={{ background: '#2b1e3d' }} /> Oil
            </span>
          </div>
        )}
        {infoViewMode === 'slope' && (
          <div className="legend-row">
            <span className="legend-chip">
              <i style={{ background: '#38c775' }} /> Flat
            </span>
            <span className="legend-chip">
              <i style={{ background: '#f2c238' }} /> Terraced
            </span>
            <span className="legend-chip">
              <i style={{ background: '#db3d3d' }} /> Cliff
            </span>
          </div>
        )}
        {infoViewMode === 'zoning' && (
          <div className="legend-row">
            <span className="legend-chip">
              <i style={{ background: '#4ade80' }} /> Res
            </span>
            <span className="legend-chip">
              <i style={{ background: '#2563eb' }} /> Com
            </span>
            <span className="legend-chip">
              <i style={{ background: '#06b6d4' }} /> Office
            </span>
            <span className="legend-chip">
              <i style={{ background: '#f59e0b' }} /> Ind
            </span>
          </div>
        )}
        {infoViewMode === 'traffic' && (
          <div className="legend-row">
            <span className="legend-chip">
              <i style={{ background: '#22c55e' }} /> Free Flow
            </span>
            <span className="legend-chip">
              <i style={{ background: '#f59e0b' }} /> Busy
            </span>
            <span className="legend-chip">
              <i style={{ background: '#ef4444' }} /> Congested
            </span>
          </div>
        )}
        {infoViewMode === 'land-value' && (
          <div className="legend-row">
            <span className="legend-chip">
              <i style={{ background: '#3d9ed1' }} /> Low
            </span>
            <span className="legend-chip">
              <i style={{ background: '#2ec770' }} /> High
            </span>
            <span className="legend-chip">
              <i style={{ background: '#f5d133' }} /> Prime
            </span>
          </div>
        )}
        {infoViewMode === 'noise' && (
          <div className="legend-row">
            <span className="legend-chip">
              <i style={{ background: '#f5c238' }} /> Moderate
            </span>
            <span className="legend-chip">
              <i style={{ background: '#e62e33' }} /> Loud
            </span>
            <span className="legend-chip">
              <i style={{ background: '#752e8a' }} /> Pollution
            </span>
          </div>
        )}
      </div>

      <div className="debug-divider" />

      {/* .csmap Bundle Save / Load + 16-bit PNG Heightmap I/O */}
      <div className="panel-section">
        <span className="section-label">Save &amp; Export (.csmap / PNG)</span>
        <div className="pill-grid-2">
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating}
            onClick={onSaveLocalMap}
          >
            Quick Save
          </button>
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating || !hasLocalSave}
            onClick={onLoadLocalMap}
          >
            Quick Load
          </button>
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating}
            onClick={onExportCsMap}
          >
            Export .csmap
          </button>
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating}
            onClick={() => csmapInputRef.current?.click()}
          >
            Import .csmap
          </button>
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating}
            onClick={() => pngInputRef.current?.click()}
          >
            Import PNG
          </button>
          <button
            type="button"
            className="dock-btn compact"
            disabled={isGenerating}
            onClick={onExportHeightmap}
          >
            Export 16-bit
          </button>
        </div>

        <input
          ref={pngInputRef}
          type="file"
          accept=".png,image/png"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onImportHeightmap(file);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={csmapInputRef}
          type="file"
          accept=".csmap,application/octet-stream,application/gzip"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onImportCsMap(file);
              e.target.value = '';
            }
          }}
        />
        {mapNotice && <div className="map-notice">{mapNotice}</div>}
      </div>

      {mapStats && (
        <>
          <div className="debug-divider" />
          <div className="stats-mini-grid">
            <div>
              <span className="debug-label">Relief</span>
              <span className="debug-value">
                {mapStats.minElevation}m .. +{mapStats.maxElevation}m
              </span>
            </div>
            <div>
              <span className="debug-label">Water / Flat</span>
              <span className="debug-value">
                {mapStats.waterCoveragePct}% · {mapStats.buildablePct}%
              </span>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
