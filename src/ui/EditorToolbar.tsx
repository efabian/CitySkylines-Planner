import type { TreeSpeciesId } from '../buildings/foliageSystem';
import { useAppStore } from '../store/useAppStore';
import type { EditorToolId, ResourceBrushId, TerraformBrushId } from '../tools/types';

interface EditorToolbarProps {
  onUndo: () => void;
  onRedo: () => void;
}

const TOOLS: ReadonlyArray<{ id: EditorToolId; label: string; keyHint: string }> = [
  { id: 'inspect', label: 'Inspect', keyHint: '1' },
  { id: 'terraform', label: 'Terraform', keyHint: '2' },
  { id: 'water-source', label: 'Water', keyHint: '3' },
  { id: 'resource', label: 'Resources', keyHint: '4' },
  { id: 'foliage', label: 'Trees', keyHint: '5' },
];

const TERRAFORM_BRUSHES: ReadonlyArray<{ id: TerraformBrushId; label: string }> = [
  { id: 'raise', label: 'Raise' },
  { id: 'lower', label: 'Lower' },
  { id: 'level', label: 'Level' },
  { id: 'smooth', label: 'Smooth' },
  { id: 'slope', label: 'Slope' },
];

const RESOURCE_BRUSHES: ReadonlyArray<{ id: ResourceBrushId; label: string }> = [
  { id: 'fertile', label: 'Fertile' },
  { id: 'forest', label: 'Forest' },
  { id: 'ore', label: 'Ore' },
  { id: 'oil', label: 'Oil' },
];

const SPECIES_OPTIONS: ReadonlyArray<{ id: TreeSpeciesId | 'auto'; label: string }> = [
  { id: 'auto', label: 'Biome Mix' },
  { id: 0, label: 'Pine' },
  { id: 1, label: 'Oak' },
  { id: 2, label: 'Palm' },
];

export function EditorToolbar({ onUndo, onRedo }: EditorToolbarProps) {
  const settings = useAppStore((s) => s.toolSettings);
  const history = useAppStore((s) => s.history);
  const hover = useAppStore((s) => s.hoverTelemetry);
  const waterSourceCount = useAppStore((s) => s.waterSourceCount);

  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const setTerraformBrush = useAppStore((s) => s.setTerraformBrush);
  const setResourceBrush = useAppStore((s) => s.setResourceBrush);
  const setResourceErase = useAppStore((s) => s.setResourceErase);
  const setFoliageErase = useAppStore((s) => s.setFoliageErase);
  const setFoliageSpecies = useAppStore((s) => s.setFoliageSpecies);
  const setBrushRadius = useAppStore((s) => s.setBrushRadius);
  const setBrushStrength = useAppStore((s) => s.setBrushStrength);
  const setWaterSourceRadius = useAppStore((s) => s.setWaterSourceRadius);
  const setWaterSourceHeadMeters = useAppStore((s) => s.setWaterSourceHeadMeters);

  const tool = settings.activeTool;

  return (
    <div className="editor-toolbar-wrap">
      {hover.active && (
        <div className="glass-panel hover-readout">
          <span>
            XZ{' '}
            <strong className="mono-text">
              {Math.round(hover.x)}m, {Math.round(hover.z)}m
            </strong>
          </span>
          <span>·</span>
          <span>
            Elev <strong className="mono-text">{hover.elevation.toFixed(1)}m</strong>
          </span>
          <span>·</span>
          <span>
            Slope <strong className="mono-text">{hover.slopeDeg.toFixed(0)}°</strong>
          </span>
          {hover.waterDepth > 0.05 && (
            <>
              <span>·</span>
              <span>
                Water <strong className="mono-text">{hover.waterDepth.toFixed(1)}m</strong>
              </span>
            </>
          )}
        </div>
      )}

      {tool !== 'inspect' && (
        <div className="glass-panel tool-subbar">
          {tool === 'terraform' && (
            <>
              <div className="subbar-group">
                {TERRAFORM_BRUSHES.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={`choice-pill compact ${settings.terraformBrush === b.id ? 'active' : ''}`}
                    onClick={() => setTerraformBrush(b.id)}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              <div className="subbar-sliders">
                <label className="inline-slider">
                  <span>Radius {settings.brushRadius}m</span>
                  <input
                    type="range"
                    min={25}
                    max={380}
                    step={5}
                    value={settings.brushRadius}
                    onChange={(e) => setBrushRadius(Number(e.target.value))}
                    className="time-slider"
                  />
                </label>
                <label className="inline-slider">
                  <span>Strength {Math.round(settings.brushStrength * 100)}%</span>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={settings.brushStrength}
                    onChange={(e) => setBrushStrength(Number(e.target.value))}
                    className="time-slider"
                  />
                </label>
              </div>
              <span className="subbar-hint">
                {settings.terraformBrush === 'slope'
                  ? 'Drag from point A to B to carve a smooth ramp'
                  : settings.terraformBrush === 'level'
                    ? 'Click & drag to level terrain to clicked elevation'
                    : 'Drag to sculpt · Hold Alt to invert Raise/Lower · [ / ] size'}
              </span>
            </>
          )}

          {tool === 'water-source' && (
            <>
              <div className="subbar-sliders">
                <label className="inline-slider">
                  <span>Spring Radius {settings.waterSourceRadius}m</span>
                  <input
                    type="range"
                    min={60}
                    max={280}
                    step={10}
                    value={settings.waterSourceRadius}
                    onChange={(e) => setWaterSourceRadius(Number(e.target.value))}
                    className="time-slider"
                  />
                </label>
                <label className="inline-slider">
                  <span>Water Head +{settings.waterSourceHeadMeters}m</span>
                  <input
                    type="range"
                    min={4}
                    max={40}
                    step={2}
                    value={settings.waterSourceHeadMeters}
                    onChange={(e) => setWaterSourceHeadMeters(Number(e.target.value))}
                    className="time-slider"
                  />
                </label>
              </div>
              <span className="subbar-hint">
                Active springs: {waterSourceCount} · Click to place · Alt+Click spring to remove
              </span>
            </>
          )}

          {tool === 'resource' && (
            <>
              <div className="subbar-group">
                {RESOURCE_BRUSHES.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className={`choice-pill compact ${settings.resourceBrush === r.id ? 'active' : ''}`}
                    onClick={() => setResourceBrush(r.id)}
                  >
                    {r.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={`choice-pill compact ${settings.resourceErase ? 'active-danger' : ''}`}
                  onClick={() => setResourceErase(!settings.resourceErase)}
                >
                  {settings.resourceErase ? 'Erase' : 'Paint'}
                </button>
              </div>
              <div className="subbar-sliders">
                <label className="inline-slider">
                  <span>Radius {settings.brushRadius}m</span>
                  <input
                    type="range"
                    min={25}
                    max={380}
                    step={5}
                    value={settings.brushRadius}
                    onChange={(e) => setBrushRadius(Number(e.target.value))}
                    className="time-slider"
                  />
                </label>
              </div>
            </>
          )}

          {tool === 'foliage' && (
            <>
              <div className="subbar-group">
                {SPECIES_OPTIONS.map((sp) => (
                  <button
                    key={String(sp.id)}
                    type="button"
                    className={`choice-pill compact ${settings.foliageSpecies === sp.id ? 'active' : ''}`}
                    onClick={() => setFoliageSpecies(sp.id)}
                  >
                    {sp.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={`choice-pill compact ${settings.foliageErase ? 'active-danger' : ''}`}
                  onClick={() => setFoliageErase(!settings.foliageErase)}
                >
                  {settings.foliageErase ? 'Clear' : 'Plant'}
                </button>
              </div>
              <div className="subbar-sliders">
                <label className="inline-slider">
                  <span>Radius {settings.brushRadius}m</span>
                  <input
                    type="range"
                    min={25}
                    max={380}
                    step={5}
                    value={settings.brushRadius}
                    onChange={(e) => setBrushRadius(Number(e.target.value))}
                    className="time-slider"
                  />
                </label>
              </div>
            </>
          )}
        </div>
      )}

      <div className="glass-panel tool-mainbar">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`dock-btn ${tool === t.id ? 'active' : ''}`}
            onClick={() => setActiveTool(t.id)}
          >
            {t.label} <span className="kbd-badge">{t.keyHint}</span>
          </button>
        ))}

        <div className="dock-divider" />

        <button
          type="button"
          className="dock-btn compact"
          disabled={!history.canUndo}
          onClick={onUndo}
          title={history.undoLabel ? `Undo: ${history.undoLabel}` : 'Nothing to undo'}
        >
          Undo <span className="kbd-badge">⌘Z</span>
        </button>
        <button
          type="button"
          className="dock-btn compact"
          disabled={!history.canRedo}
          onClick={onRedo}
          title={history.redoLabel ? `Redo: ${history.redoLabel}` : 'Nothing to redo'}
        >
          Redo <span className="kbd-badge">⇧⌘Z</span>
        </button>
      </div>
    </div>
  );
}
