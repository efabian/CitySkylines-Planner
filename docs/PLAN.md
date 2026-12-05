# City Planner — Cities: Skylines 3D Terrain & Skyline Showcase Plan

## Confirmed Technical Decisions

- **Target Scope**: Interactive **Terrain & Skyline Showcase** (Phases 0–4: procedural terrain, dynamic hydrology, terraforming/map editor, spline road networks with bridges/intersections, roadside zoning, procedural skyline & foliage, day/night atmosphere, and map overlays — engineered cleanly so live simulation & traffic can plug in later).
- **UI Framework**: **React + Zustand** (Zustand holds HUD/tool/inspector state; hot 60fps Three.js loops stay completely outside React renders).
- **Asset Strategy**: **100% Procedural** (procedural terrain splats, procedural water shaders, procedural road extrusions, procedural modular buildings with canvas-baked PBR + night-window facade atlases, procedural instanced trees — zero external model dependencies required).
- **Renderer Target**: **Three.js WebGL2** (broad browser compatibility, Cascaded Shadow Maps, instancing/batching, post-processing bloom/SMAA/AO).

---

## 1. World Scale, Coordinate System & Core Constants

| Parameter | Value | Rationale |
|---|---|---|
| **Coordinate System** | Right-handed, **Y-up** (`+X` East, `+Y` Up, `+Z` South) | Native Three.js convention |
| **Base Unit** | `1.0 world unit = 1 meter` | Intuitive camera altitude, roads, and skyscraper heights |
| **Zoning Cell Size** | `8m × 8m` | Exact Cities: Skylines zoning cell scale (`4×4` lot = `32m × 32m`) |
| **Map Tile Size** | `128 × 128` cells = `1,024m × 1,024m` | Clean power-of-two alignment for terrain chunks & tile borders |
| **Playable Map Grid** | `5 × 5` tiles (`5,120m × 5,120m`) | 25 tiles; centered at `(0, 0, 0)` (`[-2560, +2560]`) |
| **Outer Horizon Skirt** | `10,240m × 10,240m` surrounding ring | Seamless mountains/ocean out to the horizon |
| **Elevation Range** | `-64m` to `+512m`; default sea level `0m` | Dramatic valleys & peaks without precision loss |
| **Determinism** | Seeded PRNG (`Mulberry32` / `PCG32`) | Reproducible maps, skylines, and compact `.csmap` exports |

---

## 2. System Architecture

Keep **Headless World/Generation** cleanly separated from **Three.js Rendering** and **React UI**:

```mermaid
flowchart TD
    subgraph MainThread["Main Thread (60-120 FPS)"]
        UI["React + Zustand HUD (Toolbar, Map Controls, Debug Overlay)"]
        Tools["Tool State Machine & Command Stack (Undo/Redo)"]
        Input["RTS Camera Rig & Heightfield Raycaster"]
        Render["Three.js WebGL2 SceneManager"]
        SubRender["Terrain CDLOD | Water | Roads | Procedural Skyline | Instanced Foliage"]
        Render --> SubRender
        UI <--> Tools
        Input --> Tools
        Tools --> Render
    end

    subgraph Worker["World & Generation Web Worker"]
        MapGen["Procedural Terrain, Erosion & Biomes"]
        Hydro["Shallow-Water River & Coastal Sim"]
        Net["Road Graph, Zoning & Lot Solver"]
    end

    Tools -- "Typed RPC Commands" --> Worker
    Worker -- "Dirty Chunks, DataTextures & Instance Buffers (Transferable)" --> Render
    Worker -- "Status & Telemetry" --> UI
```

### Repository Layout

```text
city-planner/
├── docs/
│   └── PLAN.md                      # This finalized implementation plan
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── src/
│   ├── main.tsx                     # React bootstrap
│   ├── App.tsx                      # Canvas viewport + HUD shell
│   ├── core/
│   │   ├── constants.ts             # World scale, tile/cell/chunk constants
│   │   ├── prng.ts                  # Seeded Mulberry32 PRNG + hash helpers
│   │   ├── types.ts                 # Shared Worker RPC & telemetry types
│   │   └── commandStack.ts          # Undo/Redo command pattern (Phase 2+)
│   ├── map/                         # Phase 1-2: heightfield, erosion, hydrology, biomes
│   ├── network/                     # Phase 3: Bezier road graph, snapping, meshes, grading
│   ├── zoning/                      # Phase 4: 8m×8m zone grids & lot packing
│   ├── buildings/                   # Phase 4: procedural skyline, facade atlas, foliage
│   ├── render/
│   │   ├── sceneManager.ts          # WebGL2Renderer, resize, render loop, stats, dispose
│   │   ├── cameraRig.ts             # Damped RTS pan/orbit/zoom + ground clamp
│   │   ├── atmosphere.ts            # Physically-inspired Sky dome, Sun/Moon, fog, time-of-day
│   │   └── referenceGrid.ts         # Phase 0 5x5 tile grid & scale ruler (replaced by terrain in Phase 1)
│   ├── store/
│   │   └── useAppStore.ts           # Zustand UI/camera/time/debug/worker state
│   ├── workers/
│   │   ├── world.worker.ts          # Module Web Worker entry point
│   │   └── workerClient.ts          # Typed Promise/event RPC wrapper
│   └── ui/
│       ├── HudOverlay.tsx           # Cities: Skylines-inspired top/bottom HUD chrome
│       └── DebugPanel.tsx           # Live FPS, frame ms, draw calls, tris, camera, worker status
└── tests/
    ├── constants.test.ts
    ├── prng.test.ts
    └── cameraRig.test.ts
```

---

## 3. Core Subsystems Summary

### Terrain & Map Engine (Phase 1–2)
- Authoritative CPU `Float32Array` heightfield (`1025 × 1025`, `5m` spacing) mirrored to a GPU `DataTexture` with sub-region partial updates (`copyTextureToTexture`) for 60fps real-time sculpting.
- `16 × 16` chunked **CDLOD** (continuous vertex morphing) to eliminate T-junction cracks and LOD popping from `18m` street view up to `3,800m` overview.
- Multi-stage procedural generator in Web Worker: Macro coastline/valley presets (**Coastal Bay**, **Alpine Valley**, **Archipelago**, **Twin Rivers**) -> Ridged Multifractal + Domain-Warped FBM -> Hydraulic & Thermal Erosion -> Biome splatting (Temperate, Boreal, Tropical, Desert) with **triplanar cliff projection**, anti-tiling dual-scale UV sampling, and `fwidth` topographic contour lines.
- **16-bit grayscale PNG heightmap importer** compatible with standard `1081×1081` Cities: Skylines DEMs.

### Dynamic Hydrology & Water (Phase 1–2)
- Shallow-water virtual-pipe simulation (`256 × 256` grid in Web Worker) supporting mountain spring water sources, ocean sea-level boundaries, and baked steady-state rivers on load.
- Water shader with Beer-Lambert depth absorption (turquoise shallows -> deep navy), velocity-driven dual-phase flow-map normals, shoreline/rapids foam, and Fresnel sky reflections.

### Spline Road Network & Bridges (Phase 3)
- Cubic Bézier `RoadGraph` (`RoadNode`, `RoadSegment`, `RoadType`) supporting local 2-lane streets, 4/6-lane avenues, 1-way highways, ramps, and rail lines.
- Precision snapping (existing nodes, De Casteljau segment auto-splitting, 90°/45° angular guides, `8m` zoning-cell length snap) + `PageUp`/`PageDown` elevation stepping (auto-bridges with piers over water, tunnels through cliffs).
- Procedural arc-length extruded road decks/curbs/sidewalks, `earcut`-triangulated intersection aprons with corner fillets & crosswalks, and undoable terrain cut-and-fill embankment grading.

### Procedural Skyline, Zoning & Foliage (Phase 4)
- Roadside `8m × 8m` (`4`-cell deep) zoning grids with spatial-hash overlap resolution, plus greedy `1×1` to `4×4` lot packing.
- **100% Procedural Skyline Generator**:
  - Low-density pitched-roof homes with terraced retaining foundations, yards, and driveways.
  - Mid-rise commercial/mixed-use blocks and stepped/setback/chamfered/glass high-density towers (`40m–280m`) with crowns and spires, plus iconic landmarks.
  - Procedural OffscreenCanvas PBR **Facade Atlas** + per-window night illumination shader (`hash(floor, col, seed)`) and interior parallax depth for a sparkling night skyline with zero extra point lights.
  - Rendered via `BatchedMesh` / `InstancedMesh` alongside `InstancedMesh` multi-LOD trees (`50,000+` trees with wind sway and automatic clearing around roads/buildings).

### Atmosphere, Shadows & Visual Polish (Phases 0–4)
- **Cascaded Shadow Maps (CSM)** with texel-snapping across 4 cascades (`0–2,800m`) to prevent shadow swimming.
- Physically-based sky dome (`Sky` shader), golden-hour & night lighting cycle, height-based aerial perspective fog, selective HDR Bloom (night windows & streetlights), SMAA, and ACES Filmic tone mapping.
- **Info View Overlays**: Classic Cities: Skylines white-out mode for Terrain Contours, Water Flow, Natural Resources, Wind, and Zoning.

---

## 4. Phased Implementation Roadmap

### Phase 0 — Core Engine, Viewport & Tooling Foundation *(Current)*
- Scaffold Vite + React 19 + TypeScript (strict) + Zustand + Three.js (WebGL2) + Vitest.
- Implement `SceneManager` (WebGL2 renderer, ACES tone mapping, resize, clean dispose lifecycle, live stats collector).
- Implement Cities: Skylines-style damped `CameraRig` (WASD/Arrow/middle-drag pan scaled by altitude, right-drag/Q/E orbit & pitch clamp `12°–85°`, logarithmic scroll zoom `18m–3,800m`).
- Implement `Atmosphere` (Preetham `Sky`, Sun directional light, Hemisphere fill, fog, interactive Time-of-Day control).
- Render `5×5` tile reference grid (`5,120m × 5,120m`) with starting center tile highlight and `8m` scale preview.
- Set up typed Web Worker RPC plumbing (`world.worker.ts` + `workerClient.ts`) with heartbeat & roundtrip latency metric.
- Build sleek Cities: Skylines-inspired React HUD (`HudOverlay` + collapsible `DebugPanel`).
- **Verification**: `npm test` passes unit tests, `npm run build` compiles with zero TS/Vite errors, and dev server renders smoothly at 60fps.

### Phase 1 — Procedural Map, CDLOD Terrain, Dynamic Water & CSM
- Heightfield (`1025×1025`), seeded 4-preset procedural generator + hydraulic/thermal erosion in Worker.
- `16×16` CDLOD terrain renderer with biome splatmaps, triplanar cliffs, anti-tiling, and `fwidth` contour lines.
- Shallow-water river/ocean simulation + flow-map/foam/depth-absorption water shader.
- Cascaded Shadow Maps (CSM) + 16-bit PNG heightmap importer.

### Phase 2 — Map Editor, Terraforming, Foliage & `.csmap` Export
- Fast CPU DDA heightfield raycaster + Undo/Redo `CommandStack`.
- Terraforming brushes (Raise, Lower, Level, Smooth, Slope), Water Source placer, Resource brush.
- Instanced multi-LOD procedural trees (`50k+` instances) + `5×5` tile border overlay + `.csmap` zip export/import & IndexedDB autosave.

### Phase 3 — Spline Road Network, Intersections & Bridges
- Cubic Bézier `RoadGraph`, snapping engine, auto segment splitting, `PageUp`/`PageDown` elevation.
- Procedural road extrusion, `earcut` intersection aprons & crosswalks, bridges with piers, tunnels, terrain cut-and-fill grading, and highway outside connections.

### Phase 4 — Zoning, Procedural Skyline, Night Lighting & Showcase Polish
- Roadside `8m×8m` zoning grids, lot packing, and zone painting (plus one-click "Auto-Grow Skyline" showcase mode!).
- Procedural residential/commercial/skyscraper generator + canvas-baked PBR/night-window facade atlas + `BatchedMesh` renderer.
- Post-processing (SMAA, selective Bloom, N8AO), white-out Info Views (Contours, Resources, Water Flow, Zoning), Cinematic Free-Cam (`Tab`), and performance profiling.
