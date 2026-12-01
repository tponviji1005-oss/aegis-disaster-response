/**
 * Export of georeferenced detection records.
 *
 * Two formats are produced from the same records:
 *   - GeoJSON FeatureCollection, for loading straight into QGIS, ArcGIS or any
 *     web map used by an emergency operations centre.
 *   - CSV, for spreadsheet triage and for systems that cannot read GeoJSON.
 *
 * Both carry object class, bounding box, position and timestamp, which is what
 * the mission brief requires of a detection record.
 */

import type { AssessmentResult, GeoreferencedDetection } from './types';

/** Properties attached to each GeoJSON point feature. */
export interface DetectionFeatureProperties {
  id: string;
  objectClass: string;
  confidence: number;
  damageGrade: string;
  frameIndex: number;
  timestampSec: number;
  timestampIso: string;
  bboxX: number;
  bboxY: number;
  bboxWidth: number;
  bboxHeight: number;
  slantRangeM: number;
  positionUncertaintyM: number;
}

export interface DetectionFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: DetectionFeatureProperties;
}

export interface DetectionFeatureCollection {
  type: 'FeatureCollection';
  /** Mission-level context, so an exported file stands on its own. */
  metadata: {
    missionId: string;
    generatedAt: string;
    detectionCount: number;
    crs: 'EPSG:4326';
  };
  features: DetectionFeature[];
}

/**
 * Mission start time as epoch milliseconds.
 *
 * Exports parse it once and reuse the number for every row, instead of
 * re-parsing the same ISO string per detection.
 */
function parseCapturedAtMs(capturedAt: string): number {
  const base = Date.parse(capturedAt);
  if (Number.isNaN(base)) {
    throw new RangeError(`Mission capture time is not a valid ISO 8601 date: "${capturedAt}".`);
  }
  return base;
}

/** Absolute capture time of a detection, given the mission start time. */
export function detectionTimestampIso(
  capturedAt: string,
  timestampSec: number,
): string {
  return new Date(parseCapturedAtMs(capturedAt) + timestampSec * 1000).toISOString();
}

function toProperties(
  detection: GeoreferencedDetection,
  baseMs: number,
): DetectionFeatureProperties {
  return {
    id: detection.id,
    objectClass: detection.objectClass,
    confidence: detection.confidence,
    damageGrade: detection.damageGrade ?? 'not_applicable',
    frameIndex: detection.frameIndex,
    timestampSec: detection.timestampSec,
    timestampIso: new Date(baseMs + detection.timestampSec * 1000).toISOString(),
    bboxX: detection.bbox.x,
    bboxY: detection.bbox.y,
    bboxWidth: detection.bbox.width,
    bboxHeight: detection.bbox.height,
    slantRangeM: detection.slantRangeM,
    positionUncertaintyM: detection.ground.uncertaintyM,
  };
}

/**
 * Build a GeoJSON FeatureCollection of every located detection.
 *
 * Coordinates follow the GeoJSON convention of [longitude, latitude] in
 * WGS-84, which is the single most common source of silent errors when these
 * files are handed between tools.
 */
export function toGeoJson(
  result: AssessmentResult,
  capturedAt: string,
): DetectionFeatureCollection {
  const baseMs = parseCapturedAtMs(capturedAt);
  return {
    type: 'FeatureCollection',
    metadata: {
      missionId: result.missionId,
      generatedAt: result.generatedAt,
      detectionCount: result.detections.length,
      crs: 'EPSG:4326',
    },
    features: result.detections.map((detection) => ({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [detection.ground.longitude, detection.ground.latitude],
      },
      properties: toProperties(detection, baseMs),
    })),
  };
}

/** Column order of the CSV export. */
export const CSV_COLUMNS = [
  'id',
  'object_class',
  'confidence',
  'damage_grade',
  'frame_index',
  'timestamp_sec',
  'timestamp_iso',
  'latitude',
  'longitude',
  'position_uncertainty_m',
  'slant_range_m',
  'bbox_x',
  'bbox_y',
  'bbox_width',
  'bbox_height',
] as const;

/**
 * Escape a single CSV field.
 *
 * Any field containing a delimiter, quote or newline is quoted and its internal
 * quotes doubled, per RFC 4180. Without this, a class name or id containing a
 * comma would silently shift every later column.
 */
export function escapeCsvField(value: string | number): string {
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Serialise located detections as an RFC 4180 CSV document. */
export function toCsv(result: AssessmentResult, capturedAt: string): string {
  const baseMs = parseCapturedAtMs(capturedAt);
  const rows: string[] = [CSV_COLUMNS.join(',')];

  for (const detection of result.detections) {
    const properties = toProperties(detection, baseMs);
    rows.push(
      [
        properties.id,
        properties.objectClass,
        properties.confidence,
        properties.damageGrade,
        properties.frameIndex,
        properties.timestampSec,
        properties.timestampIso,
        detection.ground.latitude,
        detection.ground.longitude,
        properties.positionUncertaintyM,
        properties.slantRangeM,
        properties.bboxX,
        properties.bboxY,
        properties.bboxWidth,
        properties.bboxHeight,
      ]
        .map(escapeCsvField)
        .join(','),
    );
  }

  // Trailing newline keeps POSIX tools and spreadsheet importers happy.
  return `${rows.join('\r\n')}\r\n`;
}

/**
 * A plain-text incident briefing summarising the run.
 *
 * Intended to be read aloud on a radio net, so it leads with the actions and
 * keeps each line short.
 */
export function toBriefing(result: AssessmentResult): string {
  const lines: string[] = [
    `AEGIS incident briefing - mission ${result.missionId}`,
    `Generated ${result.generatedAt}`,
    '',
    'PRIORITY SECTORS',
  ];

  for (const item of result.priorities.slice(0, 5)) {
    lines.push(`  ${item.rank}. ${item.sectorName} - ${item.urgency.toUpperCase()} (${item.riskScore}/100)`);
    lines.push(`     ${item.rationale}`);
  }

  lines.push('', 'DEPLOYMENTS');
  if (result.plan.assignments.length === 0) {
    lines.push('  None generated.');
  }
  for (const assignment of result.plan.assignments) {
    lines.push(`  - ${assignment.rationale}`);
  }

  if (result.plan.unmetNeeds.length > 0) {
    lines.push('', 'UNCOVERED - REQUEST MUTUAL AID');
    for (const need of result.plan.unmetNeeds) {
      lines.push(`  - ${need.sectorName}: ${need.reason}`);
    }
  }

  if (result.accuracy) {
    lines.push(
      '',
      'GEOREFERENCING ACCURACY',
      `  Mean positional error ${result.accuracy.meanPositionalErrorM} m over ${result.accuracy.samples} control points.`,
      `  Target ${result.accuracy.targetMeanErrorM} m: ${result.accuracy.meetsTargetMeanError ? 'MET' : 'NOT MET'}.`,
    );
  }

  return `${lines.join('\n')}\n`;
}
