/**
 * Georeferencing: turning a pixel detection into a ground coordinate.
 *
 * The model is a pinhole camera mounted on a gimbal, imaging flat terrain at a
 * known height below the aircraft:
 *
 *   1. Take the bottom-centre of the bounding box. For an object standing on
 *      the ground that pixel is where the object meets the terrain, which is
 *      the point whose coordinate we actually want.
 *   2. Back-project that pixel through the intrinsics into a unit ray in the
 *      camera frame (x right, y down, z along the optical axis).
 *   3. Rotate the ray by roll, then pitch, then yaw into the local East-North-Up
 *      frame anchored at the UAV's GNSS fix.
 *   4. Intersect the ray with the horizontal ground plane at `altitudeAglM`
 *      below the camera.
 *   5. Convert the resulting east/north offset into latitude and longitude.
 *
 * The flat-terrain assumption is the dominant error source over sloping ground;
 * `estimateUncertainty` reports the error budget so the limitation is visible
 * in the output rather than hidden.
 */

import type {
  CameraIntrinsics,
  CameraOrientation,
  GeoreferencedDetection,
  GeoreferencingAccuracy,
  GroundPoint,
  MissionMetadata,
  RawDetection,
  UavTelemetry,
} from './types';
import {
  haversineMetres,
  mean,
  offsetLatLon,
  percentile,
  round,
  toRadians,
} from './geo';

/** Typical horizontal accuracy of a consumer UAV GNSS fix, metres (1 sigma). */
export const GNSS_SIGMA_M = 1.5;
/** Typical gimbal attitude accuracy, degrees (1 sigma). */
export const ATTITUDE_SIGMA_DEG = 0.3;
/** Typical barometric/GNSS height accuracy, metres (1 sigma). */
export const ALTITUDE_SIGMA_M = 0.8;
/** Mission requirement on mean positional error, metres. */
export const TARGET_MEAN_ERROR_M = 10;

/** A 3-vector in whichever frame the surrounding code is working in. */
interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function normalise(v: Vec3): Vec3 {
  const length = Math.hypot(v.x, v.y, v.z);
  if (length === 0) return { x: 0, y: 0, z: 0 };
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

/**
 * Back-project a pixel into a unit ray in the camera frame.
 *
 * Camera frame convention: +x right across the image, +y down the image,
 * +z along the optical axis away from the camera.
 */
export function pixelToCameraRay(
  u: number,
  v: number,
  intrinsics: CameraIntrinsics,
): Vec3 {
  return normalise({
    x: (u - intrinsics.cx) / intrinsics.fx,
    y: (v - intrinsics.cy) / intrinsics.fy,
    z: 1,
  });
}

/**
 * Rotate a camera-frame ray into the local East-North-Up frame.
 *
 * Applied in gimbal order: roll about the optical axis, then pitch about the
 * camera's horizontal axis, then yaw about the world vertical.
 *
 * At zero attitude the optical axis points to true north and the image's "down"
 * direction points at the ground, which matches how UAV gimbal telemetry is
 * normally reported.
 */
export function cameraRayToEnu(ray: Vec3, orientation: CameraOrientation): Vec3 {
  const roll = toRadians(orientation.rollDeg);
  const pitch = toRadians(orientation.pitchDeg);
  const yaw = toRadians(orientation.yawDeg);

  // Roll: rotation about the optical axis (camera z).
  const cosRoll = Math.cos(roll);
  const sinRoll = Math.sin(roll);
  const rolled: Vec3 = {
    x: ray.x * cosRoll - ray.y * sinRoll,
    y: ray.x * sinRoll + ray.y * cosRoll,
    z: ray.z,
  };

  // Pitch: rotation about the camera x axis. At -90 deg the optical axis is
  // carried onto the camera's "down" direction, i.e. a nadir view.
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const pitched: Vec3 = {
    x: rolled.x,
    y: rolled.y * cosPitch - rolled.z * sinPitch,
    z: rolled.y * sinPitch + rolled.z * cosPitch,
  };

  // Map the camera axes onto East-North-Up at zero yaw:
  //   camera +x -> East, camera +z -> North, camera +y -> Down.
  const east0 = pitched.x;
  const north0 = pitched.z;
  const up = -pitched.y;

  // Yaw: clockwise from true north about the vertical.
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  return {
    x: east0 * cosYaw + north0 * sinYaw,
    y: -east0 * sinYaw + north0 * cosYaw,
    z: up,
  };
}

/**
 * Propagate the sensor error budget into a 1-sigma horizontal uncertainty.
 *
 * Attitude error dominates at long slant range, which is why a near-nadir view
 * is so much more accurate than an oblique one. Reporting this per detection
 * lets the downstream agents discount low-confidence positions.
 */
export function estimateUncertainty(slantRangeM: number, altitudeAglM: number): number {
  const attitudeError = toRadians(ATTITUDE_SIGMA_DEG) * slantRangeM;
  // A height error scales into the ground plane by the ray's obliquity.
  const obliquity = altitudeAglM > 0 ? slantRangeM / altitudeAglM : 1;
  const altitudeError = ALTITUDE_SIGMA_M * obliquity;
  return round(
    Math.hypot(GNSS_SIGMA_M, attitudeError, altitudeError),
    2,
  );
}

/** Raised when a detection cannot be projected onto the ground plane. */
export class GeoreferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeoreferenceError';
  }
}

/**
 * Project one pixel onto the ground and return its geographic coordinate.
 *
 * @throws {GeoreferenceError} when the ray points at or above the horizon, in
 * which case no ground intersection exists and no position may be claimed.
 */
export function georeferencePixel(
  u: number,
  v: number,
  intrinsics: CameraIntrinsics,
  telemetry: UavTelemetry,
): { ground: GroundPoint; slantRangeM: number } {
  if (telemetry.altitudeAglM <= 0) {
    throw new GeoreferenceError(
      `Altitude above ground must be positive, received ${telemetry.altitudeAglM} m.`,
    );
  }

  const ray = pixelToCameraRay(u, v, intrinsics);
  const enu = cameraRayToEnu(ray, telemetry.orientation);

  // The ray must descend for it to meet the ground.
  if (enu.z >= -1e-9) {
    throw new GeoreferenceError(
      'Ray does not intersect the ground plane: the pixel lies at or above the horizon.',
    );
  }

  // Because `enu` is a unit vector, the scale factor is the slant range.
  const slantRangeM = telemetry.altitudeAglM / -enu.z;
  const eastM = slantRangeM * enu.x;
  const northM = slantRangeM * enu.y;

  const { latitude, longitude } = offsetLatLon(
    telemetry.latitude,
    telemetry.longitude,
    eastM,
    northM,
  );

  return {
    ground: {
      latitude: round(latitude, 7),
      longitude: round(longitude, 7),
      uncertaintyM: estimateUncertainty(slantRangeM, telemetry.altitudeAglM),
    },
    slantRangeM: round(slantRangeM, 2),
  };
}

/**
 * The pixel used to represent a detection on the ground.
 *
 * The bottom-centre of the box is the contact point between an upright object
 * and the terrain. Using the box centre instead would bias every position away
 * from the camera by roughly half the object's apparent height.
 */
export function groundContactPixel(bbox: RawDetection['bbox']): { u: number; v: number } {
  return { u: bbox.x + bbox.width / 2, v: bbox.y + bbox.height };
}

/**
 * Pick the telemetry sample closest in time to a detection.
 *
 * Telemetry is logged at a lower rate than video, so detections are matched to
 * the nearest fix rather than assuming a one-to-one frame mapping.
 *
 * `telemetry` must be sorted by `timestampSec` ascending. That lets the match be
 * a binary search: scanning every sample for every detection is O(D x T), the
 * pipeline's only super-linear step. On a tie the earlier sample wins, as it
 * would in a front-to-back scan.
 */
export function nearestTelemetry(
  telemetry: readonly UavTelemetry[],
  timestampSec: number,
): UavTelemetry | null {
  // Insertion point: the first sample at or after the requested time.
  let lo = 0;
  let hi = telemetry.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((telemetry[mid]?.timestampSec ?? Number.POSITIVE_INFINITY) < timestampSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  // Step back to the first of any run of samples sharing the earlier timestamp.
  let beforeIndex = lo - 1;
  while (
    beforeIndex > 0 &&
    telemetry[beforeIndex - 1]?.timestampSec === telemetry[beforeIndex]?.timestampSec
  ) {
    beforeIndex -= 1;
  }

  const before = telemetry[beforeIndex];
  const after = telemetry[lo];
  if (!before) return after ?? null;
  if (!after) return before;
  return after.timestampSec - timestampSec < timestampSec - before.timestampSec
    ? after
    : before;
}

/**
 * Georeference every detection in a mission.
 *
 * Detections that cannot be projected are dropped rather than given a guessed
 * position: in a disaster response context a confidently wrong coordinate is
 * worse than a missing one.
 */
export function georeferenceDetections(
  detections: readonly RawDetection[],
  mission: MissionMetadata,
): { located: GeoreferencedDetection[]; skipped: Array<{ id: string; reason: string }> } {
  // Sorted once, on a copy, so every lookup below can binary search it.
  const sortedTelemetry = [...mission.telemetry].sort(
    (a, b) => a.timestampSec - b.timestampSec,
  );
  const located: GeoreferencedDetection[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const detection of detections) {
    const telemetry = nearestTelemetry(sortedTelemetry, detection.timestampSec);
    if (!telemetry) {
      skipped.push({ id: detection.id, reason: 'No telemetry available for this mission.' });
      continue;
    }

    const { u, v } = groundContactPixel(detection.bbox);
    try {
      const { ground, slantRangeM } = georeferencePixel(u, v, mission.intrinsics, telemetry);
      located.push({ ...detection, ground, slantRangeM });
    } catch (error) {
      skipped.push({
        id: detection.id,
        reason: error instanceof Error ? error.message : 'Unknown georeferencing failure.',
      });
    }
  }

  return { located, skipped };
}

/** A surveyed position for one detection, used to score the pipeline. */
export interface GroundTruthPoint {
  detectionId: string;
  latitude: number;
  longitude: number;
}

/**
 * Compare estimated positions against surveyed ground truth.
 *
 * Returns `null` when no detection has a matching control point, which keeps
 * the caller from reporting an accuracy figure that rests on no evidence.
 */
export function evaluateGeoreferencingAccuracy(
  located: readonly GeoreferencedDetection[],
  groundTruth: readonly GroundTruthPoint[],
  targetMeanErrorM: number = TARGET_MEAN_ERROR_M,
): GeoreferencingAccuracy | null {
  const truthById = new Map(groundTruth.map((point) => [point.detectionId, point]));
  const errors: number[] = [];

  for (const detection of located) {
    const truth = truthById.get(detection.id);
    if (!truth) continue;
    errors.push(
      haversineMetres(
        detection.ground.latitude,
        detection.ground.longitude,
        truth.latitude,
        truth.longitude,
      ),
    );
  }

  if (errors.length === 0) return null;

  const meanError = mean(errors);
  return {
    samples: errors.length,
    meanPositionalErrorM: round(meanError, 2),
    medianPositionalErrorM: round(percentile(errors, 0.5), 2),
    p90PositionalErrorM: round(percentile(errors, 0.9), 2),
    maxPositionalErrorM: round(Math.max(...errors), 2),
    meetsTargetMeanError: meanError <= targetMeanErrorM,
    targetMeanErrorM,
  };
}
