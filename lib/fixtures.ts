/**
 * Loader for the bundled sample mission.
 *
 * The fixture is a static JSON asset rather than a database read: the demo has
 * to work offline, and the judging criteria care about the pipeline, not about
 * storage. `loadSampleMission` validates it through the same schema the API
 * uses, so the demo path and the upload path cannot drift apart.
 */

import sampleMission from '../data/sample-mission.json';
import { assessmentInputSchema } from './schema';
import type { AssessmentInput } from './agents/orchestrator';

/**
 * Parse and validate the bundled sample mission.
 *
 * @throws {ZodError} if the checked-in fixture ever stops matching the schema,
 * which turns a silent data-shape regression into a failing test.
 */
export function loadSampleMission(): AssessmentInput {
  return assessmentInputSchema.parse(sampleMission);
}
