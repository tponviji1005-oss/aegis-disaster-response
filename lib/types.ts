/**
 * Shared domain types for the AEGIS disaster assessment pipeline.
 *
 * The pipeline is a chain of pure transformations:
 *   RawDetection[] + UavTelemetry  ->  GeoreferencedDetection[]
 *                                  ->  DamageObservation[]      (vision agent)
 *                                  ->  SectorAssessment[]       (spatial agent)
 *                                  ->  PriorityRanking          (priority agent)
 *                                  ->  ResponsePlan             (planner agent)
 *
 * Keeping every stage serialisable makes the whole run exportable as an audit
 * trail, which is what makes the recommendations explainable.
 */

/** Object classes the detector is trained to recognise in UAV imagery. */
export const OBJECT_CLASSES = [
  'person',
  'vehicle',
  'building',
  'boat',
  'road_blockage',
] as const;

export type ObjectClass = (typeof OBJECT_CLASSES)[number];

/** Qualitative damage grade assigned to a structure or sector. */
export const DAMAGE_GRADES = ['none', 'minor', 'moderate', 'severe', 'destroyed'] as const;
export type DamageGrade = (typeof DAMAGE_GRADES)[number];

/** A bounding box in pixel coordinates, origin at the top-left of the frame. */
export interface BoundingBox {
  /** Left edge, pixels. */
  x: number;
  /** Top edge, pixels. */
  y: number;
  /** Width, pixels. */
  width: number;
  /** Height, pixels. */
  height: number;
}

/** A single detection emitted by the inference pipeline for one frame. */
export interface RawDetection {
  /** Stable id, unique within a mission. */
  id: string;
  frameIndex: number;
  /** Seconds since the start of the UAV video. */
  timestampSec: number;
  objectClass: ObjectClass;
  /** Detector confidence in [0, 1]. */
  confidence: number;
  bbox: BoundingBox;
  /**
   * Optional per-detection damage grade produced by the damage-classification
   * head. Only meaningful for `building` and `road_blockage`.
   */
  damageGrade?: DamageGrade;
}

/** Pinhole camera intrinsics, in pixels, for the frame size given. */
export interface CameraIntrinsics {
  /** Focal length along x, pixels. */
  fx: number;
  /** Focal length along y, pixels. */
  fy: number;
  /** Principal point x, pixels. */
  cx: number;
  /** Principal point y, pixels. */
  cy: number;
  imageWidth: number;
  imageHeight: number;
}

/**
 * Camera orientation in degrees, in the standard UAV gimbal convention.
 *
 * - `yaw`   0 = camera points to true north, increasing clockwise.
 * - `pitch` 0 = camera points at the horizon, -90 = straight down (nadir).
 * - `roll`  0 = horizon level, positive = clockwise as seen by the camera.
 */
export interface CameraOrientation {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/** GNSS fix and platform state for one video frame. */
export interface UavTelemetry {
  frameIndex: number;
  timestampSec: number;
  latitude: number;
  longitude: number;
  /** Height of the camera above the ground being imaged, metres. */
  altitudeAglM: number;
  orientation: CameraOrientation;
}

/** Everything needed to georeference a mission's detections. */
export interface MissionMetadata {
  missionId: string;
  /** ISO 8601 timestamp of video frame 0. */
  capturedAt: string;
  area: string;
  disasterType: 'flood' | 'earthquake' | 'cyclone' | 'landslide';
  intrinsics: CameraIntrinsics;
  telemetry: UavTelemetry[];
}

/** A ground coordinate estimated from an image detection. */
export interface GroundPoint {
  latitude: number;
  longitude: number;
  /**
   * Estimated 1-sigma horizontal uncertainty in metres, propagated from GNSS
   * and attitude error. Used to report expected positional accuracy.
   */
  uncertaintyM: number;
}

/** A detection with its real-world position resolved. */
export interface GeoreferencedDetection extends RawDetection {
  ground: GroundPoint;
  /** Slant distance from the camera to the ground point, metres. */
  slantRangeM: number;
}

/** Static geospatial context supplied with the mission. */
export interface CriticalFacility {
  id: string;
  name: string;
  kind: 'hospital' | 'shelter' | 'fire_station' | 'depot' | 'school';
  latitude: number;
  longitude: number;
  /** People the facility can take in, where applicable. */
  capacity?: number;
}

export interface RoadSegment {
  id: string;
  name: string;
  /** [lon, lat] pairs, GeoJSON order. */
  path: Array<[number, number]>;
  status: 'open' | 'partially_flooded' | 'impassable';
}

export interface Sector {
  id: string;
  name: string;
  /** Centroid, used for distance reasoning. */
  latitude: number;
  longitude: number;
  /** Resident population, from census or gridded population data. */
  population: number;
  /** Nominal radius of the sector, metres. Detections inside it are assigned to it. */
  radiusM: number;
}

export interface ResponseResource {
  id: string;
  kind: 'rescue_boat' | 'medical_team' | 'heavy_rescue' | 'supply_truck' | 'drone';
  /** How many people this unit can handle per deployment. */
  capacity: number;
  /** Where the unit is staged right now. */
  latitude: number;
  longitude: number;
  available: boolean;
}

export interface GeospatialContext {
  sectors: Sector[];
  facilities: CriticalFacility[];
  roads: RoadSegment[];
  resources: ResponseResource[];
}

/* ------------------------------------------------------------------ */
/* Agent outputs                                                       */
/* ------------------------------------------------------------------ */

/** Vision agent: what the imagery shows, aggregated per sector. */
export interface DamageObservation {
  sectorId: string;
  peopleDetected: number;
  vehiclesDetected: number;
  buildingsDetected: number;
  boatsDetected: number;
  blockagesDetected: number;
  /** Worst damage grade observed on any structure in the sector. */
  worstDamageGrade: DamageGrade;
  /** Mean damage grade over structures, mapped onto [0, 1]. */
  structuralDamageIndex: number;
  /** Mean detector confidence across the sector's detections, [0, 1]. */
  meanConfidence: number;
  /** Human-readable justification for this observation. */
  rationale: string;
}

/** Spatial agent: how reachable the sector is and what is nearby. */
export interface SectorAssessment {
  sectorId: string;
  nearestHospital: { facilityId: string; name: string; distanceKm: number } | null;
  nearestShelter: { facilityId: string; name: string; distanceKm: number } | null;
  /** 0 = unreachable, 1 = fully reachable by road. */
  accessibilityScore: number;
  /** Names of road segments serving the sector that are not open. */
  blockedRoutes: string[];
  /** True when every serving road is impassable. */
  isolated: boolean;
  rationale: string;
}

/** Priority agent: the ranked work queue. */
export interface PriorityItem {
  rank: number;
  sectorId: string;
  sectorName: string;
  /** Composite risk score in [0, 100]. */
  riskScore: number;
  /** Per-factor contributions, so the score can be audited. */
  factors: {
    lifeExposure: number;
    structuralDamage: number;
    accessDifficulty: number;
    populationDensity: number;
  };
  urgency: 'critical' | 'high' | 'moderate' | 'low';
  rationale: string;
}

/** Planner agent: what to send where. */
export interface ResourceAssignment {
  resourceId: string;
  resourceKind: ResponseResource['kind'];
  sectorId: string;
  sectorName: string;
  /** Great-circle distance from the resource's staging point, km. */
  distanceKm: number;
  /** Rough travel time at a disaster-degraded average speed, minutes. */
  etaMinutes: number;
  rationale: string;
}

export interface ResponsePlan {
  assignments: ResourceAssignment[];
  /** Sectors that ranked high but had no resource left to assign. */
  unmetNeeds: Array<{ sectorId: string; sectorName: string; reason: string }>;
  summary: string;
}

/** One step of the agent chain, retained so the UI can show the reasoning. */
export interface AgentTraceEntry {
  agent: 'vision' | 'spatial' | 'priority' | 'planner';
  title: string;
  /** Short, human-readable lines describing what the agent concluded and why. */
  findings: string[];
  /** Milliseconds the stage took, for the efficiency story. */
  durationMs: number;
}

/** The complete output of one assessment run. */
export interface AssessmentResult {
  missionId: string;
  generatedAt: string;
  detections: GeoreferencedDetection[];
  observations: DamageObservation[];
  assessments: SectorAssessment[];
  priorities: PriorityItem[];
  plan: ResponsePlan;
  trace: AgentTraceEntry[];
  accuracy: GeoreferencingAccuracy | null;
}

/** Result of comparing estimated ground points against survey ground truth. */
export interface GeoreferencingAccuracy {
  samples: number;
  meanPositionalErrorM: number;
  medianPositionalErrorM: number;
  p90PositionalErrorM: number;
  maxPositionalErrorM: number;
  /** True when the mean error meets the 10 m mission requirement. */
  meetsTargetMeanError: boolean;
  targetMeanErrorM: number;
}
