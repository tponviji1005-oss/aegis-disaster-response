/**
 * POST /api/mission/assess
 *
 * Accepts a mission payload from a ground station and returns the full
 * assessment: georeferenced detections, per-sector observations, the ranked
 * priority queue, the deployment plan and the agent trace.
 *
 * Security posture for this route:
 *   - the body size is capped before parsing, so an oversized upload is
 *     rejected rather than buffered;
 *   - every field is validated and range-checked by `assessmentInputSchema`;
 *   - callers are rate limited per client IP;
 *   - internal error details are logged but never returned, so a malformed
 *     payload cannot be used to probe the server.
 */

import { NextResponse } from 'next/server';
import { runAssessment } from '@/lib/agents/orchestrator';
import { assessmentInputSchema, formatIssues } from '@/lib/schema';
import { checkRateLimit, clientKey } from '@/lib/rate-limit';

/** Largest request body accepted, bytes. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export const runtime = 'nodejs';
/** The assessment is a pure function of its input: never cache the response. */
export const dynamic = 'force-dynamic';

function jsonError(status: number, error: string, details?: string[]): NextResponse {
  return NextResponse.json({ error, ...(details ? { details } : {}) }, { status });
}

export async function POST(request: Request): Promise<NextResponse> {
  const limit = checkRateLimit(clientKey(request.headers));
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(limit.resetSeconds) } },
    );
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return jsonError(415, 'Content-Type must be application/json.');
  }

  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return jsonError(413, 'Mission payload is too large.');
  }

  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return jsonError(413, 'Mission payload is too large.');
    }
    raw = JSON.parse(text);
  } catch {
    return jsonError(400, 'Request body is not valid JSON.');
  }

  const parsed = assessmentInputSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonError(422, 'Mission payload failed validation.', formatIssues(parsed.error));
  }

  try {
    const result = runAssessment(parsed.data);
    return NextResponse.json(result, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'X-RateLimit-Remaining': String(limit.remaining),
      },
    });
  } catch (error) {
    // Log for the operator; return nothing that describes the internals.
    console.error('[assess] pipeline failure', error);
    return jsonError(500, 'Assessment failed. The mission payload was not processed.');
  }
}

/** Reject every other method explicitly rather than falling through to 404. */
export async function GET(): Promise<NextResponse> {
  return jsonError(405, 'Use POST with a mission payload.');
}
