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
import { clamp, haversineMetres, mean, round } from '../geo';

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
 * Group detections by sector and summarise what the imagery shows.
 *
 * Sectors with no detections still get an observation, because "nothing was
 * seen here" is itself information the priority agent needs.
 */
export function runVisionAgent(
  detections: readonly GeoreferencedDetection[],
  sectors: readonly Sector[],
): DamageObservation[] {
  const bySector = new Map<string, GeoreferencedDetection[]>();
  for (const sector of sectors) bySector.set(sector.id, []);

  for (const detection of detections) {
    const sector = assignSector(detection, sectors);
    if (!sector) continue;
    bySector.get(sector.id)?.push(detection);
  }

  return sectors.map((sector) => {
    const inSector = bySector.get(sector.id) ?? [];
    const countOf = (objectClass: GeoreferencedDetection['objectClass']): number =>
      inSector.filter((d) => d.objectClass === objectClass).length;

    const structures = inSector.filter(
      (d) => d.objectClass === 'building' || d.objectClass === 'road_blockage',
    );
    const severities = structures.map((d) => DAMAGE_SEVERITY[d.damageGrade ?? 'none']);
    const worstDamageGrade = structures.reduce<DamageGrade>(
      (worst, d) => worseGrade(worst, d.damageGrade ?? 'none'),
      'none',
    );

    const peopleDetected = countOf('person');
    const buildingsDetected = countOf('building');
    const structuralDamageIndex = round(mean(severities), 3);
    const meanConfidence = round(mean(inSector.map((d) => d.confidence)), 3);

    return {
      sectorId: sector.id,
      peopleDetected,
      vehiclesDetected: countOf('vehicle'),
      buildingsDetected,
      boatsDetected: countOf('boat'),
      blockagesDetected: countOf('road_blockage'),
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
