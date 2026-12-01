/**
 * Response planning agent.
 *
 * Walks the priority queue from the top and assigns the most suitable
 * available unit to each sector, then reports what could not be covered.
 *
 * The allocation is a greedy pass rather than a global optimum on purpose: in
 * an active incident the ranking changes every few minutes as new imagery
 * arrives, so a plan that is explainable and instantly recomputed is worth more
 * than one that is optimal for a snapshot that has already gone stale. Naming
 * the unmet needs explicitly is part of the output, because a plan that
 * silently drops a sector is dangerous.
 */

import type {
  DamageObservation,
  PriorityItem,
  ResourceAssignment,
  ResponsePlan,
  ResponseResource,
  Sector,
  SectorAssessment,
} from '../types';
import { haversineKm, round } from '../geo';

/**
 * Average ground speed assumed for travel time, km/h.
 *
 * Deliberately pessimistic: debris, water and traffic control make disaster
 * travel far slower than the road class would suggest.
 */
export const AVERAGE_RESPONSE_SPEED_KMH = 25;

/** Boats and air assets are not slowed by blocked roads. */
export const WATER_RESPONSE_SPEED_KMH = 18;
export const AIR_RESPONSE_SPEED_KMH = 60;

/** Sectors below this urgency are not assigned scarce units automatically. */
export const MIN_ASSIGNABLE_SCORE = 25;

function speedFor(kind: ResponseResource['kind']): number {
  if (kind === 'rescue_boat') return WATER_RESPONSE_SPEED_KMH;
  if (kind === 'drone') return AIR_RESPONSE_SPEED_KMH;
  return AVERAGE_RESPONSE_SPEED_KMH;
}

/** Travel time in whole minutes for a given distance and unit type. */
export function etaMinutes(distanceKm: number, kind: ResponseResource['kind']): number {
  return Math.max(1, Math.round((distanceKm / speedFor(kind)) * 60));
}

/**
 * How well a unit fits a sector's situation, in [0, 1].
 *
 * Returns 0 when the unit cannot do the job at all, for instance a supply truck
 * sent to a sector that road vehicles cannot enter.
 */
export function suitability(
  kind: ResponseResource['kind'],
  observation: DamageObservation | undefined,
  assessment: SectorAssessment | undefined,
): number {
  const isolated = assessment?.isolated ?? false;
  const roadDegraded = (assessment?.blockedRoutes.length ?? 0) > 0;
  const people = observation?.peopleDetected ?? 0;
  const blockages = observation?.blockagesDetected ?? 0;
  const severeDamage = (observation?.structuralDamageIndex ?? 0) >= 0.6;

  switch (kind) {
    case 'rescue_boat':
      // The only unit that can enter a sector cut off by water.
      if (isolated) return 1;
      return roadDegraded ? 0.7 : 0.2;

    case 'medical_team':
      if (isolated) return 0.3; // Can only follow once access is opened.
      return people > 0 ? 0.9 : 0.4;

    case 'heavy_rescue':
      if (severeDamage || blockages > 0) return 0.85;
      return 0.3;

    case 'supply_truck':
      if (isolated) return 0; // Cannot reach the sector at all.
      return roadDegraded ? 0.4 : 0.6;

    case 'drone':
      // Air reconnaissance is most valuable exactly where nothing is known.
      return isolated || people === 0 ? 0.75 : 0.35;

    default:
      return 0;
  }
}

/**
 * Build the deployment plan.
 *
 * Each unit is assigned at most once. Sectors are served in priority order, and
 * for each sector the available unit with the best suitability-to-travel-time
 * trade-off is chosen.
 */
export function runPlannerAgent(
  priorities: readonly PriorityItem[],
  sectors: readonly Sector[],
  observations: readonly DamageObservation[],
  assessments: readonly SectorAssessment[],
  resources: readonly ResponseResource[],
): ResponsePlan {
  const sectorById = new Map(sectors.map((s) => [s.id, s]));
  const observationById = new Map(observations.map((o) => [o.sectorId, o]));
  const assessmentById = new Map(assessments.map((a) => [a.sectorId, a]));

  const unassigned = new Set(
    resources.filter((resource) => resource.available).map((resource) => resource.id),
  );
  const resourceById = new Map(resources.map((resource) => [resource.id, resource]));

  const assignments: ResourceAssignment[] = [];
  const unmetNeeds: ResponsePlan['unmetNeeds'] = [];

  for (const item of priorities) {
    const sector = sectorById.get(item.sectorId);
    if (!sector) continue;

    if (item.riskScore < MIN_ASSIGNABLE_SCORE) {
      continue; // Low-risk sectors are monitored, not staffed.
    }

    const observation = observationById.get(item.sectorId);
    const assessment = assessmentById.get(item.sectorId);

    let bestId: string | null = null;
    let bestUtility = 0;
    let bestDistanceKm = 0;
    let bestEta = 0;

    for (const resourceId of unassigned) {
      const resource = resourceById.get(resourceId);
      if (!resource) continue;

      const fit = suitability(resource.kind, observation, assessment);
      if (fit <= 0) continue;

      const distanceKm = haversineKm(
        resource.latitude,
        resource.longitude,
        sector.latitude,
        sector.longitude,
      );
      const eta = etaMinutes(distanceKm, resource.kind);
      // Prefer a well-suited unit, then a close one. The +10 keeps a unit that
      // is already on scene from dominating purely on a near-zero ETA.
      const utility = fit / (eta + 10);

      if (utility > bestUtility) {
        bestUtility = utility;
        bestId = resource.id;
        bestDistanceKm = distanceKm;
        bestEta = eta;
      }
    }

    if (!bestId) {
      unmetNeeds.push({
        sectorId: sector.id,
        sectorName: sector.name,
        reason:
          unassigned.size === 0
            ? 'All available units are already committed to higher-priority sectors.'
            : 'No remaining unit is capable of operating in this sector; request mutual aid.',
      });
      continue;
    }

    const resource = resourceById.get(bestId);
    if (!resource) continue;
    unassigned.delete(bestId);

    assignments.push({
      resourceId: resource.id,
      resourceKind: resource.kind,
      sectorId: sector.id,
      sectorName: sector.name,
      distanceKm: round(bestDistanceKm, 2),
      etaMinutes: bestEta,
      rationale: buildAssignmentRationale(resource, item, bestDistanceKm, bestEta, assessment),
    });
  }

  return {
    assignments,
    unmetNeeds,
    summary: buildPlanSummary(assignments, unmetNeeds, unassigned.size),
  };
}

const KIND_LABELS: Record<ResponseResource['kind'], string> = {
  rescue_boat: 'Rescue boat',
  medical_team: 'Medical team',
  heavy_rescue: 'Heavy rescue unit',
  supply_truck: 'Supply truck',
  drone: 'Reconnaissance drone',
};

/** Why each kind of unit was sent, as quoted in its assignment rationale. */
const ASSIGNMENT_REASONS: Record<ResponseResource['kind'], string> = {
  rescue_boat: 'the sector is cut off by road and can only be reached by water',
  medical_team: 'casualties are likely given the people detected there',
  heavy_rescue: 'structural damage and debris need clearing before other units can work',
  supply_truck: 'the sector is reachable by road and needs supplies',
  drone: 'coverage of the sector is thin and more imagery is needed before committing crews',
};

function buildAssignmentRationale(
  resource: ResponseResource,
  item: PriorityItem,
  distanceKm: number,
  eta: number,
  assessment: SectorAssessment | undefined,
): string {
  // A boat sent to a sector that is still reachable by road is there on the
  // same footing as a supply run, so it shares that reason.
  const reason =
    resource.kind === 'rescue_boat' && !assessment?.isolated
      ? ASSIGNMENT_REASONS.supply_truck
      : ASSIGNMENT_REASONS[resource.kind];

  return `${KIND_LABELS[resource.kind]} ${resource.id} to ${item.sectorName} (rank ${item.rank}, ${item.urgency}): ${reason}. ${round(distanceKm, 1)} km out, about ${eta} min.`;
}

function buildPlanSummary(
  assignments: readonly ResourceAssignment[],
  unmetNeeds: ResponsePlan['unmetNeeds'],
  unusedUnits: number,
): string {
  if (assignments.length === 0) {
    return 'No deployments were generated: either no sector met the action threshold or no capable unit was available.';
  }

  const parts = [
    `${assignments.length} unit${assignments.length === 1 ? '' : 's'} assigned across ${new Set(assignments.map((a) => a.sectorId)).size} sector(s)`,
  ];
  if (unmetNeeds.length > 0) {
    parts.push(
      `${unmetNeeds.length} sector(s) left uncovered and needing mutual aid: ${unmetNeeds.map((n) => n.sectorName).join(', ')}`,
    );
  }
  if (unusedUnits > 0) {
    parts.push(`${unusedUnits} unit(s) held in reserve`);
  }
  return `${parts.join('. ')}.`;
}
