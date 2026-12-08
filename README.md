# CitySkylines-Planner

A 100% procedural, browser-based **Cities: Skylines-inspired 3D map editor, road builder, and living skyline showcase** built with **Three.js (WebGL2)**, **TypeScript**, **React 19**, **Zustand**, and **Web Workers**—requiring zero external `.glb`, image, or audio assets.

> **5.12 km × 5.12 km playable world** · **10.24 km horizon** · **100% procedural** · **Three.js WebGL2**

---

## Features

### Terrain, Hydrology & Atmosphere
- **Procedural World Generation (Web Worker)**: Synthesizes `1025×1025` heightfields across 4 presets (**Coastal Bay**, **Alpine Valley**, **Archipelago**, **Twin Rivers**) with 65,000-droplet hydraulic & thermal erosion and 4 natural resource layers (Fertile, Forest, Ore, Oil).
- **Real-Time Shallow-Water Simulation**: `256×256` virtual-pipe hydrology solver with water sources, coastal tides, and flowing rivers; terraforming or placing springs triggers live water-flow bursts.
- **Chunked CDLOD Terrain & 4 Biomes**: `16×16` vertex-morphing LOD chunks, seamless `10.24 km` outer horizon skirt, triplanar cliff shading, `fwidth` topographic contours, projected `5×5` tile borders, and **Temperate**, **Boreal**, **Tropical**, and **Desert** themes.
- **24-Hour Sky & Cascaded Shadows**: Preetham atmospheric sky dome, solar/lunar lighting, exponential aerial perspective fog, Beer-Lambert water depth absorption with dual-phase flow ripples, and 4-cascade texel-snapped `CSM` shadows.

### Interactive Map Editor & Procedural Foliage
- **Terraforming Brushes**: Raise, Lower, Level, Smooth, and Slope brushes with terrain-conforming 3D reticle, dirty sub-rect GPU texture sync, and full Undo/Redo history.
- **Water & Resource Sculpting**: Place or remove live water springs and paint/erase Fertile, Forest, Ore, and Oil deposits.
- **Instanced Procedural Trees**: 3 procedural species (**Pine**, **Oak**, **Palm**) with 2-tier LODs, `8×8` spatial culling buckets, GPU wind sway, biome tinting, and automatic clearing under roads and landmarks.

### Road & Rail Network
- **Spline Road Builder**: Straight, 3-Click Bézier Curve, Freeform, Upgrade, and Bulldoze modes across 6 network types (`2-Lane Local`, `4-Lane Avenue`, `6-Lane Boulevard`, `3-Lane Highway`, `1-Lane Ramp`, `2-Track Rail`).
- **Snapping, Bridges & Tunnels**: Node, segment, 90°/45° guide, and `8 m` grid snapping; `PageUp`/`PageDown` elevation stepping with automatic piers/girders over water or valleys and tunnel portals through hills.
- **Procedural Junctions & Grading**: Pullback-trimmed intersection aprons with fillets, crosswalks, night-glowing streetlights, cut-and-fill terrain grading, and border-to-border outside highway connections.

### Zoning, Procedural Skyline & HDR Bloom
- **Roadside Zoning & Lot Packing**: 4-deep `8 m × 8 m` roadside zoning grid (**Low/High Residential**, **Low/High Commercial**, **Industrial**, **Office**) with Block Fill and Brush tools plus greedy `1×1`–`4×4` lot packing.
- **Procedural Architecture & Facade Atlas**: Generated `1024×1024` PBR facade atlas (Albedo, Roughness/Metalness, Window Mask) driving houses, storefronts, warehouses, apartments, and setback/chamfered/twin skyscrapers with rooftop spires and blinking aviation beacons.
- **One-Click Showcase City & HDR Night Glow**: Instantly grow an organic downtown skyline with 4× MSAA `HalfFloatType` `UnrealBloomPass` lighting up skyscraper windows, streetlights, headlights, and landmarks at dusk and night.

### Live Traffic, Simulation & Info Views
- **Agents & Signals**: Directed right-hand lane & rail graph, A* routing, IDM-lite car-following with braking lights, 2-phase intersection traffic signals, instanced sedans/vans/trucks/commuter trains, and a **Follow Vehicle** camera mode.
- **City Simulation & 10 Info Views**: `128×128` Land Value, Noise, and Ground Pollution fields, live RCI Demand meters, Traffic Flow %, and Cities: Skylines-style Info Views (Natural, Contours, Elevation, Resources, Water Flow, Buildable, Zoning, Traffic, Land Value, Noise). Ground Pollution is simulated but not yet visualized as its own view.

### Landmarks, Procedural Audio & Showcase Gallery
- **6 Ploppable Landmarks**: Central Park, Sky Needle (295 m Observation Tower), Stadium, Wind Turbine (elevation-boosted spinning rotor), Solar Farm, and Water Tower—all feeding into Land Value and Noise fields.
- **100% Procedural Web Audio**: Altitude-responsive wind, traffic/population urban murmur, shoreline shimmer, and soft placement chimes synthesized in real time via the Web Audio API (muted by default).
- **4 Curated Showcase Gallery Worlds**: One-click **Emerald Bay**, **Midnight Fjord**, **Sunset Atoll**, and **Oasis Rivers** presets with pre-built skylines, signature landmarks, and curated lighting.
- **Import / Export & Quick Save**: Lossless 16-bit grayscale PNG heightmap import/export, `.csmap` (v4) full-world binary save/load (terrain, water, trees, roads, zones, landmarks), and IndexedDB Quick Save/Load.

---

## Getting Started

### Prerequisites
- **Node.js** `>= 20` and **npm** `>= 10`
- A WebGL2-capable browser

### Install & Run

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (typically `http://localhost:5173`).

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Type-check (`tsc --noEmit`) and build production bundles into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run typecheck` | Run strict TypeScript type-checking |
| `npm test` | Run the full Vitest suite (16 suites, 46 tests) |
| `npm run test:watch` | Run Vitest in watch mode |

---

## Controls & Shortcuts

### Camera
| Input | Action |
| --- | --- |
| `W` `A` `S` `D` / Arrow Keys / Middle-drag / `Shift` + Left-drag | Pan across the map (scaled by altitude) |
| Right-drag / `Q` & `E` | Orbit yaw & pitch (`12°`–`85°`) |
| Scroll Wheel | Logarithmic zoom (`18 m`–`3,800 m`) toward cursor |
| `V` | Toggle **Follow Vehicle** camera mode |
| `Esc` | Stop following vehicle / cancel active road chain / return to Inspect |

### Tools & Editing
| Key | Action |
| --- | --- |
| `1` | **Inspect** |
| `2` | **Terraform** (Raise / Lower / Level / Smooth / Slope) |
| `3` | **Water Sources** (click to place, `Alt` + click to remove) |
| `4` | **Resources** (Fertile / Forest / Ore / Oil) |
| `5` | **Trees** (Biome Mix / Pine / Oak / Palm) |
| `6` | **Roads & Rail** (Straight / Curve / Freeform / Upgrade) |
| `7` | **Bulldoze** (roads, zones, landmarks) |
| `8` | **Zone** (Block Fill / Brush) |
| `9` | **Landmarks** (ploppable structures) |
| `R` | Rotate landmark `45°` (while Landmarks tool is active) |
| `PageUp` / `PageDown` | Step road elevation (`±3 m`) for bridges, overpasses, and tunnels |
| `[` / `]` | Decrease / increase brush radius |
| `Cmd/Ctrl + Z` | Undo |
| `Cmd/Ctrl + Shift + Z` or `Cmd/Ctrl + Y` | Redo |

### Simulation & HUD
| Key | Action |
| --- | --- |
| `Space` | Pause / resume traffic & simulation |
| `M` | Toggle Map & Showcase Gallery panel |
| `F3` | Toggle Debug & Telemetry panel |
| `Tab` | Hide / show HUD (cinematic view) |

---

## Architecture & World Scale

The rendering loop runs completely outside React inside `SceneManager` (`requestAnimationFrame`), reading synced Zustand slices without triggering React re-renders per frame. Heavy terrain synthesis, hydraulic erosion, and shallow-water hydrology execute off the main thread in a module Web Worker with transferable `ArrayBuffer` payloads.

| Constant | Value |
| --- | --- |
| Zoning Cell Size | `8 m × 8 m` |
| Tile Size | `1,024 m × 1,024 m` (`128 × 128` cells) |
| Playable Map Grid | `5 × 5` tiles (`5,120 m × 5,120 m`) |
| Outer Horizon Skirt | `10,240 m × 10,240 m` |
| Heightfield Resolution | `1025 × 1025` (`-64 m` to `+512 m`) |
| Hydrology Grid | `256 × 256` virtual-pipe shallow water |

### Project Structure

```text
src/
├── audio/       # Procedural Web Audio ambient soundscape & chimes
├── buildings/   # Facade PBR atlas, procedural skyline generator, foliage, landmarks
├── core/        # World scale constants, deterministic PRNG, Undo/Redo stack, types
├── io/          # 16-bit PNG heightmap codec, .csmap v4 serializer, IndexedDB storage
├── map/         # Noise, heightfield, hydraulic erosion, hydrology, biomes, gallery presets
├── network/     # Cubic Bézier splines, road graph, snapping, terrain grading, road meshes
├── render/      # SceneManager, CameraRig, CDLOD terrain, water, CSM, bloom, traffic & city renderers
├── sim/         # Directed lane/rail graph, IDM-lite traffic sim, Land Value/Noise/Pollution sim
├── store/       # Zustand UI & tool state store
├── tools/       # Terrain brushes, editor controller, road/zone/plop tool controllers
├── ui/          # React HUD overlay, toolbar, map/gallery panel, debug telemetry panel
├── workers/     # Off-thread world generation & hydrology Web Worker + RPC client
└── zoning/      # Roadside zone grid, greedy lot packer, one-click showcase city generator
tests/           # 16 Vitest unit test suites (46 tests)
docs/PLAN.md     # Full phased technical architecture plan
```

See [docs/PLAN.md](docs/PLAN.md) for the complete technical design specification.
