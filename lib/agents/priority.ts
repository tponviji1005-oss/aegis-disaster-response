/**
 * Prioritisation agent.
 *
 * Combines what the vision agent saw with what the spatial agent worked out
 * into a single ranked queue of sectors.
 *
 * The weights below are published as a constant and every score is returned
 * with its per-factor contributions, so an incident commander can see exactly
 * why one sector outranked another and override it with full knowledge. An
 * unexplainable ranking would not be usable in a real emergency operations
 * centre, whatever its accuracy.
 */

import type {
  DamageObservation,
  PriorityItem,
  Sector,
  SectorAssessment,
} from '../types';
import { clamp, round } from '../geo';
import { lifeExposureSignal } from './vision';

/** Relative weight of each risk factor. Sums to 1. */
export const RISK_WEIGHTS = {
  /** People visibly exposed in the imagery. */
  lifeExposure: 0.4,
  /** How badly the built environment is damaged. */
  structuralDamage: 0.25,
  /** How hard the sector is to reach, which delays every intervention. */
  accessDifficulty: 0.2,
  /** Residents at risk even where the imagery saw no one. */
  populationDensity: 0.15,
} as const;

/** Population at which the density factor saturates. */
export const POPULATION_SATURATION = 5_000;

/** Score thresholds that map a numeric score onto an urgency band. */
export const URGENCY_THRESHOLDS = {
  critical: 70,
  high: 50,
  moderate: 25,
} as const;

export function urgencyForScore(riskScore: number): PriorityItem['urgency'] {
  if (riskScore >= URGENCY_THRESHOLDS.critical) return 'critical';
  if (riskScore >= URGENCY_THRESHOLDS.high) return 'high';
  if (riskScore >= URGENCY_THRESHOLDS.moderate) return 'moderate';
  return 'low';
}

/** Normalised population-at-risk signal in [0, 1]. */
export function populationSignal(population: number): number {
  return clamp(population / POPULATION_SATURATION, 0, 1);
}

/**
 * Rank every sector by composite risk, highest first.
 *
 * Ties are broken by sector id so the ordering is deterministic across runs,
 * which matters when the same mission is re-assessed as new imagery arrives.
 */
export function runPriorityAgent(
  sectors: readonly Sector[],
  observations: readonly DamageObservation[],
  assessments: readonly SectorAssessment[],
): PriorityItem[] {
  const observationById = new Map(observations.map((o) => [o.sectorId, o]));
  const assessmentById = new Map(assessments.map((a) => [a.sectorId, a]));

  const scored = sectors.map((sector) => {
    const observation = observationById.get(sector.id);
    const assessment = assessmentById.get(sector.id);

    const lifeExposure = observation ? lifeExposureSignal(observation) : 0;
    const structuralDamage = observation ? clamp(observation.structuralDamageIndex, 0, 1) : 0;
    // Low accessibility raises risk, because every minute of delay compounds.
    const accessDifficulty = assessment ? clamp(1 - assessment.accessibilityScore, 0, 1) : 0.8;
    const populationDensity = populationSignal(sector.population);

    const riskScore = round(
      100 *
        (RISK_WEIGHTS.lifeExposure * lifeExposure +
          RISK_WEIGHTS.structuralDamage * structuralDamage +
          RISK_WEIGHTS.accessDifficulty * accessDifficulty +
          RISK_WEIGHTS.populationDensity * populationDensity),
      1,
    );

    return {
      sector,
      observation,
      assessment,
      riskScore,
      factors: {
        lifeExposure: round(lifeExposure, 3),
        structuralDamage: round(structuralDamage, 3),
        accessDifficulty: round(accessDifficulty, 3),
        populationDensity: round(populationDensity, 3),
      },
    };
  });

  scored.sort((a, b) =>
    b.riskScore === a.riskScore
      ? a.sector.id.localeCompare(b.sector.id)
      : b.riskScore - a.riskScore,
  );

  return scored.map((entry, index) => ({
    rank: index + 1,
    sectorId: entry.sector.id,
    sectorName: entry.sector.name,
    riskScore: entry.riskScore,
    factors: entry.factors,
    urgency: urgencyForScore(entry.riskScore),
    rationale: buildPriorityRationale(
      entry.sector,
      entry.riskScore,
      entry.factors,
      entry.observation,
      entry.assessment,
    ),
  }));
}

function buildPriorityRationale(
  sector: Sector,
  riskScore: number,
  factors: PriorityItem['factors'],
  observation: DamageObservation | undefined,
  assessment: SectorAssessment | undefined,
): string {
  // Name the factor that contributed most, so the headline reason is explicit.
  const contributions: Array<[string, number]> = [
    ['people visible in the imagery', factors.lifeExposure * RISK_WEIGHTS.lifeExposure],
    ['structural damage', factors.structuralDamage * RISK_WEIGHTS.structuralDamage],
    ['difficulty of access', factors.accessDifficulty * RISK_WEIGHTS.accessDifficulty],
    ['resident population at risk', factors.populationDensity * RISK_WEIGHTS.populationDensity],
  ];
  contributions.sort((a, b) => b[1] - a[1]);
  const leading = contributions[0]?.[0] ?? 'the combined risk factors';

  const detail: string[] = [];
  if (observation && observation.peopleDetected > 0) {
    detail.push(`${observation.peopleDetected} people detected`);
  }
  if (observation && observation.worstDamageGrade !== 'none') {
    detail.push(`worst damage "${observation.worstDamageGrade}"`);
  }
  if (assessment?.isolated) {
    detail.push('sector is cut off by road');
  } else if (assessment && assessment.blockedRoutes.length > 0) {
    detail.push(`${assessment.blockedRoutes.length} degraded route(s)`);
  }
  detail.push(`${sector.population.toLocaleString('en-IN')} residents`);

  return `${sector.name} scores ${riskScore}/100, driven mainly by ${leading} (${detail.join(', ')}).`;
}
