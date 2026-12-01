import { describe, expect, it } from 'vitest';
import {
  GeoreferenceError,
  TARGET_MEAN_ERROR_M,
  cameraRayToEnu,
  estimateUncertainty,
  evaluateGeoreferencingAccuracy,
  georeferenceDetections,
  georeferencePixel,
  groundContactPixel,
  nearestTelemetry,
  pixelToCameraRay,
} from '@/lib/georef';
import { haversineMetres } from '@/lib/geo';
import { loadSampleMission } from '@/lib/fixtures';
import type { CameraIntrinsics, UavTelemetry } from '@/lib/types';

const INTRINSICS: CameraIntrinsics = {
  fx: 1480,
  fy: 1480,
  cx: 960,
  cy: 540,
  imageWidth: 1920,
  imageHeight: 1080,
};

/** A UAV hovering at 100 m with the camera pointed straight down. */
const NADIR: UavTelemetry = {
  frameIndex: 0,
  timestampSec: 0,
  latitude: 13,
  longitude: 80,
  altitudeAglM: 100,
  orientation: { yawDeg: 0, pitchDeg: -90, rollDeg: 0 },
};

describe('pixelToCameraRay', () => {
  it('maps the principal point to the optical axis', () => {
    const ray = pixelToCameraRay(INTRINSICS.cx, INTRINSICS.cy, INTRINSICS);
    expect(ray.x).toBeCloseTo(0, 10);
    expect(ray.y).toBeCloseTo(0, 10);
    expect(ray.z).toBeCloseTo(1, 10);
  });

  it('returns a unit vector for an off-axis pixel', () => {
    const ray = pixelToCameraRay(1700, 200, INTRINSICS);
    expect(Math.hypot(ray.x, ray.y, ray.z)).toBeCloseTo(1, 10);
  });
});

describe('cameraRayToEnu', () => {
  it('points the optical axis north at zero attitude', () => {
    const enu = cameraRayToEnu({ x: 0, y: 0, z: 1 }, { yawDeg: 0, pitchDeg: 0, rollDeg: 0 });
    expect(enu.x).toBeCloseTo(0, 10); // east
    expect(enu.y).toBeCloseTo(1, 10); // north
    expect(enu.z).toBeCloseTo(0, 10); // up
  });

  it('points the optical axis east at 90 degrees of yaw', () => {
    const enu = cameraRayToEnu({ x: 0, y: 0, z: 1 }, { yawDeg: 90, pitchDeg: 0, rollDeg: 0 });
    expect(enu.x).toBeCloseTo(1, 10);
    expect(enu.y).toBeCloseTo(0, 10);
  });

  it('points the optical axis straight down at -90 degrees of pitch', () => {
    const enu = cameraRayToEnu({ x: 0, y: 0, z: 1 }, { yawDeg: 0, pitchDeg: -90, rollDeg: 0 });
    expect(enu.z).toBeCloseTo(-1, 10);
  });
});

describe('georeferencePixel', () => {
  it('places the principal point of a nadir view directly beneath the UAV', () => {
    const { ground, slantRangeM } = georeferencePixel(
      INTRINSICS.cx,
      INTRINSICS.cy,
      INTRINSICS,
      NADIR,
    );
    expect(haversineMetres(ground.latitude, ground.longitude, NADIR.latitude, NADIR.longitude))
      .toBeLessThan(0.05);
    expect(slantRangeM).toBeCloseTo(100, 1);
  });

  it('offsets east when the pixel is right of centre in a nadir view', () => {
    // A nadir camera at zero yaw images north-up, so image +x is east.
    const { ground } = georeferencePixel(INTRINSICS.cx + 148, INTRINSICS.cy, INTRINSICS, NADIR);
    expect(ground.longitude).toBeGreaterThan(NADIR.longitude);
    expect(ground.latitude).toBeCloseTo(NADIR.latitude, 6);
    // 148 px at fx 1480 is 0.1 rad of tangent, so 10 m on the ground at 100 m.
    const offset = haversineMetres(
      NADIR.latitude,
      NADIR.longitude,
      ground.latitude,
      ground.longitude,
    );
    expect(offset).toBeGreaterThan(9.5);
    expect(offset).toBeLessThan(10.5);
  });

  it('rejects a ray that cannot reach the ground', () => {
    const horizon: UavTelemetry = {
      ...NADIR,
      orientation: { yawDeg: 0, pitchDeg: 20, rollDeg: 0 },
    };
    expect(() => georeferencePixel(INTRINSICS.cx, INTRINSICS.cy, INTRINSICS, horizon)).toThrow(
      GeoreferenceError,
    );
  });

  it('rejects a non-positive altitude rather than returning a position', () => {
    const grounded: UavTelemetry = { ...NADIR, altitudeAglM: 0 };
    expect(() => georeferencePixel(INTRINSICS.cx, INTRINSICS.cy, INTRINSICS, grounded)).toThrow(
      GeoreferenceError,
    );
  });
});

describe('groundContactPixel', () => {
  it('uses the bottom centre of the box, not its centre', () => {
    const { u, v } = groundContactPixel({ x: 100, y: 200, width: 40, height: 60 });
    expect(u).toBe(120);
    expect(v).toBe(260);
  });
});

describe('nearestTelemetry', () => {
  const samples: UavTelemetry[] = [
    { ...NADIR, timestampSec: 0 },
    { ...NADIR, timestampSec: 5 },
    { ...NADIR, timestampSec: 10 },
  ];

  it('picks the closest sample in time', () => {
    expect(nearestTelemetry(samples, 6)?.timestampSec).toBe(5);
    expect(nearestTelemetry(samples, 9.9)?.timestampSec).toBe(10);
  });

  it('returns null when there is no telemetry at all', () => {
    expect(nearestTelemetry([], 3)).toBeNull();
  });

  it('returns the sample itself on an exact timestamp match', () => {
    expect(nearestTelemetry(samples, 5)).toBe(samples[1]);
  });

  it('resolves a midpoint between two samples to the earlier one, deterministically', () => {
    expect(nearestTelemetry(samples, 2.5)).toBe(samples[0]);
    expect(nearestTelemetry(samples, 7.5)).toBe(samples[1]);
  });
});

describe('estimateUncertainty', () => {
  it('grows with slant range, because attitude error dominates at distance', () => {
    const near = estimateUncertainty(100, 100);
    const far = estimateUncertainty(600, 100);
    expect(far).toBeGreaterThan(near);
  });

  it('never reports better accuracy than the GNSS fix allows', () => {
    expect(estimateUncertainty(1, 100)).toBeGreaterThanOrEqual(1.5);
  });
});

describe('georeferencing accuracy on the sample mission', () => {
  const mission = loadSampleMission();
  const { located, skipped } = georeferenceDetections(mission.detections, mission.mission);

  it('locates every detection in the fixture', () => {
    expect(located).toHaveLength(mission.detections.length);
    expect(skipped).toHaveLength(0);
  });

  it('meets the 10 m mean positional error requirement', () => {
    const accuracy = evaluateGeoreferencingAccuracy(located, mission.groundTruth ?? []);
    expect(accuracy).not.toBeNull();
    expect(accuracy!.samples).toBeGreaterThan(20);
    expect(accuracy!.meanPositionalErrorM).toBeLessThanOrEqual(TARGET_MEAN_ERROR_M);
    expect(accuracy!.meetsTargetMeanError).toBe(true);
  });

  it('reports ordered percentile statistics', () => {
    const accuracy = evaluateGeoreferencingAccuracy(located, mission.groundTruth ?? []);
    expect(accuracy!.medianPositionalErrorM).toBeLessThanOrEqual(accuracy!.p90PositionalErrorM);
    expect(accuracy!.p90PositionalErrorM).toBeLessThanOrEqual(accuracy!.maxPositionalErrorM);
  });

  it('returns null rather than a fabricated figure when there is no ground truth', () => {
    expect(evaluateGeoreferencingAccuracy(located, [])).toBeNull();
  });
});
