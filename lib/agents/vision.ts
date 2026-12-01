/**
 * Vision agent.
 *
 * Turns a flat list of georeferenced detections into one damage observation per
 * sector: what was seen, how badly structures are damaged, and how much the
 * detector should be trusted.
 *
 * This agent deliberately does no prioritisation. Keeping interpretation and
 * judgement in separate agents is what makes the final ranking auditable.
 */

import type {
  DamageGrade,
  DamageObservation,
  GeoreferencedDetection,
  Sector,
} from '../types';
import { clamp, haversineMetres, round } from '../geo';

/** Damage grades mapped onto a continuous severity scale in [0, 1]. */
export const DAMAGE_SEVERITY: Record<DamageGrade, number> = {
  none: 0,
  minor: 0.25,
  moderate: 0.5,
  severe: 0.8,
  destroyed: 1,
};

const GRADE_ORDER: DamageGrade[] = ['none', 'minor', 'moderate', 'severe', 'destroyed'];

/** Return whichever of two grades is worse. */
export function worseGrade(a: DamageGrade, b: DamageGrade): DamageGrade {
  return GRADE_ORDER.indexOf(a) >= GRADE_ORDER.indexOf(b) ? a : b;
}

/**
 * Assign a detection to a sector by proximity to the sector centroid.
 *
 * A detection outside every sector's radius is left unassigned rather than
 * forced into the nearest one, so that imagery captured outside the planned
 * survey area does not silently inflate a sector's counts.
 */
export function assignSector(
  detection: GeoreferencedDetection,
  sectors: readonly Sector[],
): Sector | null {
  let best: Sector | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const sector of sectors) {
    const distance = haversineMetres(
      detection.ground.latitude,
      detection.ground.longitude,
      sector.latitude,
      sector.longitude,
    );
    if (distance <= sector.radiusM && distance < bestDistance) {
      bestDistance = distance;
      best = sector;
    }
  }

  return best;
}

/**
 * Group detections by the sector that contains them, in one pass.
 *
 * Sector assignment costs a haversine per detection per sector, so it is
 * computed once here and the result shared by every consumer rather than
 * recomputed wherever a sector filter is needed.
 *
 * Each detection is attributed to exactly one sector: the nearest one whose
 * radius contains it. A detection inside two overlapping sectors therefore
 * goes to the nearer one, so per-sector counts never double-count it.
 */
export function indexDetectionsBySector(
  detections: readonly GeoreferencedDetection[],
  sectors: readonly Sector[],
): Map<string, GeoreferencedDetection[]> {
  const bySector = new Map<string, GeoreferencedDetection[]>();
  for (const sector of sectors) {
    bySector.set(sector.id, []);
  }

  for (const detection of detections) {
    const sector = assignSector(detection, sectors);
    if (!sector) continue;
    bySector.get(sector.id)?.push(detection);
  }

  return bySector;
}

/**
 * Group detections by sector and summarise what the imagery shows.
 *
 * Sectors with no detections still get an observation, because "nothing was
 * seen here" is itself information the priority agent needs.
 */
export function runVisionAgent(
  detections: readonly GeoreferencedDetection[],
  sectors: readonly Sector[],
): DamageObservation[] {
  const bySector = indexDetectionsBySector(detections, sectors);

  return sectors.map((sector) => {
    const inSector = bySector.get(sector.id) ?? [];

    // Accumulate tallies, confidence, and structural severity in one pass
    // because this runs per sector across every detection.
    const counts: Record<GeoreferencedDetection['objectClass'], number> = {
      person: 0,
      vehicle: 0,
      building: 0,
      boat: 0,
      road_blockage: 0,
    };
    let confidenceSum = 0;
    let severitySum = 0;
    let structureCount = 0;
    let worstDamageGrade: DamageGrade = 'none';

    for (const d of inSector) {
      counts[d.objectClass] += 1;
      confidenceSum += d.confidence;

      if (d.objectClass === 'building' || d.objectClass === 'road_blockage') {
        const grade = d.damageGrade ?? 'none';
        severitySum += DAMAGE_SEVERITY[grade];
        structureCount += 1;
        worstDamageGrade = worseGrade(worstDamageGrade, grade);
      }
    }

    const peopleDetected = counts.person;
    const buildingsDetected = counts.building;
    const structuralDamageIndex = round(structureCount ? severitySum / structureCount : 0, 3);
    const meanConfidence = round(inSector.length ? confidenceSum / inSector.length : 0, 3);

    return {
      sectorId: sector.id,
      peopleDetected,
      vehiclesDetected: counts.vehicle,
      buildingsDetected,
      boatsDetected: counts.boat,
      blockagesDetected: counts.road_blockage,
      worstDamageGrade,
      structuralDamageIndex,
      meanConfidence,
      rationale: buildObservationRationale(
        sector,
        inSector.length,
        peopleDetected,
        buildingsDetected,
        worstDamageGrade,
        meanConfidence,
      ),
    } satisfies DamageObservation;
  });
}

function buildObservationRationale(
  sector: Sector,
  totalDetections: number,
  peopleDetected: number,
  buildingsDetected: number,
  worstDamageGrade: DamageGrade,
  meanConfidence: number,
): string {
  if (totalDetections === 0) {
    return `No objects were detected in ${sector.name}; the sector may be outside the surveyed flight path and should be re-flown before it is ruled out.`;
  }

  const parts = [
    `${totalDetections} object${totalDetections === 1 ? '' : 's'} detected in ${sector.name}`,
    `${peopleDetected} person detection${peopleDetected === 1 ? '' : 's'}`,
    `${buildingsDetected} building${buildingsDetected === 1 ? '' : 's'} observed`,
    `worst structural damage graded "${worstDamageGrade}"`,
  ];

  const trust =
    meanConfidence >= 0.7
      ? 'Detector confidence is high, so these counts can be acted on directly.'
      : 'Detector confidence is moderate, so counts should be confirmed by the responding team on arrival.';

  return `${parts.join('; ')}. ${trust}`;
}

/** Confidence below which a sector's counts are flagged for human review. */
export const LOW_CONFIDENCE_THRESHOLD = 0.5;

/** Sector ids whose detections are too weak to act on without verification. */
export function lowConfidenceSectors(
  observations: readonly DamageObservation[],
): string[] {
  return observations
    .filter(
      (observation) =>
        observation.meanConfidence > 0 &&
        observation.meanConfidence < LOW_CONFIDENCE_THRESHOLD,
    )
    .map((observation) => observation.sectorId);
}

/** Normalised life-exposure signal in [0, 1] used by the priority agent. */
export function lifeExposureSignal(observation: DamageObservation): number {
  // Ten or more people visible in a single sector saturates the signal; past
  // that point the response is capacity-bound rather than information-bound.
  return clamp(observation.peopleDetected / 10, 0, 1);
}
