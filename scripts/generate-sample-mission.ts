/**
 * Generates the sample mission fixture used by the demo and the accuracy tests.
 *
 * The fixture is built from the ground up rather than invented: a set of
 * surveyed ground-truth objects is projected *into* the camera to produce the
 * pixel detections, using an independent implementation of the inverse camera
 * model. The telemetry recorded alongside them is then perturbed by realistic
 * GNSS and attitude noise.
 *
 * That means the reported positional error is a genuine measurement of the
 * georeferencing pipeline against sensor noise, not a number chosen to look
 * good. It also cross-checks `lib/georef.ts`: if the forward and inverse models
 * disagree, the accuracy test fails loudly.
 *
 * Run with:  npm run generate:fixture
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type {
  CameraIntrinsics,
  GeospatialContext,
  ObjectClass,
  RawDetection,
  UavTelemetry,
} from '../lib/types';
import { METRES_PER_DEG_LAT, toRadians } from '../lib/geo';
import type { GroundTruthPoint } from '../lib/georef';

/* ------------------------------------------------------------------ */
/* Deterministic pseudo-random noise                                   */
/* ------------------------------------------------------------------ */

/** Mulberry32: a small, fast, seeded PRNG so the fixture is reproducible. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng(20_261_201);

/** Approximately normal noise with the given standard deviation. */
function gaussian(sigma: number): number {
  // Box-Muller, with the second variate discarded for simplicity.
  const u1 = Math.max(rng(), Number.EPSILON);
  const u2 = rng();
  return sigma * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/* ------------------------------------------------------------------ */
/* Inverse camera model                                                */
/* ------------------------------------------------------------------ */

const INTRINSICS: CameraIntrinsics = {
  // 1920x1080 sensor with a ~24 mm equivalent lens, typical of a survey UAV.
  fx: 1480,
  fy: 1480,
  cx: 960,
  cy: 540,
  imageWidth: 1920,
  imageHeight: 1080,
};

/**
 * Project a ground point into pixel coordinates.
 *
 * Exact inverse of the rotation chain in `lib/georef.ts`: undo yaw, undo pitch,
 * undo roll, then apply the intrinsics.
 */
function worldToPixel(
  target: { latitude: number; longitude: number },
  telemetry: UavTelemetry,
): { u: number; v: number } | null {
  const metresPerDegLon = METRES_PER_DEG_LAT * Math.cos(toRadians(telemetry.latitude));
  const east = (target.longitude - telemetry.longitude) * metresPerDegLon;
  const north = (target.latitude - telemetry.latitude) * METRES_PER_DEG_LAT;
  const up = -telemetry.altitudeAglM;

  const yaw = toRadians(telemetry.orientation.yawDeg);
  const pitch = toRadians(telemetry.orientation.pitchDeg);
  const roll = toRadians(telemetry.orientation.rollDeg);

  // Undo yaw.
  const east0 = east * Math.cos(yaw) - north * Math.sin(yaw);
  const north0 = east * Math.sin(yaw) + north * Math.cos(yaw);

  // Back into the pitched camera frame.
  const px = east0;
  const py = -up;
  const pz = north0;

  // Undo pitch.
  const rx = px;
  const ry = py * Math.cos(pitch) + pz * Math.sin(pitch);
  const rz = -py * Math.sin(pitch) + pz * Math.cos(pitch);

  // Undo roll.
  const cx = rx * Math.cos(roll) + ry * Math.sin(roll);
  const cy = -rx * Math.sin(roll) + ry * Math.cos(roll);
  const cz = rz;

  // Behind the camera: not visible.
  if (cz <= 0.001) return null;

  const u = INTRINSICS.cx + (INTRINSICS.fx * cx) / cz;
  const v = INTRINSICS.cy + (INTRINSICS.fy * cy) / cz;

  if (u < 0 || u > INTRINSICS.imageWidth || v < 0 || v > INTRINSICS.imageHeight) {
    return null;
  }
  return { u, v };
}

/* ------------------------------------------------------------------ */
/* Scenario: post-cyclone flooding, south Chennai                      */
/* ------------------------------------------------------------------ */

const CONTEXT: GeospatialContext = {
  sectors: [
    { id: 'S1', name: 'Velachery Lake Edge', latitude: 12.9784, longitude: 80.2194, population: 4200, radiusM: 400 },
    { id: 'S2', name: 'Perungudi Marsh Colony', latitude: 12.9661, longitude: 80.2436, population: 3100, radiusM: 400 },
    { id: 'S3', name: 'Pallikaranai North', latitude: 12.9512, longitude: 80.2187, population: 5600, radiusM: 450 },
    { id: 'S4', name: 'Taramani Link Quarter', latitude: 12.9869, longitude: 80.2435, population: 1800, radiusM: 350 },
    { id: 'S5', name: 'Madipakkam Ridge', latitude: 12.9603, longitude: 80.1981, population: 2400, radiusM: 400 },
  ],
  facilities: [
    { id: 'H1', name: 'Velachery Government Hospital', kind: 'hospital', latitude: 12.9818, longitude: 80.2157, capacity: 220 },
    { id: 'H2', name: 'Pallikaranai Health Centre', kind: 'hospital', latitude: 12.9449, longitude: 80.2096, capacity: 90 },
    { id: 'SH1', name: 'Taramani Community Shelter', kind: 'shelter', latitude: 12.9881, longitude: 80.2401, capacity: 600 },
    { id: 'SH2', name: 'Madipakkam School Shelter', kind: 'shelter', latitude: 12.9627, longitude: 80.1958, capacity: 450 },
    { id: 'F1', name: 'Perungudi Fire Station', kind: 'fire_station', latitude: 12.9702, longitude: 80.2461 },
    { id: 'D1', name: 'Velachery Relief Depot', kind: 'depot', latitude: 12.9801, longitude: 80.2242 },
  ],
  roads: [
    {
      id: 'R1',
      name: '100 Feet Bypass Road',
      status: 'partially_flooded',
      path: [
        [80.2168, 12.9821],
        [80.2191, 12.9786],
        [80.2213, 12.9742],
      ],
    },
    {
      id: 'R2',
      name: 'Velachery Tambaram Main Road',
      status: 'open',
      path: [
        [80.2144, 12.9798],
        [80.2176, 12.9769],
        [80.2202, 12.9738],
      ],
    },
    {
      id: 'R3',
      name: 'Perungudi Marsh Approach',
      status: 'impassable',
      path: [
        [80.2418, 12.9678],
        [80.2441, 12.9659],
        [80.2462, 12.9641],
      ],
    },
    {
      id: 'R4',
      name: 'Pallikaranai Radial Road',
      status: 'partially_flooded',
      path: [
        [80.2159, 12.9534],
        [80.2184, 12.9509],
        [80.2211, 12.9487],
      ],
    },
    {
      id: 'R5',
      name: 'Taramani Link Road',
      status: 'open',
      path: [
        [80.2411, 12.9884],
        [80.2437, 12.9866],
        [80.2459, 12.9848],
      ],
    },
    {
      id: 'R6',
      name: 'Madipakkam Ridge Road',
      status: 'open',
      path: [
        [80.1962, 12.9621],
        [80.1983, 12.9601],
        [80.2005, 12.9582],
      ],
    },
  ],
  resources: [
    { id: 'BOAT-01', kind: 'rescue_boat', capacity: 8, latitude: 12.9702, longitude: 80.2461, available: true },
    { id: 'BOAT-02', kind: 'rescue_boat', capacity: 8, latitude: 12.9801, longitude: 80.2242, available: true },
    { id: 'MED-01', kind: 'medical_team', capacity: 25, latitude: 12.9818, longitude: 80.2157, available: true },
    { id: 'MED-02', kind: 'medical_team', capacity: 25, latitude: 12.9449, longitude: 80.2096, available: true },
    { id: 'HVY-01', kind: 'heavy_rescue', capacity: 12, latitude: 12.9702, longitude: 80.2461, available: true },
    { id: 'SUP-01', kind: 'supply_truck', capacity: 200, latitude: 12.9801, longitude: 80.2242, available: true },
    { id: 'SUP-02', kind: 'supply_truck', capacity: 200, latitude: 12.9627, longitude: 80.1958, available: false },
    { id: 'UAV-02', kind: 'drone', capacity: 0, latitude: 12.9801, longitude: 80.2242, available: true },
  ],
};

/** A surveyed object placed on the ground before the flight. */
interface TruthObject {
  id: string;
  objectClass: ObjectClass;
  latitude: number;
  longitude: number;
  damageGrade?: RawDetection['damageGrade'];
  /** Approximate real-world size, metres, used to size the bounding box. */
  sizeM: number;
}

/** Scatter n objects around a centre, deterministically. */
function scatter(
  prefix: string,
  objectClass: ObjectClass,
  centre: { latitude: number; longitude: number },
  count: number,
  spreadM: number,
  sizeM: number,
  grades?: Array<RawDetection['damageGrade']>,
): TruthObject[] {
  const metresPerDegLon = METRES_PER_DEG_LAT * Math.cos(toRadians(centre.latitude));
  return Array.from({ length: count }, (_, index) => {
    const east = (rng() - 0.5) * 2 * spreadM;
    const north = (rng() - 0.5) * 2 * spreadM;
    return {
      id: `${prefix}-${String(index + 1).padStart(2, '0')}`,
      objectClass,
      latitude: centre.latitude + north / METRES_PER_DEG_LAT,
      longitude: centre.longitude + east / metresPerDegLon,
      sizeM,
      damageGrade: grades?.[index % grades.length],
    };
  });
}

function buildTruth(): TruthObject[] {
  const [s1, s2, s3, s4, s5] = CONTEXT.sectors;
  if (!s1 || !s2 || !s3 || !s4 || !s5) throw new Error('Sector fixture is incomplete.');

  return [
    // S1: moderate flooding, people on rooftops.
    ...scatter('S1P', 'person', s1, 6, 90, 0.7),
    ...scatter('S1B', 'building', s1, 5, 90, 12, ['moderate', 'severe', 'moderate', 'minor', 'severe']),
    ...scatter('S1V', 'vehicle', s1, 3, 90, 4),

    // S2: worst hit, cut off, many people.
    ...scatter('S2P', 'person', s2, 9, 90, 0.7),
    ...scatter('S2B', 'building', s2, 6, 90, 12, ['severe', 'destroyed', 'severe', 'destroyed', 'moderate', 'severe']),
    ...scatter('S2K', 'road_blockage', s2, 2, 90, 6, ['severe', 'moderate']),
    ...scatter('S2O', 'boat', s2, 2, 90, 5),

    // S3: dense, lightly damaged, degraded access.
    ...scatter('S3P', 'person', s3, 3, 90, 0.7),
    ...scatter('S3B', 'building', s3, 7, 90, 12, ['minor', 'minor', 'moderate', 'none', 'minor', 'moderate', 'minor']),
    ...scatter('S3V', 'vehicle', s3, 4, 90, 4),

    // S4: small, open roads, limited damage.
    ...scatter('S4P', 'person', s4, 1, 90, 0.7),
    ...scatter('S4B', 'building', s4, 3, 90, 12, ['none', 'minor', 'none']),

    // S5: on higher ground, essentially unaffected.
    ...scatter('S5B', 'building', s5, 3, 90, 12, ['none', 'none', 'minor']),
    ...scatter('S5V', 'vehicle', s5, 2, 90, 4),
  ];
}

/** One UAV pass per sector: a hover-and-survey at near-nadir attitude. */
function buildFlightPlan(): Array<{ sectorIndex: number; telemetry: UavTelemetry }> {
  return CONTEXT.sectors.map((sector, index) => ({
    sectorIndex: index,
    telemetry: {
      frameIndex: index * 150,
      timestampSec: index * 5,
      latitude: sector.latitude,
      longitude: sector.longitude,
      altitudeAglM: 220,
      orientation: {
        // A slight off-nadir tilt and yaw, as a real survey pass would fly.
        yawDeg: 15 + index * 35,
        pitchDeg: -82 - (index % 3),
        rollDeg: index % 2 === 0 ? 0.6 : -0.9,
      },
    },
  }));
}

function main(): void {
  const truth = buildTruth();
  const plan = buildFlightPlan();

  const detections: RawDetection[] = [];
  const groundTruth: GroundTruthPoint[] = [];
  const telemetry: UavTelemetry[] = [];

  for (const { telemetry: trueState } of plan) {
    // The logged telemetry is the true state plus realistic sensor noise. The
    // pipeline only ever sees this noisy version.
    const logged: UavTelemetry = {
      ...trueState,
      latitude: trueState.latitude + gaussian(1.5) / METRES_PER_DEG_LAT,
      longitude:
        trueState.longitude +
        gaussian(1.5) / (METRES_PER_DEG_LAT * Math.cos(toRadians(trueState.latitude))),
      altitudeAglM: trueState.altitudeAglM + gaussian(0.8),
      orientation: {
        yawDeg: trueState.orientation.yawDeg + gaussian(0.3),
        pitchDeg: trueState.orientation.pitchDeg + gaussian(0.3),
        rollDeg: trueState.orientation.rollDeg + gaussian(0.3),
      },
    };
    telemetry.push(logged);

    for (const object of truth) {
      // Pixels are produced from the TRUE state: this is what the camera saw.
      const pixel = worldToPixel(object, trueState);
      if (!pixel) continue;
      if (detections.some((d) => d.id === object.id)) continue; // First pass wins.

      // Size the box from the object's real extent and its range.
      const scale = INTRINSICS.fx / Math.max(trueState.altitudeAglM, 1);
      const height = Math.max(12, object.sizeM * scale * 0.5);
      const width = Math.max(10, object.sizeM * scale * 0.45);

      detections.push({
        id: object.id,
        frameIndex: trueState.frameIndex,
        timestampSec: trueState.timestampSec,
        objectClass: object.objectClass,
        confidence: Number((0.62 + rng() * 0.35).toFixed(3)),
        bbox: {
          x: Number((pixel.u - width / 2).toFixed(1)),
          y: Number((pixel.v - height).toFixed(1)),
          width: Number(width.toFixed(1)),
          height: Number(height.toFixed(1)),
        },
        ...(object.damageGrade ? { damageGrade: object.damageGrade } : {}),
      });

      groundTruth.push({
        detectionId: object.id,
        latitude: object.latitude,
        longitude: object.longitude,
      });
    }
  }

  const fixture = {
    mission: {
      missionId: 'AEGIS-CHN-2026-114',
      capturedAt: '2026-12-01T05:40:00.000Z',
      area: 'South Chennai flood basin',
      disasterType: 'flood' as const,
      intrinsics: INTRINSICS,
      telemetry,
    },
    detections,
    context: CONTEXT,
    groundTruth,
  };

  const outDir = path.resolve(__dirname, '..', 'data');
  mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'sample-mission.json');
  writeFileSync(outPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');

  process.stdout.write(
    `Wrote ${detections.length} detections and ${groundTruth.length} control points to ${outPath}\n`,
  );
}

main();
