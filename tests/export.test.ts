import { describe, expect, it } from 'vitest';
import {
  CSV_COLUMNS,
  detectionTimestampIso,
  escapeCsvField,
  toBriefing,
  toCsv,
  toGeoJson,
} from '@/lib/export';
import { runAssessment } from '@/lib/agents/orchestrator';
import { loadSampleMission } from '@/lib/fixtures';
import { assessmentInputSchema, formatIssues } from '@/lib/schema';

const mission = loadSampleMission();
const result = runAssessment(mission, '2026-12-01T06:00:00.000Z');

describe('detectionTimestampIso', () => {
  it('adds the video offset to the mission start time', () => {
    expect(detectionTimestampIso('2026-12-01T05:40:00.000Z', 90)).toBe(
      '2026-12-01T05:41:30.000Z',
    );
  });

  it('rejects an unparseable capture time instead of emitting Invalid Date', () => {
    expect(() => detectionTimestampIso('not-a-date', 0)).toThrow(RangeError);
  });
});

describe('GeoJSON export', () => {
  const collection = toGeoJson(result, mission.mission.capturedAt);

  it('emits a FeatureCollection with one feature per located detection', () => {
    expect(collection.type).toBe('FeatureCollection');
    expect(collection.features).toHaveLength(result.detections.length);
    expect(collection.metadata.crs).toBe('EPSG:4326');
  });

  it('writes coordinates as [longitude, latitude], per the GeoJSON spec', () => {
    const feature = collection.features[0];
    const detection = result.detections[0];
    expect(feature?.geometry.coordinates[0]).toBe(detection?.ground.longitude);
    expect(feature?.geometry.coordinates[1]).toBe(detection?.ground.latitude);
  });

  it('carries class, bounding box, position and timestamp on every feature', () => {
    for (const feature of collection.features) {
      expect(feature.properties.objectClass).toBeTruthy();
      expect(feature.properties.bboxWidth).toBeGreaterThan(0);
      expect(feature.properties.timestampIso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(Number.isFinite(feature.properties.positionUncertaintyM)).toBe(true);
    }
  });

  it('round-trips through JSON without loss', () => {
    expect(JSON.parse(JSON.stringify(collection))).toEqual(collection);
  });
});

describe('CSV export', () => {
  const csv = toCsv(result, mission.mission.capturedAt);
  const lines = csv.trimEnd().split('\r\n');

  it('writes a header row followed by one row per detection', () => {
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(result.detections.length + 1);
  });

  it('writes the documented number of columns on every row', () => {
    for (const line of lines) {
      expect(line.split(',')).toHaveLength(CSV_COLUMNS.length);
    }
  });

  it('quotes and escapes fields that would otherwise break the format', () => {
    expect(escapeCsvField('plain')).toBe('plain');
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField('line\nbreak')).toBe('"line\nbreak"');
  });

  it('ends with a trailing newline', () => {
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});

describe('briefing export', () => {
  const briefing = toBriefing(result);

  it('leads with the priority sectors and then the deployments', () => {
    expect(briefing.indexOf('PRIORITY SECTORS')).toBeLessThan(briefing.indexOf('DEPLOYMENTS'));
  });

  it('states the measured georeferencing accuracy', () => {
    expect(briefing).toContain('GEOREFERENCING ACCURACY');
    expect(briefing).toContain('MET');
  });
});

describe('input validation', () => {
  it('accepts the bundled sample mission', () => {
    expect(() => assessmentInputSchema.parse(mission)).not.toThrow();
  });

  it('rejects a latitude outside the valid range', () => {
    const bad = structuredClone(mission) as typeof mission;
    bad.mission.telemetry[0]!.latitude = 120;
    expect(assessmentInputSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a confidence outside [0, 1]', () => {
    const bad = structuredClone(mission) as typeof mission;
    bad.detections[0]!.confidence = 4;
    expect(assessmentInputSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects an identifier containing control or markup characters', () => {
    const bad = structuredClone(mission) as typeof mission;
    bad.detections[0]!.id = '<script>alert(1)</script>';
    expect(assessmentInputSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a mission with no telemetry at all', () => {
    const bad = structuredClone(mission) as typeof mission;
    bad.mission.telemetry = [];
    expect(assessmentInputSchema.safeParse(bad).success).toBe(false);
  });

  it('summarises issues as short field-scoped messages', () => {
    const bad = structuredClone(mission) as typeof mission;
    bad.mission.telemetry[0]!.altitudeAglM = -5;
    const parsed = assessmentInputSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const issues = formatIssues(parsed.error);
      expect(issues.length).toBeGreaterThan(0);
      expect(issues[0]).toContain('altitudeAglM');
    }
  });
});
