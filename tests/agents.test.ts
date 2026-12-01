import { describe, expect, it } from 'vitest';
import {
  assignSector,
  indexDetectionsBySector,
  lifeExposureSignal,
  runVisionAgent,
  worseGrade,
} from '@/lib/agents/vision';
import {
  accessibilityScore,
  nearestFacility,
  roadsServingSector,
  runSpatialAgent,
} from '@/lib/agents/spatial';
import { populationSignal, runPriorityAgent, urgencyForScore } from '@/lib/agents/priority';
import { etaMinutes, runPlannerAgent, suitability } from '@/lib/agents/planner';
import { runAssessment } from '@/lib/agents/orchestrator';
import { loadSampleMission } from '@/lib/fixtures';
import type {
  DamageObservation,
  GeoreferencedDetection,
  RoadSegment,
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

function detection(
  overrides: Partial<GeoreferencedDetection> & { id: string },
): GeoreferencedDetection {
  return {
    frameIndex: 0,
    timestampSec: 0,
    objectClass: 'person',
    confidence: 0.9,
    bbox: { x: 0, y: 0, width: 10, height: 10 },
    ground: { latitude: 13, longitude: 80, uncertaintyM: 2 },
    slantRangeM: 120,
    ...overrides,
  };
}

describe('vision agent', () => {
  it('ranks damage grades consistently', () => {
    expect(worseGrade('minor', 'severe')).toBe('severe');
    expect(worseGrade('destroyed', 'severe')).toBe('destroyed');
    expect(worseGrade('none', 'none')).toBe('none');
  });

  it('leaves a detection outside every sector radius unassigned', () => {
    const faraway = detection({ id: 'D1', ground: { latitude: 13.1, longitude: 80, uncertaintyM: 2 } });
    expect(assignSector(faraway, [SECTOR])).toBeNull();
  });

  it('assigns a detection inside the radius to that sector', () => {
    expect(assignSector(detection({ id: 'D2' }), [SECTOR])?.id).toBe('S1');
  });

  it('counts detections per class and records the worst damage grade', () => {
    const [observation] = runVisionAgent(
      [
        detection({ id: 'P1', objectClass: 'person' }),
        detection({ id: 'P2', objectClass: 'person' }),
        detection({ id: 'B1', objectClass: 'building', damageGrade: 'minor' }),
        detection({ id: 'B2', objectClass: 'building', damageGrade: 'destroyed' }),
      ],
      [SECTOR],
    );
    expect(observation?.peopleDetected).toBe(2);
    expect(observation?.buildingsDetected).toBe(2);
    expect(observation?.worstDamageGrade).toBe('destroyed');
  });

  it('still emits an observation for a sector with no detections', () => {
    const [observation] = runVisionAgent([], [SECTOR]);
    expect(observation?.sectorId).toBe('S1');
    expect(observation?.peopleDetected).toBe(0);
    expect(observation?.rationale).toContain('No objects were detected');
  });

  it('saturates the life-exposure signal rather than letting it exceed 1', () => {
    const many = { peopleDetected: 40 } as DamageObservation;
    expect(lifeExposureSignal(many)).toBe(1);
  });

  it('seeds an empty array for every sector id even when it has no detections', () => {
    const secondSector: Sector = { ...SECTOR, id: 'S2', name: 'Empty Sector', latitude: 13.05 };
    const indexed = indexDetectionsBySector([], [SECTOR, secondSector]);
    expect(Array.from(indexed.keys())).toEqual(['S1', 'S2']);
    expect(indexed.get('S1')).toEqual([]);
    expect(indexed.get('S2')).toEqual([]);
  });

  it('places a detection inside a sector radius into that sector array', () => {
    const inside = detection({ id: 'IN1' });
    const indexed = indexDetectionsBySector([inside], [SECTOR]);
    expect(indexed.get('S1')).toEqual([inside]);
  });

  it('omits a detection outside every sector radius from all arrays', () => {
    const outside = detection({
      id: 'OUT1',
      ground: { latitude: 13.1, longitude: 80, uncertaintyM: 2 },
    });
    const indexed = indexDetectionsBySector([outside], [SECTOR]);
    expect(indexed.get('S1')).toEqual([]);
  });
});

describe('spatial agent', () => {
  const openRoad: RoadSegment = {
    id: 'R1',
    name: 'Open Road',
    status: 'open',
    path: [
      [80, 13.001],
      [80.001, 13.002],
    ],
  };
  const blockedRoad: RoadSegment = { ...openRoad, id: 'R2', name: 'Blocked Road', status: 'impassable' };

  it('finds roads within the service radius and ignores distant ones', () => {
    const distant: RoadSegment = {
      ...openRoad,
      id: 'R3',
      path: [
        [80, 13.2],
        [80, 13.21],
      ],
    };
    expect(roadsServingSector(SECTOR, [openRoad, distant]).map((r) => r.id)).toEqual(['R1']);
  });

  it('scores accessibility from the best available route', () => {
    expect(accessibilityScore([blockedRoad, openRoad])).toBe(1);
    expect(accessibilityScore([blockedRoad])).toBe(0);
  });

  it('treats an unmapped sector as hard to reach rather than unreachable', () => {
    expect(accessibilityScore([])).toBe(0.2);
  });

  it('marks a sector isolated only when every serving road is impassable', () => {
    const [isolatedCase] = runSpatialAgent({
      sectors: [SECTOR],
      facilities: [],
      roads: [blockedRoad],
      resources: [],
    });
    expect(isolatedCase?.isolated).toBe(true);

    const [mixedCase] = runSpatialAgent({
      sectors: [SECTOR],
      facilities: [],
      roads: [blockedRoad, openRoad],
      resources: [],
    });
    expect(mixedCase?.isolated).toBe(false);
  });

  it('returns null when no facility of the requested kind exists', () => {
    expect(nearestFacility(SECTOR, [], 'hospital')).toBeNull();
  });
});

describe('priority agent', () => {
  const observation = (overrides: Partial<DamageObservation>): DamageObservation => ({
    sectorId: 'S1',
    peopleDetected: 0,
    vehiclesDetected: 0,
    buildingsDetected: 0,
    boatsDetected: 0,
    blockagesDetected: 0,
    worstDamageGrade: 'none',
    structuralDamageIndex: 0,
    meanConfidence: 0.9,
    rationale: '',
    ...overrides,
  });

  const assessment = (overrides: Partial<SectorAssessment>): SectorAssessment => ({
    sectorId: 'S1',
    nearestHospital: null,
    nearestShelter: null,
    accessibilityScore: 1,
    blockedRoutes: [],
    isolated: false,
    rationale: '',
    ...overrides,
  });

  it('maps scores onto urgency bands at the documented thresholds', () => {
    expect(urgencyForScore(70)).toBe('critical');
    expect(urgencyForScore(69.9)).toBe('high');
    expect(urgencyForScore(50)).toBe('high');
    expect(urgencyForScore(25)).toBe('moderate');
    expect(urgencyForScore(24.9)).toBe('low');
  });

  it('saturates the population signal', () => {
    expect(populationSignal(50_000)).toBe(1);
    expect(populationSignal(0)).toBe(0);
  });

  it('ranks a sector with people and damage above an untouched one', () => {
    const sectors: Sector[] = [SECTOR, { ...SECTOR, id: 'S2', name: 'Quiet Sector' }];
    const ranked = runPriorityAgent(
      sectors,
      [
        observation({ sectorId: 'S1', peopleDetected: 8, structuralDamageIndex: 0.9 }),
        observation({ sectorId: 'S2' }),
      ],
      [assessment({ sectorId: 'S1' }), assessment({ sectorId: 'S2' })],
    );
    expect(ranked[0]?.sectorId).toBe('S1');
    expect(ranked[0]?.riskScore).toBeGreaterThan(ranked[1]?.riskScore ?? 0);
  });

  it('exposes factor contributions so a score can be audited', () => {
    const [item] = runPriorityAgent(
      [SECTOR],
      [observation({ peopleDetected: 5 })],
      [assessment({ accessibilityScore: 0 })],
    );
    expect(item?.factors.lifeExposure).toBeCloseTo(0.5, 3);
    expect(item?.factors.accessDifficulty).toBe(1);
    expect(item?.rationale).toContain(SECTOR.name);
  });

  it('breaks ties deterministically by sector id', () => {
    const sectors: Sector[] = [
      { ...SECTOR, id: 'S9', name: 'Nine' },
      { ...SECTOR, id: 'S2', name: 'Two' },
    ];
    const observations = sectors.map((s) => observation({ sectorId: s.id }));
    const assessments = sectors.map((s) => assessment({ sectorId: s.id }));
    const first = runPriorityAgent(sectors, observations, assessments);
    const second = runPriorityAgent([...sectors].reverse(), observations, assessments);
    expect(first.map((i) => i.sectorId)).toEqual(second.map((i) => i.sectorId));
  });
});

describe('planner agent', () => {
  it('never sends a road vehicle into a sector that is cut off', () => {
    const cutOff = { isolated: true, blockedRoutes: ['X'] } as SectorAssessment;
    expect(suitability('supply_truck', undefined, cutOff)).toBe(0);
    expect(suitability('rescue_boat', undefined, cutOff)).toBe(1);
  });

  it('scales travel time by the unit type', () => {
    expect(etaMinutes(10, 'drone')).toBeLessThan(etaMinutes(10, 'supply_truck'));
    expect(etaMinutes(0, 'supply_truck')).toBe(1);
  });

  it('reports an unmet need instead of silently dropping a high-risk sector', () => {
    const priorities = runPriorityAgent(
      [SECTOR],
      [
        {
          sectorId: 'S1',
          peopleDetected: 9,
          vehiclesDetected: 0,
          buildingsDetected: 0,
          boatsDetected: 0,
          blockagesDetected: 0,
          worstDamageGrade: 'severe',
          structuralDamageIndex: 0.8,
          meanConfidence: 0.9,
          rationale: '',
        },
      ],
      [
        {
          sectorId: 'S1',
          nearestHospital: null,
          nearestShelter: null,
          accessibilityScore: 0,
          blockedRoutes: ['X'],
          isolated: true,
          rationale: '',
        },
      ],
    );

    const plan = runPlannerAgent(priorities, [SECTOR], [], [], []);
    expect(plan.assignments).toHaveLength(0);
    expect(plan.unmetNeeds[0]?.sectorId).toBe('S1');
  });

  it('assigns each unit at most once', () => {
    const mission = loadSampleMission();
    const result = runAssessment(mission, '2026-12-01T06:00:00.000Z');
    const ids = result.plan.assignments.map((a) => a.resourceId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('never assigns a unit marked unavailable', () => {
    const mission = loadSampleMission();
    const result = runAssessment(mission, '2026-12-01T06:00:00.000Z');
    const unavailable = new Set(
      mission.context.resources.filter((r) => !r.available).map((r) => r.id),
    );
    for (const assignment of result.plan.assignments) {
      expect(unavailable.has(assignment.resourceId)).toBe(false);
    }
  });
});

describe('orchestrator', () => {
  const mission = loadSampleMission();
  const result = runAssessment(mission, '2026-12-01T06:00:00.000Z');

  it('produces one output per agent stage, each with findings', () => {
    expect(result.trace.length).toBeGreaterThanOrEqual(5);
    for (const entry of result.trace) {
      expect(entry.findings.length).toBeGreaterThan(0);
      expect(entry.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('ranks every sector exactly once, in contiguous order', () => {
    expect(result.priorities).toHaveLength(mission.context.sectors.length);
    expect(result.priorities.map((p) => p.rank)).toEqual(
      mission.context.sectors.map((_, index) => index + 1),
    );
  });

  it('identifies the cut-off, heavily damaged sector as the top priority', () => {
    expect(result.priorities[0]?.sectorId).toBe('S2');
    expect(result.priorities[0]?.urgency).toBe('critical');
  });

  it('sends the boat to the sector that road units cannot reach', () => {
    const boat = result.plan.assignments.find((a) => a.resourceKind === 'rescue_boat');
    expect(boat?.sectorId).toBe('S2');
  });

  it('is deterministic across runs', () => {
    const again = runAssessment(mission, '2026-12-01T06:00:00.000Z');
    expect(again.priorities).toEqual(result.priorities);
    expect(again.plan.assignments).toEqual(result.plan.assignments);
  });
});
