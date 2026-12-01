/**
 * Agent orchestrator.
 *
 * Runs the four specialised agents in dependency order and records a trace of
 * what each one concluded. The trace is a first-class output, not logging: it
 * is what the operator reads to decide whether to trust the plan.
 *
 * The chain is deliberately linear and synchronous. Every stage is a pure
 * function of the previous stage's output, so a run is reproducible and any
 * stage can be tested on its own.
 */

import type {
  AgentTraceEntry,
  AssessmentResult,
  GeospatialContext,
  MissionMetadata,
  RawDetection,
} from '../types';
import {
  evaluateGeoreferencingAccuracy,
  georeferenceDetections,
  type GroundTruthPoint,
} from '../georef';
import { lowConfidenceSectors, runVisionAgent } from './vision';
import { runSpatialAgent } from './spatial';
import { runPriorityAgent } from './priority';
import { runPlannerAgent } from './planner';

export interface AssessmentInput {
  mission: MissionMetadata;
  detections: RawDetection[];
  context: GeospatialContext;
  /** Optional surveyed control points used to score georeferencing accuracy. */
  groundTruth?: GroundTruthPoint[];
}

/** Monotonic clock, falling back to Date.now where performance is unavailable. */
function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Run the full assessment pipeline.
 *
 * @param input       Mission telemetry, detections and geospatial context.
 * @param generatedAt ISO timestamp stamped on the result. Injected so that
 *                    tests and reruns are deterministic.
 */
export function runAssessment(
  input: AssessmentInput,
  generatedAt: string = new Date().toISOString(),
): AssessmentResult {
  const { mission, detections, context, groundTruth } = input;
  const trace: AgentTraceEntry[] = [];

  // Stage 0: georeferencing. Not an agent, but the step every agent depends on.
  const geoStart = now();
  const { located, skipped } = georeferenceDetections(detections, mission);
  const accuracy = groundTruth?.length
    ? evaluateGeoreferencingAccuracy(located, groundTruth)
    : null;

  const geoFindings = [
    `${located.length} of ${detections.length} detections projected onto the ground plane.`,
  ];
  if (skipped.length > 0) {
    geoFindings.push(
      `${skipped.length} detection(s) dropped because no reliable position could be computed, rather than being given an estimated coordinate.`,
    );
  }
  if (accuracy) {
    geoFindings.push(
      `Mean positional error ${accuracy.meanPositionalErrorM} m across ${accuracy.samples} control points (target ${accuracy.targetMeanErrorM} m): ${accuracy.meetsTargetMeanError ? 'within requirement' : 'outside requirement'}.`,
    );
  }
  trace.push({
    agent: 'vision',
    title: 'Georeferencing',
    findings: geoFindings,
    durationMs: round2(now() - geoStart),
  });

  // Stage 1: vision agent.
  const visionStart = now();
  const observations = runVisionAgent(located, context.sectors);
  const weak = lowConfidenceSectors(observations);
  const visionFindings = observations
    .filter((observation) => observation.rationale.length > 0)
    .map((observation) => observation.rationale);
  if (weak.length > 0) {
    visionFindings.push(
      `Detections in ${weak.join(', ')} fall below the confidence threshold and are flagged for confirmation on arrival.`,
    );
  }
  trace.push({
    agent: 'vision',
    title: 'Image interpretation and damage assessment',
    findings: visionFindings,
    durationMs: round2(now() - visionStart),
  });

  // Stage 2: spatial agent.
  const spatialStart = now();
  const assessments = runSpatialAgent(context);
  trace.push({
    agent: 'spatial',
    title: 'Spatial reasoning and accessibility',
    findings: assessments.map((assessment) => assessment.rationale),
    durationMs: round2(now() - spatialStart),
  });

  // Stage 3: priority agent.
  const priorityStart = now();
  const priorities = runPriorityAgent(context.sectors, observations, assessments);
  trace.push({
    agent: 'priority',
    title: 'Risk scoring and prioritisation',
    findings: priorities.map((item) => `#${item.rank} ${item.rationale}`),
    durationMs: round2(now() - priorityStart),
  });

  // Stage 4: planner agent.
  const plannerStart = now();
  const plan = runPlannerAgent(
    priorities,
    context.sectors,
    observations,
    assessments,
    context.resources,
  );
  trace.push({
    agent: 'planner',
    title: 'Resource deployment plan',
    findings: [...plan.assignments.map((a) => a.rationale), plan.summary],
    durationMs: round2(now() - plannerStart),
  });

  return {
    missionId: mission.missionId,
    generatedAt,
    detections: located,
    observations,
    assessments,
    priorities,
    plan,
    trace,
    accuracy,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
