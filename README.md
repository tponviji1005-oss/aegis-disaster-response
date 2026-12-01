# AEGIS — Agentic AI disaster assessment and emergency response

AEGIS takes UAV imagery and the geospatial picture around it, works out where
every detected object actually is on the ground, judges how badly each sector is
hit and how hard it is to reach, ranks the sectors, and recommends which unit to
send where — with the reasoning attached to every step.

Built for the PromptWars × TechSpark problem statement *"Agentic AI-Powered
Disaster Assessment and Emergency Response System"*.

**Measured result on the bundled mission: mean positional error 2.51 m across 42
surveyed control points, against the 10 m requirement.**

---

## 1. How it works

```
 UAV video ──► scripts/detect.py ──► detections.json
 (edge/GPU)    YOLOv8n · ONNX                │
                                             ▼
 GNSS + camera metadata ───────────► lib/georef.ts
                                     pinhole + gimbal + ground-plane
                                             │  ground coordinates
                                             ▼
                              ┌──────────────────────────┐
                              │  Agent chain             │
                              │  1 vision   interpret    │
                              │  2 spatial  access       │
                              │  3 priority rank         │
                              │  4 planner  deploy       │
                              └──────────────────────────┘
                                             │
                     ┌───────────────────────┼───────────────────────┐
                     ▼                       ▼                       ▼
                map + tables           GeoJSON / CSV           incident briefing
```

The split is deliberate. **Inference runs on the edge device**, where the GPU is.
The web application consumes the detector's output and does the reasoning, so
the deployment stays small (92 kB first load) and the pipeline is reproducible.

### The four agents

| Agent | File | What it decides |
|---|---|---|
| Vision | `lib/agents/vision.ts` | What the imagery shows per sector: people, vehicles, structures, worst damage grade, how much to trust the detector |
| Spatial | `lib/agents/spatial.ts` | Nearest hospital and shelter, which routes are degraded, whether a sector is cut off |
| Priority | `lib/agents/priority.ts` | Composite risk score 0–100 from four weighted factors, with every contribution exposed |
| Planner | `lib/agents/planner.ts` | Which unit goes to which sector, ETA, and what is left uncovered |

`lib/agents/orchestrator.ts` runs them in order and records a trace. Every stage
is a pure function of the stage before it, so a run is reproducible, every agent
is unit-testable on its own, and the trace is a genuine audit record rather than
logging.

### Why the recommendations are explainable

The risk weights are a published constant, not a tuned black box:

```ts
RISK_WEIGHTS = {
  lifeExposure:      0.40,  // people visible in the imagery
  structuralDamage:  0.25,  // how badly the built environment is hit
  accessDifficulty:  0.20,  // delay compounds in a disaster
  populationDensity: 0.15,  // residents at risk where nothing was seen
}
```

Every `PriorityItem` carries its four factor values alongside the score, and the
UI renders them as labelled meters. An incident commander can see exactly why
one sector outranked another and override it on informed grounds.

---

## 2. Georeferencing

`lib/georef.ts` converts a bounding box into a ground coordinate:

1. Take the **bottom-centre** of the box — where an upright object meets the
   terrain. Using the box centre would bias every position away from the camera
   by half the object's apparent height.
2. Back-project through the camera intrinsics (`fx, fy, cx, cy`) into a unit ray.
3. Rotate by **roll → pitch → yaw** into the local East-North-Up frame.
4. Intersect with the ground plane at the UAV's height above ground.
5. Convert the east/north offset to latitude and longitude.

Two things it deliberately does **not** do:

- It **refuses to guess.** A ray at or above the horizon throws
  `GeoreferenceError` and the detection is dropped with a reason. In a disaster
  a confidently wrong coordinate is worse than a missing one.
- It **reports its own error budget.** `estimateUncertainty` propagates GNSS,
  attitude and altitude error into a per-detection 1σ figure, shown in the
  table and written into both exports.

### Accuracy evaluation

The fixture is not hand-written. `scripts/generate-sample-mission.ts` places 54
surveyed objects on the ground and projects them *into* the camera using an
**independently implemented inverse camera model**, then perturbs the logged
telemetry with realistic sensor noise (GNSS σ 1.5 m, attitude σ 0.3°, altitude
σ 0.8 m). The pipeline only ever sees the noisy telemetry.

So the reported error is a real measurement against sensor noise, and the
forward and inverse models cross-check each other — if they ever disagree, the
accuracy test fails loudly.

| Metric | Value |
|---|---|
| Control points | 42 |
| **Mean positional error** | **2.51 m** (target ≤ 10 m ✓) |
| Median | 2.50 m |
| 90th percentile | 3.07 m |
| Worst case | 4.78 m |

---

## 3. Deliverables mapping

| Problem statement deliverable | Where it lives |
|---|---|
| Working prototype of the combined system | The deployed app; `app/page.tsx` |
| Object detection on satellite/UAV data | `scripts/detect.py` (YOLOv8n) |
| Edge-optimised pipeline for embedded GPU | `scripts/detect.py --export-onnx`, frame striding, streamed frames |
| Georeferenced records: class, bbox, location, timestamp | `lib/export.ts` → GeoJSON + CSV |
| Annotated UAV video | `scripts/detect.py --annotated` |
| Map-based view of detections and affected locations | `components/SectorMap.tsx` |
| Agentic decision support: damage, accessibility, priority | `lib/agents/*` + trace panel |
| Resource planning: locations, routes, deployment | `lib/agents/planner.ts` |
| Georeferencing accuracy vs 10 m target | `evaluateGeoreferencingAccuracy`, asserted in `tests/georef.test.ts` |

---

## 4. Running it

```bash
npm install
npm run dev          # http://localhost:3000
npm test             # 85 tests
npm run typecheck    # strict TypeScript, no errors
npm run build        # production build
```

Regenerate the sample mission fixture:

```bash
npm run generate:fixture
```

Run the detector on real UAV footage:

```bash
pip install -r scripts/requirements.txt
python scripts/detect.py --video mission.mp4 \
    --out data/detections.json \
    --annotated public/mission/annotated.mp4

# Export for a Jetson-class board:
python scripts/detect.py --export-onnx weights/yolov8n.onnx
```

### Deployment

Deploys to Vercel with no configuration and no environment variables. The
assessment runs server-side; the browser receives only the result.

---

## 5. Engineering notes

### Testing — 85 tests, all passing

| File | Covers |
|---|---|
| `tests/georef.test.ts` (20) | Camera model axis conventions, nadir and off-axis projection, horizon rejection, zero-altitude rejection, telemetry matching (including exact and midpoint ties), uncertainty monotonicity, **the ≤ 10 m accuracy requirement** |
| `tests/agents.test.ts` (29) | Sector assignment, per-sector detection indexing, damage grading, accessibility scoring, isolation logic, urgency thresholds, ranking order, tie-break determinism, unit suitability, double-assignment, unavailable units, full-pipeline determinism |
| `tests/export.test.ts` (18) | GeoJSON shape and `[lon, lat]` ordering, CSV column count and RFC 4180 escaping, timestamp arithmetic, and schema rejection of bad latitude, bad confidence, injected markup and empty telemetry |
| `tests/geo.test.ts` (9) | Haversine distance and symmetry, east/north offsets, the polar guard, rounding, clamping, mean and percentile edge cases |
| `tests/planner-rationale.test.ts` (7) | Exact deployment rationale for every unit kind, and nearest-facility distance parity with `haversineKm` |
| `tests/security-headers.test.ts` (2) | Every hardening header on every route, and no framework banner |

The tests assert behaviour that matters — that the boat goes to the sector roads
cannot reach, that an unavailable unit is never assigned, that a high-risk sector
with no capable unit is reported as an unmet need rather than silently dropped.

### Security

- **Every external input is validated.** `lib/schema.ts` range-checks every
  field: latitude ∈ [-90, 90], confidence ∈ [0, 1], altitude ∈ [1, 10000] m,
  identifiers restricted to `[A-Za-z0-9._:-]`. A payload that fails is rejected
  with field-scoped messages.
- **Body size is capped** at 8 MB before parsing, so an oversized upload is
  rejected rather than buffered.
- **Rate limited** per client IP (`lib/rate-limit.ts`), with bounded memory.
  The limiter is per-instance; that limitation is documented in the file rather
  than left implied.
- **Internal errors never leak.** Pipeline failures are logged server-side and
  return a generic 500.
- **No secrets, no credentials, no environment variables.** Nothing to leak.
- Security headers set in `next.config.mjs`: `X-Content-Type-Options`,
  `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`.

### Efficiency

- **Four runtime dependencies**: `next`, `react`, `react-dom`, `zod`. No map
  library, no chart library, no UI kit. The map is inline SVG — zero bytes of
  JS, zero network requests, works offline.
- **92 kB first load JS.** The pipeline, fixture and agent logic stay on the
  server; only the result crosses the wire.
- Single pass over detections per stage; `Map` lookups instead of nested scans.
- Frame striding in the detector cuts inference compute ~10× on redundant video.
- Frames are streamed, never buffered as a list — required on an embedded board.

| Stage | Before | After |
|---|---|---|
| Telemetry lookup per detection | O(D x T) linear scan | O(D log T) binary search |
| Per-sector summary | 9 passes over each sector's detections | 1 pass |
| Sector filter on selection change | haversine per detection per render | Map lookup, index built once |
| Timestamp formatting | Date.parse per exported row | parsed once per export |
| Map bounds | 4 passes + spread (argument-count limited) | 1 pass, no spread |

Runtime dependencies are exactly `next`, `react`, `react-dom` and `zod`; the map is hand-written SVG, so no mapping library, charting library or UI kit is shipped.

### Accessibility (WCAG 2.1 AA)

- **Semantic HTML throughout**: `header`/`main`/`footer`, `section` with
  `aria-labelledby`, `figure`/`figcaption`, real `table` with `scope`, `ol` for
  the ranked queue because the order is meaningful.
- **Skip link** to `#main` as the first focusable element.
- **Full keyboard operation.** Sector markers in the SVG are focusable with
  `role="button"`, `aria-pressed` and Enter/Space handlers. The priority queue
  is real `<button>` elements.
- **A single high-visibility focus ring** — outlines are never removed.
- **Nothing depends on colour alone.** Each sector carries its rank as a number
  inside the marker, urgency is spelled out as a text badge, and the detection
  table is a complete textual equivalent of the map.
- **Contrast verified.** Every token in `app/globals.css` is annotated with its
  ratio against the background; body text is 15.3:1, muted text 8.2:1, the
  lowest-contrast status colour 6.4:1 — all above the 4.5:1 AA threshold.
- `role="status"` with `aria-live="polite"` announces downloads without moving
  focus. `prefers-reduced-motion` is respected.

---

## 6. Honest limitations

- The bundled mission is **synthetic sample data**, generated by
  `scripts/generate-sample-mission.ts` and labelled as such everywhere it
  appears. Swapping in a real flight means replacing one JSON file.
- Georeferencing assumes **flat terrain**. On a slope the error grows with the
  height difference; this is the dominant unmodelled error and is why the
  per-detection uncertainty is surfaced rather than hidden.
- Damage grading currently comes from the detector's labels. A dedicated
  pre/post-event change-detection head on multi-temporal satellite imagery is
  the next step, and the `DamageGrade` type is already the interface for it.
- Routing uses great-circle distance with a pessimistic speed, not a road-graph
  shortest path. The road-status data needed for proper routing is already in
  the model (`RoadSegment.status`).
- The rate limiter is per serverless instance, not shared.

## 7. Layout

```
app/        page, layout, POST /api/mission/assess
components/ SectorMap · PriorityQueue · DetectionTable · AgentTrace · MissionDashboard
lib/        types · geo · georef · schema · export · rate-limit · fixtures
lib/agents/ vision · spatial · priority · planner · orchestrator
scripts/    detect.py (edge inference) · generate-sample-mission.ts
tests/      georef · agents · export
data/       sample-mission.json
```
