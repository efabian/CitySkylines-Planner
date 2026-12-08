# City Design Plan: "Harborview"

A step-by-step plan for designing a complete, showcase-quality city **with the tools the planner already has**: no new code needed. Every number below comes from the real engine specs (`zoneTypes.ts`, `roadTypes.ts`, `ploppables.ts`, `lotPacker.ts`, `citySim.ts`, `roadGraph.ts`), so the design works within the simulation instead of fighting it.

> **Concept:** A temperate harbor city of roughly 5 km², with a compact glass-tower downtown on the bay, mid-rise neighborhoods ringing it, leafy hillside suburbs, and a rail-served industrial port kept downwind and out of sight. The hero shot is the skyline at golden hour (~16:45), with the Sky Needle rising over the waterfront.

---

## 0. Design Brief & Success Criteria

| Goal | Measurable target (checked in HUD / Info Views) |
| --- | --- |
| Iconic skyline | Office towers reach the `245 m` cap in the core; Sky Needle (`295 m`) is the tallest point |
| Balanced growth | RCI demand bars all stay between `-10` and `+40` after zoning is done |
| Livable neighborhoods | No `res-low` cell inside the 230–260 m noise radius of industry or the stadium (**Noise** view) |
| Flowing traffic | Average **Traffic Flow ≥ 75%**, no arterial segment stuck red in the **Traffic** view |
| Clean waterfront | No industrial zoning within 300 m of the downtown shoreline |
| Green city | At least one park within ~380 m of every high-density block (**Land Value** view) |

---

## 1. Engine Constraints That Shape the Design

These are the hard rules the planner enforces. Design around them from the start.

| Constraint | Value | Design implication |
| --- | --- | --- |
| Map size | `5,120 m × 5,120 m`, coordinates `-2560..+2560` | Downtown near `(0, 0)` keeps the skyline centered in the horizon |
| Zoning depth | 4 cells × `8 m` = **32 m** each side of a road | Parallel streets ~`96–112 m` apart give full-depth back-to-back lots |
| Zonable roads | `local-2`, `avenue-4`, `boulevard-6` only | Highways, ramps, and rail make natural zoning breaks and buffers |
| Highways | `highway-3` is **one-way** | Always draw highways as **paired carriageways** (one per direction) |
| Max grade | Street 15%, Avenue 13%, Blvd 12%, Ramp 13%, Highway 11%, **Rail 8%** | Lay rail first in valleys, then fit the roads around it |
| Junction angle | ≥ **22°** | Avoid acute Y-junctions; use 3-click curves to meet roads at near-right angles |
| Skyline falloff | Gaussian core factor, σ ≈ **420 m** around the centroid of `office` + `com-high` cells | Keep office zoning **compact** (~800 m across) or the peak gets diluted |
| Waterfront bonus | +16% height within ~120 m of water | Put the tallest office frontage right on the shore |
| Zone heights | Res-Low `6–12 m`, Com-Low `8–18 m`, Industry `10–24 m`, Res-High `28–96 m`, Com-High `42–165 m`, Office `58–245 m` | Layer zones outward from tallest to lowest for a classic "tent" skyline |
| Industry emissions | Noise radius `230 m`, pollution radius `240 m` | Keep a **≥ 300 m buffer** between industry and residential |

### Landmark influence radii

| Landmark | Footprint | Land Value | Noise | Best placement |
| --- | --- | --- | --- | --- |
| Sky Needle Tower | `24 m` | **+0.48 @ 560 m** | 0.08 @ 110 m | Waterfront edge of the office core |
| Central Plaza Park | `28 m` | +0.42 @ 380 m | none | Between downtown and the mid-rise ring |
| Waterfront Stadium | `46 m` | +0.34 @ 440 m | **0.24 @ 260 m** | Next to commercial and transit, away from suburbs |
| Wind Turbine | `12 m` | none | 0.16 @ 140 m | Exposed ridges (taller rotor with elevation) |
| Solar Array | `30 m` | +0.06 @ 140 m | none | Flat land between industry and farmland |
| Water Tower | `14 m` | +0.08 @ 160 m | none | Hilltops above the suburbs |

---

## 2. Target Layout

```mermaid
flowchart TB
    subgraph North["North Hills (z < -1200)"]
        SUB_N["Hillside Suburbs<br/>res-low + com-low"]
        RIDGE["Ridge Wind Farm<br/>4-6 turbines"]
        WT["Water Tower"]
    end
    subgraph Center["City Center (-800 < x,z < 800)"]
        CORE["Office Core<br/>office + com-high"]
        NEEDLE["Sky Needle<br/>(waterfront)"]
        PARK["Central Plaza Park"]
        MID["Mid-Rise Ring<br/>res-high + com-low"]
    end
    subgraph South["Bay & Waterfront"]
        BAY["Coastal Bay"]
        STAD["Waterfront Stadium"]
    end
    subgraph East["East Port (x > 1400)"]
        IND["Industrial Port<br/>industrial"]
        SOLAR["Solar Arrays"]
        RAIL["Freight + Commuter Rail"]
    end
    HWY["Paired Highway Ring<br/>+ Ramps"]

    SUB_N --> MID --> CORE
    CORE --- NEEDLE --- BAY
    PARK --- CORE
    MID --- STAD
    HWY --- CORE
    HWY --- IND
    RAIL --- IND
    RAIL --- CORE
    RIDGE -.- SUB_N
    SOLAR -.- IND
```

| District | Zones | Approx. area | Target height band |
| --- | --- | --- | --- |
| Office Core | `office` (center) wrapped by `com-high` | ~0.6 km² | 120–245 m |
| Mid-Rise Ring | `res-high` with `com-low` on avenue corners | ~1.2 km² | 28–96 m |
| Hillside Suburbs | `res-low` with small `com-low` main streets | ~1.6 km² | 6–18 m |
| East Port | `industrial` | ~0.8 km² | 10–24 m |
| Green & Utility Belts | trees, parks, turbines, solar | everything else | none |

---

## 3. Build Phases

Save a `.csmap` **milestone file** at the end of each phase (*Export .csmap* in the Map panel, `M`) and use Quick Save often. Undo/Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`) covers all terrain, road, zone, tree, and landmark edits.

### Phase A: Site Selection (~15 min)
1. Open the Map panel (`M`). Choose preset **Coastal Bay**, biome **Temperate**, sea level `0 m`, erosion `100%`.
2. Start from seed `skylines-bay-01` (the Emerald Bay seed). Try 3–5 alternates with the random-seed button and compare them.
3. For each candidate, check:
   - **Buildable** view: a flat area of 1.5 km or more right next to the bay for downtown.
   - **Elevation / Contours**: hills to the north (suburbs, ridge turbines), a low valley to the east (port + rail).
   - **Water Flow**: rivers that reach the bay away from the planned core, so the waterfront stays calm.
   - **Resources**: Ore/Oil to the east is a bonus because it justifies the industrial port's location.
4. Lock the seed and **export `harborview-00-site.csmap`**.

### Phase B: Terrain Shaping (~20 min)
Tool `2` (Terraform). Resize the brush with `[` / `]`.
1. **Level** the downtown plateau to ~`4–8 m` above sea level, about 1.4 km × 1 km along the shore.
2. **Slope** brush: carve gentle ≤ 8% grades for the rail corridor from the east valley into the core.
3. **Smooth** the shoreline into a clean, slightly curved promenade edge. Leave one natural cove for the stadium.
4. **Raise** a ridge in the north (≥ 120 m) if the seed doesn't already have one; it hosts the wind farm and frames the skyline.
5. Tool `3` (Water): add or adjust 1–2 springs in the northern hills so a river flows **west of the core** into the bay. Remove springs that would flood the port valley.
6. Check the **Buildable** view again and **export `harborview-01-terrain.csmap`**.

### Phase C: Regional Connections (~20 min)
Tool `6` (Roads). Use `PageUp`/`PageDown` (±3 m) for elevated sections.
1. **Keep the auto-generated outside highway connections.** Reroute them if they cut through the planned core.
2. Build a **paired `highway-3` ring** about 1.2–1.5 km from the center. Draw it as two one-way carriageways ~30 m apart. Elevate it as a bridge where it crosses the river and the cove.
3. Add **3–4 interchanges** with `ramp-1` (downtown north, port east, suburbs northwest, waterfront west). Meet ramps at ≥ 22°, curve them in with the 3-click Curve mode, and offset vertically so overpass clearance validation passes.
4. **Rail (`rail-2`)**: lay one line from the east map edge, through the port, along the valley at ≤ 8%, ending at a downtown terminus next to the core. Tunnel through any hill instead of grading over it.
5. Press `Space` and watch the commuter trains run end to end. **Export `harborview-02-connections.csmap`**.

### Phase D: Arterial & Street Grid (~40 min)
1. **Waterfront boulevard (`boulevard-6`)**: one continuous curved spine along the shore, ~40 m inland, so the first 32 m zoning band faces the water.
2. **Radial avenues (`avenue-4`)**: 5–6 avenues fanning out from the core to the highway interchanges. Their crossings form the district grid.
3. **Downtown grid (`local-2` + `avenue-4`)**: a tight grid with parallel streets **96–112 m apart** (12–14 cells). Use 90° snapping guides and the `8 m` cell snap.
4. **Mid-rise ring**: a slightly larger grid (~120 m blocks), rotated to follow the shoreline.
5. **Suburbs**: **Freeform** curved `local-2` streets that follow contour lines (≤ 15% grade) in the northern hills, with loops and cul-de-sacs and few through-roads.
6. **Port**: a coarse `avenue-4` grid (~150 m blocks) for big industrial lots, connected straight to the east interchange and **not** through residential streets.
7. Use the **Upgrade** mode to widen any avenue that later shows congestion. **Export `harborview-03-roads.csmap`**.

### Phase E: Zoning (~30 min)
Tool `8` (Zone). Block Fill for whole blocks, Brush for edges.

Zone from the center outward. The skyline core is the centroid of all `office`/`com-high` cells, so order matters.
1. **Office** in the ~3×3 downtown blocks nearest the water, plus the full waterfront boulevard frontage in the core.
2. **Com-High** in a one-block ring around the office core and along the main radial avenues for ~300 m.
3. **Res-High** in the mid-rise ring, mixed with **Com-Low** at avenue intersections for neighborhood shops.
4. **Res-Low** across the hillside suburbs. Line the suburban main street with a short strip of **Com-Low**.
5. **Industrial** only in the east port, **≥ 300 m** from any residential zone, with the highway and rail between them as the buffer.
6. Leave the river banks, the cove, and the ridge **unzoned** for green belts.
7. Check the RCI bars and adjust ratios until all three sit in the `-10..+40` band. As a rough starting ratio, use **Res 50% · Com 20% · Office 15% · Industry 15%** of zoned cells.
8. **Export `harborview-04-zoning.csmap`**.

> [!TIP]
> If the skyline looks flat, the office zone is probably too spread out. Remove outlying office/com-high patches so the core centroid tightens, and towers will grow taller toward the middle.

### Phase F: Landmarks (~15 min)
Tool `9` (Landmarks). Press `R` to rotate 45°. Placement clears trees automatically.
1. **Sky Needle**: on the waterfront edge of the office core. Its 560 m Land Value radius should cover the whole downtown.
2. **Central Plaza Park**: one block inland, between the office core and the mid-rise ring. Add a **second park** in the mid-rise ring if any high-density area is still outside a 380 m radius.
3. **Waterfront Stadium**: in the cove next to com-high and the rail terminus. Confirm no `res-low` sits within its 260 m noise radius.
4. **Wind Turbines (4–6)**: along the northern ridge crest, spaced ≥ 60 m apart. Higher placement means bigger, more dramatic rotors.
5. **Solar Arrays (2–3)**: flat land between the port and the eastern map edge.
6. **Water Tower**: highest suburban hilltop, visible against the sky.
7. **Export `harborview-05-landmarks.csmap`**.

### Phase G: Greening & Foliage (~15 min)
Tool `5` (Trees). Use Biome Mix, or pick a species.
1. **Green belts**: dense Oak/Pine along both river banks and on the slope between the suburbs and the mid-rise ring.
2. **Industrial screen**: a thick Pine band (~80–120 m) between the port and the nearest neighborhoods.
3. **Ridge forest**: scattered Pine around the wind farm, leaving the turbine footprints clear.
4. **Boulevard accents**: light tree painting along the waterfront promenade's inland side. Do not paint over zoned lots.
5. **Export `harborview-06-green.csmap`**.

### Phase H: Simulate, Audit & Iterate (~30 min)
Run the simulation (`Space`) and step through the Info Views (Map panel):

| Info View | What to look for | Typical fix |
| --- | --- | --- |
| **Traffic** | Red arterials near interchanges or the core | Upgrade `avenue-4` → `boulevard-6`; add a parallel street or another ramp |
| **Land Value** | Cold spots in res-high / com-high | Add a park; move the Sky Needle or a second park closer |
| **Noise** | Noise bleeding into suburbs | Move the stadium or industry, rezone edges as com-low, add tree buffers |
| **Zoning** | Gaps, orphaned cells, zones on steep slopes | Block Fill gaps; unzone anything that is red in the **Buildable** view |
| **Buildable / Slope** | Lots on steep terrain | Level brush, then re-zone |
| **Water Flow** | Flooded roads or lots after terraforming | Remove or move springs; raise roads onto bridges |

Use **Follow Vehicle** (`V`) to ride a commute from the suburbs to downtown and spot awkward junctions from street level. Iterate until every success criterion in section 0 is met. Then **export `harborview-07-final.csmap`** and a 16-bit PNG heightmap for archiving.

### Phase I: Showcase Polish (~10 min)
1. **Golden hour**: set the time to ~`16:45`. Frame the Sky Needle with the bay in the foreground, camera low over the water (`~18°` pitch).
2. **Night bloom**: set ~`22:30`. Check that the window glow, streetlights, headlights, beacons, and stadium floodlights read well with Bloom on.
3. **Cinematic mode**: `Tab` hides the HUD. Turn on **Audio** for wind on the ridge, the city murmur downtown, and water by the bay.
4. Capture screenshots or recordings of the 3–4 hero angles: waterfront skyline, ridge turbines looking toward downtown, port and rail at dusk, and a suburban street.

---

## 4. Milestone Checklist

| # | Milestone | Save file | Done when |
| --- | --- | --- | --- |
| A | Site chosen | `harborview-00-site.csmap` | Seed locked; flat bay-front area confirmed |
| B | Terrain shaped | `harborview-01-terrain.csmap` | Downtown plateau leveled; rail grades ≤ 8%; river west of core |
| C | Regional links | `harborview-02-connections.csmap` | Highway ring, interchanges, and rail all working; trains running |
| D | Road grid | `harborview-03-roads.csmap` | All districts have streets at 96–150 m spacing |
| E | Zoning | `harborview-04-zoning.csmap` | RCI in `-10..+40`; industry ≥ 300 m from homes |
| F | Landmarks | `harborview-05-landmarks.csmap` | All 6 landmark types placed per section 3F |
| G | Greening | `harborview-06-green.csmap` | River, industrial, and ridge belts planted |
| H | Audited | `harborview-07-final.csmap` | All section 0 success criteria met |
| I | Showcase | screenshots | Golden hour and night hero shots captured |

**Estimated total time:** ~3–4 hours of hands-on building.

---

## 5. Alternative Concepts (Same Process, Different Inputs)

| Concept | Preset / Biome | Key twist |
| --- | --- | --- |
| **Nordfjord** | Alpine Valley / Boreal, sea +2 m | Linear city along the fjord floor; rail tunnels; turbines on every ridge; night-bloom hero shot |
| **Coral Keys** | Archipelago / Tropical | Island-hopping highway bridges; one tower island; stadium on its own islet |
| **Twin Oasis** | Twin Rivers / Desert | Downtown at the river fork; solar farms in the desert; green river corridors as the only parks |

---

## 6. Planner Gaps Found While Planning (Optional Future Work)

These came up while writing the plan. None of them block it.
- No **Pollution** Info View: pollution is simulated but not visualized. The plan uses Noise and distance as a proxy.
- No **district naming/labels**: district boundaries live in this document only.
- No **public transit stops/lines** beyond commuter rail, so bus and metro planning is out of scope.
- No **screenshot/photo mode** button: capture with OS tools while the HUD is hidden (`Tab`).
