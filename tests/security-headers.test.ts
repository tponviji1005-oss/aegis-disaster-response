import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config.mjs';

async function headerMap(): Promise<Map<string, string>> {
  const rules = (await nextConfig.headers?.()) ?? [];
  const global = rules.find((rule) => rule.source === '/:path*');
  return new Map((global?.headers ?? []).map((h) => [h.key, h.value]));
}

describe('security headers', () => {
  it('sends every hardening header on every route', async () => {
    const headers = await headerMap();
    expect(Object.fromEntries(headers)).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Content-Security-Policy':
        "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
    });
  });

  it('does not advertise the framework in responses', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
