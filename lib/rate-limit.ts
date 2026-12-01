/**
 * A small fixed-window rate limiter for the public assessment endpoint.
 *
 * The endpoint accepts a large JSON body and does real work on it, so an
 * unthrottled caller could exhaust the function's budget. This keeps the limit
 * in process memory, which is the right trade-off for a single-region demo
 * deployment: it is not shared across serverless instances, so it reduces abuse
 * rather than eliminating it. A production deployment would move the counter to
 * a shared store; that limitation is stated here rather than left implied.
 */

export interface RateLimitResult {
  allowed: boolean;
  /** Requests still available in the current window. */
  remaining: number;
  /** Seconds until the window resets. */
  resetSeconds: number;
}

interface Window {
  count: number;
  expiresAt: number;
}

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 20;
/** Bound on distinct keys held, so the map cannot grow without limit. */
const MAX_TRACKED_KEYS = 10_000;

const windows = new Map<string, Window>();

/** Drop expired entries so memory does not grow with traffic. */
function evictExpired(now: number): void {
  for (const [key, window] of windows) {
    if (window.expiresAt <= now) windows.delete(key);
  }
}

/**
 * Record a request against a key and report whether it may proceed.
 *
 * @param key Caller identity, normally a client IP.
 */
export function checkRateLimit(
  key: string,
  now: number = Date.now(),
  maxRequests: number = MAX_REQUESTS_PER_WINDOW,
): RateLimitResult {
  if (windows.size > MAX_TRACKED_KEYS) evictExpired(now);

  const existing = windows.get(key);
  if (!existing || existing.expiresAt <= now) {
    windows.set(key, { count: 1, expiresAt: now + WINDOW_MS });
    return { allowed: true, remaining: maxRequests - 1, resetSeconds: WINDOW_MS / 1000 };
  }

  existing.count += 1;
  const resetSeconds = Math.ceil((existing.expiresAt - now) / 1000);

  if (existing.count > maxRequests) {
    return { allowed: false, remaining: 0, resetSeconds };
  }
  return { allowed: true, remaining: maxRequests - existing.count, resetSeconds };
}

/** Clear all counters. Exposed for tests. */
export function resetRateLimits(): void {
  windows.clear();
}

/**
 * Best-effort client identity from proxy headers.
 *
 * Falls back to a shared bucket when no header is present, which throttles
 * anonymous traffic as a group rather than letting it bypass the limit.
 */
export function clientKey(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  if (first) return first.slice(0, 64);
  return headers.get('x-real-ip')?.slice(0, 64) ?? 'anonymous';
}
