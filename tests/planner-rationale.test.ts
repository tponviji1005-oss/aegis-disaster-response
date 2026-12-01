import { describe, expect, it } from 'vitest';
import { runPlannerAgent } from '@/lib/agents/planner';
import { nearestFacility } from '@/lib/agents/spatial';
import { haversineKm } from '@/lib/geo';
import type {
  CriticalFacility,
  PriorityItem,
  ResponseResource,
  Sector,
  SectorAssessment,
} from '@/lib/types';

const SECTOR: Sector = {
  id: 'S1',
  name: 'Test Sector',
  latitude: 13,
  longitude: 80,
  population: 2500,
  radiusM: 300,
};

const PRIORITY: PriorityItem = {
  rank: 1,
  sectorId: 'S1',
  sectorName: 'Test Sector',
  riskScore: 60,
  factors: { lifeExposure: 0, structuralDamage: 0, accessDifficulty: 0, populationDensity: 0 },
  urgency: 'high',
  rationale: '',
};

function assessment(isolated: boolean): SectorAssessment {
  return {
    sectorId: 'S1',
    nearestHospital: null,
    nearestShelter: null,
    accessibilityScore: isolated ? 0 : 0.4,
    blockedRoutes: ['River Road'],
    isolated,
    rationale: '',
  };
}

/** Plan a single unit staged on the sector centroid, so it is 0 km and 1 min out. */
function rationaleFor(kind: ResponseResource['kind'], isolated: boolean): string | undefined {
  const resource: ResponseResource = {
    id: 'U1',
    kind,
    capacity: 10,
    latitude: SECTOR.latitude,
    longitude: SECTOR.longitude,
    available: true,
  };
  const plan = runPlannerAgent([PRIORITY], [SECTOR], [], [assessment(isolated)], [resource]);
  return plan.assignments[0]?.rationale;
}

describe('planner assignment rationale', () => {
  it.each([
    [
      'rescue_boat',
      true,
      'Rescue boat U1 to Test Sector (rank 1, high): the sector is cut off by road and can only be reached by water. 0 km out, about 1 min.',
    ],
    [
      'rescue_boat',
      false,
      'Rescue boat U1 to Test Sector (rank 1, high): the sector is reachable by road and needs supplies. 0 km out, about 1 min.',
    ],
    [
      'medical_team',
      false,
      'Medical team U1 to Test Sector (rank 1, high): casualties are likely given the people detected there. 0 km out, about 1 min.',
    ],
    [
      'heavy_rescue',
      false,
      'Heavy rescue unit U1 to Test Sector (rank 1, high): structural damage and debris need clearing before other units can work. 0 km out, about 1 min.',
    ],
    [
      'supply_truck',
      false,
      'Supply truck U1 to Test Sector (rank 1, high): the sector is reachable by road and needs supplies. 0 km out, about 1 min.',
    ],
    [
      'drone',
      false,
      'Reconnaissance drone U1 to Test Sector (rank 1, high): coverage of the sector is thin and more imagery is needed before committing crews. 0 km out, about 1 min.',
    ],
  ] as const)('gives a %s (isolated: %s) its exact reason', (kind, isolated, expected) => {
    expect(rationaleFor(kind, isolated)).toBe(expected);
  });
});

describe('nearestFacility distance', () => {
  it('reports the same rounded distance as haversineKm for the winning facility', () => {
    const facilities: CriticalFacility[] = [
      { id: 'H1', name: 'Far Hospital', kind: 'hospital', latitude: 13.05, longitude: 80.04 },
      { id: 'H2', name: 'Near Hospital', kind: 'hospital', latitude: 13.0123, longitude: 80.0071 },
      { id: 'SH1', name: 'Shelter', kind: 'shelter', latitude: 13.0001, longitude: 80.0001 },
    ];
    const nearest = nearestFacility(SECTOR, facilities, 'hospital');
    expect(nearest).toEqual({
      facilityId: 'H2',
      name: 'Near Hospital',
      distanceKm: haversineKm(SECTOR.latitude, SECTOR.longitude, 13.0123, 80.0071),
    });
  });
});
