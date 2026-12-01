/**
 * Runtime validation for every external input.
 *
 * Mission payloads arrive over the network from a ground station, so they are
 * untrusted: each field is range-checked here before it reaches the pipeline.
 * This is what stops a malformed or hostile payload from producing a plausible
 * but wrong set of coordinates, and it keeps the TypeScript types honest at the
 * boundary where the compiler cannot help.
 */

import { z } from 'zod';
import { DAMAGE_GRADES, OBJECT_CLASSES } from './types';

/** Upper bound on detections accepted in one request, to cap the work done. */
export const MAX_DETECTIONS = 20_000;
/** Upper bound on telemetry samples accepted in one request. */
export const MAX_TELEMETRY_SAMPLES = 20_000;
/** Upper bound on each geospatial collection. */
export const MAX_CONTEXT_ITEMS = 2_000;

const finite = z.number().finite();

const latitude = finite.min(-90).max(90);
const longitude = finite.min(-180).max(180);

/** Identifiers are echoed into exports and the UI, so keep them conservative. */
const identifier = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Identifiers may contain letters, digits and . _ : - only.');

const label = z.string().trim().min(1).max(120);

export const boundingBoxSchema = z.object({
  x: finite.min(-10_000).max(100_000),
  y: finite.min(-10_000).max(100_000),
  width: finite.positive().max(100_000),
  height: finite.positive().max(100_000),
});

export const rawDetectionSchema = z.object({
  id: identifier,
  frameIndex: z.number().int().min(0).max(10_000_000),
  timestampSec: finite.min(0).max(86_400),
  objectClass: z.enum(OBJECT_CLASSES),
  confidence: finite.min(0).max(1),
  bbox: boundingBoxSchema,
  damageGrade: z.enum(DAMAGE_GRADES).optional(),
});

export const cameraIntrinsicsSchema = z.object({
  fx: finite.positive().max(100_000),
  fy: finite.positive().max(100_000),
  cx: finite.min(0).max(100_000),
  cy: finite.min(0).max(100_000),
  imageWidth: z.number().int().positive().max(100_000),
  imageHeight: z.number().int().positive().max(100_000),
});

export const cameraOrientationSchema = z.object({
  yawDeg: finite.min(-360).max(360),
  pitchDeg: finite.min(-180).max(180),
  rollDeg: finite.min(-180).max(180),
});

export const uavTelemetrySchema = z.object({
  frameIndex: z.number().int().min(0).max(10_000_000),
  timestampSec: finite.min(0).max(86_400),
  latitude,
  longitude,
  // A UAV below 1 m AGL cannot be imaging usefully; above 10 km is not a UAV.
  altitudeAglM: finite.min(1).max(10_000),
  orientation: cameraOrientationSchema,
});

export const missionMetadataSchema = z.object({
  missionId: identifier,
  capturedAt: z.string().datetime({ offset: true }),
  area: label,
  disasterType: z.enum(['flood', 'earthquake', 'cyclone', 'landslide']),
  intrinsics: cameraIntrinsicsSchema,
  telemetry: z.array(uavTelemetrySchema).min(1).max(MAX_TELEMETRY_SAMPLES),
});

export const sectorSchema = z.object({
  id: identifier,
  name: label,
  latitude,
  longitude,
  population: z.number().int().min(0).max(100_000_000),
  radiusM: finite.positive().max(100_000),
});

export const criticalFacilitySchema = z.object({
  id: identifier,
  name: label,
  kind: z.enum(['hospital', 'shelter', 'fire_station', 'depot', 'school']),
  latitude,
  longitude,
  capacity: z.number().int().min(0).max(1_000_000).optional(),
});

export const roadSegmentSchema = z.object({
  id: identifier,
  name: label,
  path: z.array(z.tuple([longitude, latitude])).min(2).max(10_000),
  status: z.enum(['open', 'partially_flooded', 'impassable']),
});

export const responseResourceSchema = z.object({
  id: identifier,
  kind: z.enum(['rescue_boat', 'medical_team', 'heavy_rescue', 'supply_truck', 'drone']),
  capacity: z.number().int().min(0).max(100_000),
  latitude,
  longitude,
  available: z.boolean(),
});

export const geospatialContextSchema = z.object({
  sectors: z.array(sectorSchema).min(1).max(MAX_CONTEXT_ITEMS),
  facilities: z.array(criticalFacilitySchema).max(MAX_CONTEXT_ITEMS),
  roads: z.array(roadSegmentSchema).max(MAX_CONTEXT_ITEMS),
  resources: z.array(responseResourceSchema).max(MAX_CONTEXT_ITEMS),
});

export const groundTruthPointSchema = z.object({
  detectionId: identifier,
  latitude,
  longitude,
});

/** The complete payload accepted by the assessment endpoint. */
export const assessmentInputSchema = z.object({
  mission: missionMetadataSchema,
  detections: z.array(rawDetectionSchema).max(MAX_DETECTIONS),
  context: geospatialContextSchema,
  groundTruth: z.array(groundTruthPointSchema).max(MAX_DETECTIONS).optional(),
});

export type AssessmentInputPayload = z.infer<typeof assessmentInputSchema>;

/** Flatten a Zod error into short, safe messages for an API response. */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues
    .slice(0, 25)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
}
