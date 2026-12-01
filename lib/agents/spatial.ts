/**
 * Spatial reasoning agent.
 *
 * Answers the access question for each sector: what help is nearby, which
 * roads serving it are usable, and whether it has been cut off entirely.
 *
 * Accessibility is reported as a score in [0, 1] rather than a boolean so that
 * the priority agent can weigh "hard to reach" against "badly damaged" instead
 * of treating reachability as a gate.
 */

import type {
  CriticalFacility,
  GeospatialContext,
  RoadSegment,
  Sector,
  SectorAssessment,
} from '../types';
import { clamp, haversineMetres, round } from '../geo';

/** How usable each road status makes a route, in [0, 1]. */
export const ROAD_STATUS_WEIGHT: Record<RoadSegment['status'], number> = {
  open: 1,
  partially_flooded: 0.4,
  impassable: 0,
};

/**
 * A road serves a sector when any of its vertices falls within this multiple of
 * the sector radius. The margin accounts for roads that skirt a sector's edge
 * while still being the route used to reach it.
 */
export const ROAD_SERVICE_RADIUS_FACTOR = 1.5;

/** Find the nearest facility of a given kind, or null if there is none. */
export function nearestFacility(
  sector: Sector,
  facilities: readonly CriticalFacility[],
  kind: CriticalFacility['kind'],
): { facilityId: string; name: string; distanceKm: number } | null {
  let best: CriticalFacility | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const facility of facilities) {
    if (facility.kind !== kind) continue;
    const distance = haversineMetres(
      sector.latitude,
      sector.longitude,
      facility.latitude,
      facility.longitude,
    );
    if (distance < bestDistance) {
      bestDistance = distance;
      best = facility;
    }
  }

  if (!best) return null;
  // Reuse the winner's distance rather than recomputing it; this matches
  // haversineKm, which rounds the same metre value to three decimals.
  return {
    facilityId: best.id,
    name: best.name,
    distanceKm: round(bestDistance / 1000, 3),
  };
}

/** Road segments that pass close enough to a sector to serve it. */
export function roadsServingSector(
  sector: Sector,
  roads: readonly RoadSegment[],
): RoadSegment[] {
  const serviceRadiusM = sector.radiusM * ROAD_SERVICE_RADIUS_FACTOR;
  return roads.filter((road) =>
    road.path.some(([lon, lat]) =>
      haversineMetres(sector.latitude, sector.longitude, lat, lon) <= serviceRadiusM,
    ),
  );
}

/**
 * Accessibility of a sector given the roads that serve it.
 *
 * The best available route sets the score, because a responder only needs one
 * usable way in. A sector with no mapped road scores 0.2 rather than 0: it is
 * hard to reach, but absence of mapping is not proof of inaccessibility.
 */
export function accessibilityScore(serving: readonly RoadSegment[]): number {
  if (serving.length === 0) return 0.2;
  const best = Math.max(...serving.map((road) => ROAD_STATUS_WEIGHT[road.status]));
  return round(clamp(best, 0, 1), 3);
}

/** Build the access picture for every sector in the mission area. */
export function runSpatialAgent(context: GeospatialContext): SectorAssessment[] {
  return context.sectors.map((sector) => {
    const serving = roadsServingSector(sector, context.roads);
    const blockedRoutes = serving
      .filter((road) => road.status !== 'open')
      .map((road) => road.name);
    const score = accessibilityScore(serving);
    const isolated = serving.length > 0 && serving.every((road) => road.status === 'impassable');

    const nearestHospital = nearestFacility(sector, context.facilities, 'hospital');
    const nearestShelter = nearestFacility(sector, context.facilities, 'shelter');

    return {
      sectorId: sector.id,
      nearestHospital,
      nearestShelter,
      accessibilityScore: score,
      blockedRoutes,
      isolated,
      rationale: buildAccessRationale(sector, serving.length, blockedRoutes, isolated, nearestHospital),
    } satisfies SectorAssessment;
  });
}

function buildAccessRationale(
  sector: Sector,
  servingCount: number,
  blockedRoutes: readonly string[],
  isolated: boolean,
  nearestHospital: SectorAssessment['nearestHospital'],
): string {
  const hospital = nearestHospital
    ? `Nearest hospital is ${nearestHospital.name} at ${nearestHospital.distanceKm} km.`
    : 'No hospital is mapped within the mission area, so casualties must be evacuated out of sector.';

  if (servingCount === 0) {
    return `No mapped road serves ${sector.name}; approach route is unknown and should be scouted by air first. ${hospital}`;
  }

  if (isolated) {
    return `All ${servingCount} road${servingCount === 1 ? '' : 's'} serving ${sector.name} are impassable, so the sector is cut off and needs boat or air access. ${hospital}`;
  }

  if (blockedRoutes.length > 0) {
    return `${blockedRoutes.length} of ${servingCount} routes into ${sector.name} are degraded (${blockedRoutes.join(', ')}), so ground access is slower than normal. ${hospital}`;
  }

  return `All ${servingCount} mapped route${servingCount === 1 ? '' : 's'} into ${sector.name} are open, so ground access is unobstructed. ${hospital}`;
}
