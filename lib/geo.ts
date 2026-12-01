/**
 * Small geodesy helpers shared by the georeferencing and spatial-reasoning
 * stages. Everything here is a pure function on plain numbers so it can be
 * unit-tested without any fixtures.
 */

/** Mean Earth radius used by the haversine formula, metres (WGS-84 mean). */
export const EARTH_RADIUS_M = 6_371_008.8;

/** Metres per degree of latitude. Constant to within ~1% over the globe. */
export const METRES_PER_DEG_LAT = 111_320;

export const toRadians = (deg: number): number => (deg * Math.PI) / 180;
export const toDegrees = (rad: number): number => (rad * 180) / Math.PI;

/**
 * Great-circle distance between two WGS-84 points, in metres.
 *
 * Haversine is accurate to better than 0.5% at the city scales this system
 * reasons about, and it is numerically well behaved for the very short
 * distances between a UAV and its detections.
 */
export function haversineMetres(
  latA: number,
  lonA: number,
  latB: number,
  lonB: number,
): number {
  const dLat = toRadians(latB - latA);
  const dLon = toRadians(lonB - lonA);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(latA)) * Math.cos(toRadians(latB)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Great-circle distance in kilometres, rounded to three decimals. */
export function haversineKm(
  latA: number,
  lonA: number,
  latB: number,
  lonB: number,
): number {
  return round(haversineMetres(latA, lonA, latB, lonB) / 1000, 3);
}

/**
 * Offset a geographic point by a local east/north displacement in metres.
 *
 * Uses the equirectangular approximation, which is exact enough for the
 * sub-kilometre offsets produced by UAV georeferencing and avoids the extra
 * cost of a full geodesic solution on every detection.
 */
export function offsetLatLon(
  latitude: number,
  longitude: number,
  eastM: number,
  northM: number,
): { latitude: number; longitude: number } {
  const metresPerDegLon = METRES_PER_DEG_LAT * Math.cos(toRadians(latitude));
  return {
    latitude: latitude + northM / METRES_PER_DEG_LAT,
    // Guard against the degenerate case at the poles.
    longitude:
      Math.abs(metresPerDegLon) < 1e-6 ? longitude : longitude + eastM / metresPerDegLon,
  };
}

/** Round to a fixed number of decimal places without floating-point drift. */
export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Clamp a value into an inclusive range. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Arithmetic mean, or 0 for an empty list. */
export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

/**
 * Linear-interpolated percentile of a numeric list.
 *
 * @param values  Unsorted sample values.
 * @param p       Percentile in [0, 1].
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = clamp(p, 0, 1) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const low = sorted[lower] ?? 0;
  const high = sorted[upper] ?? low;
  if (lower === upper) return low;
  return low + (high - low) * (position - lower);
}
