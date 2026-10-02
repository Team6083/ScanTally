import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('rate limiting', () => {
  it('returns 429 after the invalid-token threshold (10/min) is exceeded', async () => {
    const attempt = () =>
      SELF.fetch('https://example.com/api/scan/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' },
        body: JSON.stringify({ token: 'bad-token', deviceId: 'device-1', scannerName: 'Alice' }),
      });

    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      statuses.push((await attempt()).status);
    }

    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(404));
    expect(statuses.slice(10)).toEqual(Array(2).fill(429));
  });
});
