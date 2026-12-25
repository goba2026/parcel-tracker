import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { TTL_DELIVERED, TTL_NORMAL, TTL_NO_DATA } from '../src/cache';
import { FAKE, FakeKV, call, jsonResponse, makeEnv, mockFetch, post } from './helpers';
import {
  DHL_NUMBER,
  dhlDelivered,
  dhlFailure,
  dhlInTransit,
  dhlOutForDelivery,
  ship24Customs,
  ship24Delivered,
  ship24NoData,
  ship24Returned,
} from './fixtures';

const USPS = '9400100000000000000000';
const NOW = new Date('2026-12-07T12:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const upstreamShip24 = (body: unknown = ship24Customs, status = 200) =>
  mockFetch(() => jsonResponse(body, status));

describe('auth', () => {
  it('rejects a missing passphrase', async () => {
    const m = upstreamShip24();
    const { res, body } = await call(post({ number: USPS }, { pass: null }), makeEnv());
    expect(res.status).toBe(401);
    expect(body.error.code).toBe('unauthorized');
    expect(m.calls).toHaveLength(0);
  });

  it('rejects a wrong passphrase without calling any courier', async () => {
    const m = upstreamShip24();
    const { res, body } = await call(post({ number: USPS }, { pass: 'nope' }), makeEnv());
    expect(res.status).toBe(401);
    expect(body.error.code).toBe('unauthorized');
    expect(m.calls).toHaveLength(0);
  });

  it('rejects a passphrase that only shares a prefix or differs in length', async () => {
    upstreamShip24();
    const env = makeEnv();
    for (const pass of [FAKE.pass.slice(0, -1), FAKE.pass + 'x', '']) {
      expect((await call(post({ number: USPS }, { pass }), env)).res.status).toBe(401);
    }
  });

  it('accepts the right passphrase', async () => {
    upstreamShip24();
    const { res } = await call(post({ number: USPS }), makeEnv());
    expect(res.status).toBe(200);
  });

  it('fails closed when APP_PASSPHRASE is not configured, with no details', async () => {
    const m = upstreamShip24();
    for (const missing of [undefined, '']) {
      const { res, body, text } = await call(post({ number: USPS }, { pass: '' }), makeEnv({ APP_PASSPHRASE: missing }));
      expect(res.status).toBe(500);
      expect(body.error.code).toBe('misconfigured');
      expect(text).not.toMatch(/APP_PASSPHRASE|passphrase/i);
    }
    expect(m.calls).toHaveLength(0);
  });
});

describe('request validation', () => {
  const env = () => makeEnv();
  it('requires a JSON content type', async () => {
    const req = new Request('https://app.example.test/track', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-Passphrase': FAKE.pass },
      body: JSON.stringify({ number: USPS }),
    });
    const { res, body } = await call(req, env());
    expect(res.status).toBe(415);
    expect(body.error.code).toBe('unsupported_media_type');
  });

  it('accepts a JSON content type with a charset', async () => {
    upstreamShip24();
    const { res } = await call(post({ number: USPS }, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }), env());
    expect(res.status).toBe(200);
  });

  it('rejects bodies over 2 KB (declared and streamed)', async () => {
    const big = JSON.stringify({ number: USPS, pad: 'x'.repeat(3000) });
    const a = await call(post(null, { raw: big }), env());
    expect(a.res.status).toBe(413);
    const noLength = new Request('https://app.example.test/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Passphrase': FAKE.pass },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(big));
          c.close();
        },
      }),
      // @ts-expect-error Node needs this for stream bodies
      duplex: 'half',
    });
    const b = await call(noLength, env());
    expect(b.res.status).toBe(413);
  });

  it.each([
    ['not json', '{nope'],
    ['an array', '[]'],
    ['null', 'null'],
  ])('rejects %s', async (_n, raw) => {
    const { res, body } = await call(post(null, { raw }), env());
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('invalid_json');
  });

  it.each([
    ['missing number', {}],
    ['number is not text', { number: 12345678 }],
    ['too short', { number: 'AB12' }],
    ['too long', { number: 'A'.repeat(41) }],
    ['bad characters', { number: 'ABC123/../x' }],
    ['only separators', { number: ' - - ' }],
  ])('rejects %s', async (_n, payload) => {
    const m = upstreamShip24();
    const { res, body } = await call(post(payload), env());
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('invalid_number');
    expect(m.calls).toHaveLength(0);
  });

  it('rejects a bad carrier or force type', async () => {
    expect((await call(post({ number: USPS, carrier: 5 }), env())).body.error.code).toBe('invalid_carrier');
    expect((await call(post({ number: USPS, force: 'yes' }), env())).body.error.code).toBe('invalid_request');
  });

  it('normalizes the number (spaces, dashes, lower case)', async () => {
    const m = upstreamShip24();
    const { body } = await call(post({ number: ' 9400-1000 0000 0000 0000 00 ' }), env());
    expect(body.number).toBe(USPS);
    expect(JSON.parse(String(m.calls[0]!.init.body)).trackingNumber).toBe(USPS);
  });

  it('uses 404 for other paths and 405 for other methods', async () => {
    const e = env();
    const other = await worker.fetch(new Request('https://app.example.test/nope', { method: 'POST' }), e);
    expect(other.status).toBe(404);
    const get = await worker.fetch(new Request('https://app.example.test/track'), e);
    expect(get.status).toBe(405);
    expect(get.headers.get('Allow')).toContain('POST');
  });

  it('hands other paths to the static assets binding when present', async () => {
    const assets = { fetch: vi.fn(async () => new Response('<html>')) };
    const res = await worker.fetch(new Request('https://app.example.test/'), makeEnv({ ASSETS: assets }));
    expect(await res.text()).toBe('<html>');
    expect(assets.fetch).toHaveBeenCalledOnce();
  });
});

describe('DHL route', () => {
  it('routes a DHL-looking number to DHL and maps the answer', async () => {
    const m = mockFetch(() => jsonResponse(dhlInTransit));
    const { res, body } = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(res.status).toBe(200);

    const c = m.calls[0]!;
    expect(c.url).toBe(`https://api-eu.dhl.com/track/shipments?trackingNumber=${DHL_NUMBER}`);
    expect((c.init.headers as Record<string, string>)['DHL-API-Key']).toBe(FAKE.dhl);
    expect((c.init.headers as Record<string, string>).Accept).toBe('application/json');

    expect(body.source).toBe('dhl-api');
    expect(body.carrier).toBe('dhl');
    expect(body.status).toBe('in_transit');
    expect(body.lastEvent).toBe('Shipment has departed from a DHL facility in Leipzig');
    expect(body.location).toBe('Leipzig, DE');
    expect(body.eta).toBe('2026-11-24');
    expect(body.events).toHaveLength(3); // duplicate of the status object is merged
    expect(body.events[0].at > body.events[1].at).toBe(true); // newest first
    expect(body.fetchedAt).toBe(NOW.toISOString());
    expect(body.needsAction).toEqual([]);
  });

  it('honours carrier: "dhl" even when the number does not look like DHL', async () => {
    const m = mockFetch(() => jsonResponse(dhlInTransit));
    await call(post({ number: USPS, carrier: 'dhl' }), makeEnv());
    expect(m.calls[0]!.url).toContain('api-eu.dhl.com');
  });

  it('routes anything else (including an explicit other carrier) to Ship24', async () => {
    const m = upstreamShip24();
    await call(post({ number: DHL_NUMBER, carrier: 'ups' }), makeEnv());
    expect(m.calls[0]!.url).toContain('api.ship24.com');
  });

  it('detects "out for delivery" from event text', async () => {
    mockFetch(() => jsonResponse(dhlOutForDelivery));
    const { body } = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(body.status).toBe('out_for_delivery');
  });

  it('maps delivered', async () => {
    mockFetch(() => jsonResponse(dhlDelivered));
    const { body } = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(body.status).toBe('delivered');
    expect(body.needsAction).toEqual([]);
  });

  it('maps failure to exception and flags the missed delivery, linking the official page', async () => {
    mockFetch(() => jsonResponse(dhlFailure));
    const { body } = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(body.status).toBe('exception');
    expect(body.needsAction.map((a: { kind: string }) => a.kind)).toEqual(['delivery_attempted']);
    expect(body.needsAction[0].url).toContain('dhl.com');
  });

  it.each([401, 403])('turns DHL %i into a clear "key not active" error', async (status) => {
    mockFetch(() => jsonResponse({ title: 'Unauthorized' }, status));
    const { res, body, text } = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(res.status).toBe(502);
    expect(body.error.code).toBe('dhl_key_not_active');
    expect(body.error.message).toMatch(/activate/i);
    expect(text).not.toContain(FAKE.dhl);
  });

  it('maps DHL 404 to not_found, and an empty shipments list too', async () => {
    mockFetch(() => jsonResponse({ title: 'No result found' }, 404));
    const a = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(a.res.status).toBe(404);
    expect(a.body.error.code).toBe('not_found');
    mockFetch(() => jsonResponse({ shipments: [] }));
    const b = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(b.body.error.code).toBe('not_found');
  });

  it('does not count DHL calls against the Ship24 quota', async () => {
    mockFetch(() => jsonResponse(dhlInTransit));
    const env = makeEnv();
    await call(post({ number: DHL_NUMBER }), env);
    expect([...env.CACHE.store.keys()].some((k) => k.startsWith('ship24:calls'))).toBe(false);
  });

  it('maps other DHL failures without leaking details', async () => {
    mockFetch(() => new Response('internal stack trace here', { status: 500 }));
    const { res, body, text } = await call(post({ number: DHL_NUMBER }), makeEnv());
    expect(res.status).toBe(502);
    expect(body.error.code).toBe('upstream_error');
    expect(text).not.toContain('stack trace');
  });
});

describe('Ship24 route', () => {
  it('calls /tracking/search with a bearer key and maps a multi-event result', async () => {
    const m = upstreamShip24();
    const { res, body } = await call(post({ number: USPS }), makeEnv());
    expect(res.status).toBe(200);

    const c = m.calls[0]!;
    expect(c.url).toBe('https://api.ship24.com/public/v1/tracking/search');
    expect(c.init.method).toBe('POST');
    expect((c.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${FAKE.ship24}`);
    expect(JSON.parse(String(c.init.body))).toEqual({ trackingNumber: USPS });

    expect(body.source).toBe('ship24');
    expect(body.carrier).toBe('usps');
    expect(body.status).toBe('in_transit');
    expect(body.eta).toBe('2026-12-09');
    expect(body.events.map((e: { text: string }) => e.text)).toEqual([
      'Import duties and taxes due before delivery - pay online',
      'Arrived at destination country',
      'Departed from origin airport',
      'Shipment information received',
    ]);
    expect(body.lastEvent).toBe('Import duties and taxes due before delivery - pay online');
    expect(body.location).toBe('London, GB');
    expect(body.needsAction).toHaveLength(1);
    expect(body.needsAction[0].kind).toBe('pay_duties');
    expect(body.needsAction[0].url).toContain('usps.com');
  });

  it('uses /trackers/track when SHIP24_ENDPOINT is "track"', async () => {
    const m = upstreamShip24();
    await call(post({ number: USPS }), makeEnv({ SHIP24_ENDPOINT: 'track' }));
    expect(m.calls[0]!.url).toBe('https://api.ship24.com/public/v1/trackers/track');
  });

  it('maps delivered, and returned-to-sender', async () => {
    upstreamShip24(ship24Delivered);
    const a = await call(post({ number: USPS }), makeEnv());
    expect(a.body.status).toBe('delivered');
    expect(a.body.needsAction).toEqual([]);
    upstreamShip24(ship24Returned);
    const b = await call(post({ number: 'AB123456789GB' }), makeEnv());
    expect(b.body.status).toBe('returned');
    expect(b.body.needsAction[0].kind).toBe('delivery_exception');
  });

  it('returns "unknown" with a friendly note when the courier has no data yet', async () => {
    upstreamShip24(ship24NoData);
    const { res, body } = await call(post({ number: USPS }), makeEnv());
    expect(res.status).toBe(200);
    expect(body.status).toBe('unknown');
    expect(body.lastEvent).toBeUndefined();
    expect(body.events).toEqual([]);
    expect(body.note).toMatch(/hasn't shared any tracking updates/i);
  });

  it('treats an empty trackings list as no data', async () => {
    upstreamShip24({ data: { trackings: [] } });
    const { body } = await call(post({ number: USPS }), makeEnv());
    expect(body.status).toBe('unknown');
  });

  it.each([
    [401, 502, 'ship24_key_invalid'],
    [403, 502, 'ship24_key_invalid'],
    [404, 404, 'not_found'],
    [429, 503, 'courier_busy'],
    [400, 422, 'number_rejected'],
    [500, 502, 'upstream_error'],
  ])('maps Ship24 %i to %i %s', async (up, status, code) => {
    upstreamShip24({ errors: [{ code: 'x', message: 'secret internals' }] }, up);
    const { res, body, text } = await call(post({ number: USPS }), makeEnv());
    expect(res.status).toBe(status);
    expect(body.error.code).toBe(code);
    expect(text).not.toContain('secret internals');
    expect(text).not.toContain(FAKE.ship24);
  });

  it('fails clearly when Ship24 sends junk', async () => {
    mockFetch(() => new Response('<html>oops</html>', { status: 200 }));
    const { res, body } = await call(post({ number: USPS }), makeEnv());
    expect(res.status).toBe(502);
    expect(body.error.code).toBe('upstream_error');
  });

  it('answers 504 courier_timeout after 55 seconds', async () => {
    const m = mockFetch(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const env = makeEnv();
    const pending = call(post({ number: USPS }), env);
    // crypto.subtle (auth) finishes on the real event loop; wait until the courier call is in flight.
    while (m.calls.length === 0) await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(54_000);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    const { res, body } = await pending;
    expect(res.status).toBe(504);
    expect(body.error.code).toBe('courier_timeout');
    // a timeout is never cached
    expect([...env.CACHE.store.keys()].filter((k) => k.startsWith('v1:'))).toEqual([]);
  });

  it('answers 502 when the network call itself fails', async () => {
    mockFetch(() => {
      throw new TypeError('connect failed to https://api.ship24.com');
    });
    const { res, body, text } = await call(post({ number: USPS }), makeEnv());
    expect(res.status).toBe(502);
    expect(body.error.code).toBe('upstream_error');
    expect(text).not.toContain('connect failed');
  });

  it('refuses when the Ship24 key is not configured', async () => {
    const m = upstreamShip24();
    const { res, body } = await call(post({ number: USPS }), makeEnv({ SHIP24_API_KEY: undefined }));
    expect(res.status).toBe(500);
    expect(body.error.code).toBe('misconfigured');
    expect(m.calls).toHaveLength(0);
  });
});

describe('quota guard', () => {
  it('counts each live Ship24 call by UTC month, with a ~40 day expiry', async () => {
    upstreamShip24();
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    await call(post({ number: 'AB123456789GB' }), env);
    expect(env.CACHE.store.get('ship24:calls:2026-12')).toBe('2');
    expect(env.CACHE.ttls.get('ship24:calls:2026-12')).toBe(40 * 86400);
  });

  it('refuses with 429 quota_guard at the limit and makes no upstream call', async () => {
    const m = upstreamShip24();
    const env = makeEnv();
    await env.CACHE.put('ship24:calls:2026-12', '90');
    const { res, body } = await call(post({ number: USPS }), env);
    expect(res.status).toBe(429);
    expect(body.error.code).toBe('quota_guard');
    expect(body.error.message).toMatch(/free plan/i);
    expect(m.calls).toHaveLength(0);
    expect(env.CACHE.store.get('ship24:calls:2026-12')).toBe('90');
  });

  it('allows the 90th call, honours a custom limit, and resets next month', async () => {
    upstreamShip24();
    const env = makeEnv();
    await env.CACHE.put('ship24:calls:2026-12', '89');
    expect((await call(post({ number: USPS }), env)).res.status).toBe(200);
    expect(env.CACHE.store.get('ship24:calls:2026-12')).toBe('90');

    const small = makeEnv({ SHIP24_MONTHLY_LIMIT: '2' });
    await small.CACHE.put('ship24:calls:2026-12', '2');
    expect((await call(post({ number: USPS }), small)).res.status).toBe(429);

    vi.setSystemTime(new Date('2027-01-01T00:00:05Z'));
    expect((await call(post({ number: 'AB123456789GB' }), env)).res.status).toBe(200);
    expect(env.CACHE.store.get('ship24:calls:2027-01')).toBe('1');
  });

  it('serves cached answers even when the quota is used up', async () => {
    const m = upstreamShip24();
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    await env.CACHE.put('ship24:calls:2026-12', '90');
    const { res, body } = await call(post({ number: USPS }), env);
    expect(res.status).toBe(200);
    expect(body.cached).toBe(true);
    expect(m.calls).toHaveLength(1);
  });

  it('falls back to 90 when the limit variable is junk', async () => {
    upstreamShip24();
    const env = makeEnv({ SHIP24_MONTHLY_LIMIT: 'lots' });
    await env.CACHE.put('ship24:calls:2026-12', '90');
    expect((await call(post({ number: USPS }), env)).res.status).toBe(429);
  });

  it('counts a call that later times out or fails (it may still be billed)', async () => {
    upstreamShip24({}, 500);
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    expect(env.CACHE.store.get('ship24:calls:2026-12')).toBe('1');
  });
});

describe('cache', () => {
  const keyOf = (n = USPS) => `v1:ship24:${n}`;

  it('stores the normalized answer with cachedAt under v1:<route>:<NUMBER> and a 2 hour TTL', async () => {
    upstreamShip24();
    const env = makeEnv();
    const { body } = await call(post({ number: USPS }), env);
    expect(body.cached).toBeUndefined();
    const stored = JSON.parse(env.CACHE.store.get(keyOf())!);
    expect(stored.cachedAt).toBe(NOW.toISOString());
    expect(stored.status).toBe('in_transit');
    expect(env.CACHE.ttls.get(keyOf())).toBe(TTL_NORMAL);
    expect(TTL_NORMAL).toBe(7200);
  });

  it('uses a separate key for the DHL route', async () => {
    mockFetch(() => jsonResponse(dhlInTransit));
    const env = makeEnv();
    await call(post({ number: DHL_NUMBER }), env);
    expect(env.CACHE.store.has(`v1:dhl:${DHL_NUMBER}`)).toBe(true);
  });

  it('caches no-data for 15 minutes and delivered for 7 days', async () => {
    upstreamShip24(ship24NoData);
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    expect(env.CACHE.ttls.get(keyOf())).toBe(TTL_NO_DATA);
    expect(TTL_NO_DATA).toBe(900);

    upstreamShip24(ship24Delivered);
    await call(post({ number: 'AB123456789GB' }), env);
    expect(env.CACHE.ttls.get(keyOf('AB123456789GB'))).toBe(TTL_DELIVERED);
    expect(TTL_DELIVERED).toBe(604800);
  });

  it('serves a hit without calling upstream, flagged cached', async () => {
    const m = upstreamShip24();
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    vi.setSystemTime(new Date(NOW.getTime() + 30 * 60_000));
    const { body } = await call(post({ number: USPS }), env);
    expect(body.cached).toBe(true);
    expect(body.cachedAt).toBe(NOW.toISOString());
    expect(body.refreshTooSoon).toBeUndefined();
    expect(m.calls).toHaveLength(1);
  });

  it('ignores force while the cache is under 10 minutes old, and says so', async () => {
    const m = upstreamShip24();
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    vi.setSystemTime(new Date(NOW.getTime() + 9 * 60_000));
    const { body } = await call(post({ number: USPS, force: true }), env);
    expect(body.cached).toBe(true);
    expect(body.refreshTooSoon).toBe(true);
    expect(m.calls).toHaveLength(1);
  });

  it('honours force once the cache is 10 minutes old, and refreshes the entry', async () => {
    const m = upstreamShip24();
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    const later = new Date(NOW.getTime() + 10 * 60_000);
    vi.setSystemTime(later);
    const { body } = await call(post({ number: USPS, force: true }), env);
    expect(body.cached).toBeUndefined();
    expect(body.fetchedAt).toBe(later.toISOString());
    expect(m.calls).toHaveLength(2);
    expect(JSON.parse(env.CACHE.store.get(keyOf())!).cachedAt).toBe(later.toISOString());
  });

  it('never caches key, plan, rate-limit, server or rejected-request errors, nor any DHL error', async () => {
    const env = makeEnv();
    for (const status of [400, 401, 403, 422, 429, 500]) {
      upstreamShip24({}, status);
      await call(post({ number: USPS }), env);
    }
    for (const status of [401, 404]) {
      mockFetch(() => jsonResponse(dhlInTransit, status));
      await call(post({ number: DHL_NUMBER }), env);
    }
    expect([...env.CACHE.store.keys()].filter((k) => k.startsWith('v1:'))).toEqual([]);
  });

  it('remembers a Ship24 "not found" for 15 minutes; Retry asks again after 10', async () => {
    const m = upstreamShip24({}, 404);
    const env = makeEnv();
    const first = await call(post({ number: USPS }), env);
    for (let i = 0; i < 4; i++) {
      const again = await call(post({ number: USPS, force: true }), env);
      expect(again.res.status).toBe(404);
      expect(again.text).toBe(first.text);
    }
    expect((await call(post({ number: USPS }), env)).text).toBe(first.text); // Refresh all: not forced
    expect(m.calls).toHaveLength(1);
    expect(env.CACHE.store.get('ship24:calls:2026-12')).toBe('1');
    expect(env.CACHE.ttls.get(keyOf())).toBe(TTL_NO_DATA);
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 60_000));
    upstreamShip24();
    const known = await call(post({ number: USPS, force: true }), env);
    expect(known.res.status).toBe(200);
    expect((await call(post({ number: USPS }), env)).body.cached).toBe(true);
  });

  it('a "not found" never replaces a good remembered answer', async () => {
    upstreamShip24(ship24Delivered);
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    const before = env.CACHE.store.get(keyOf());
    vi.setSystemTime(new Date(NOW.getTime() + 11 * 60_000));
    upstreamShip24({}, 404);
    expect((await call(post({ number: USPS, force: true }), env)).res.status).toBe(404);
    expect(env.CACHE.store.get(keyOf())).toBe(before);
    expect((await call(post({ number: USPS }), env)).body.status).toBe('delivered');
  });

  it('survives a broken or corrupt cache entry and a failing KV', async () => {
    const m = upstreamShip24();
    const env = makeEnv();
    await env.CACHE.put(keyOf(), '{not json');
    expect((await call(post({ number: USPS }), env)).res.status).toBe(200);
    expect(m.calls).toHaveLength(1);

    const broken = makeEnv({
      CACHE: {
        get: async () => {
          throw new Error('kv down');
        },
        put: async () => {
          throw new Error('kv down');
        },
      },
    });
    // A counter that cannot be READ is not guessed at, so a fully dead KV cannot silently bypass the guard.
    const r = await call(post({ number: USPS }), broken);
    expect(r.res.status).toBe(500);
    expect(r.body.error.code).toBe('internal_error');
  });

  it('a failed or rate-limited counter WRITE never turns a lookup into an error', async () => {
    const m = upstreamShip24();
    const inner = new FakeKV();
    const env = makeEnv({
      CACHE: {
        get: (k: string) => inner.get(k),
        put: async (k: string, v: string, o?: { expirationTtl?: number }) => {
          if (k.startsWith('ship24:calls')) throw new Error('KV PUT failed: 429 Too Many Requests');
          return inner.put(k, v, o);
        },
      },
    });
    const r = await call(post({ number: USPS }), env);
    expect(r.res.status).toBe(200);
    expect(m.calls).toHaveLength(1);
    expect(r.text).not.toContain('429');
  });

  it('counts only when a live call is actually made (a cache hit costs nothing)', async () => {
    upstreamShip24();
    const env = makeEnv();
    await call(post({ number: USPS }), env);
    await call(post({ number: USPS }), env);
    expect(env.CACHE.store.get('ship24:calls:2026-12')).toBe('1');
  });
});

describe('CORS', () => {
  const opts = (origin: string | null, method = 'OPTIONS') =>
    new Request('https://app.example.test/track', {
      method,
      headers: origin ? { Origin: origin, 'Access-Control-Request-Method': 'POST' } : {},
    });

  it('adds no CORS headers when ALLOWED_ORIGIN is empty (same origin only)', async () => {
    const res = await worker.fetch(opts('https://evil.example'), makeEnv());
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('answers the preflight for the allowed origin only', async () => {
    const env = makeEnv({ ALLOWED_ORIGIN: 'https://parcels.example.test' });
    const ok = await worker.fetch(opts('https://parcels.example.test'), env);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://parcels.example.test');
    expect(ok.headers.get('Access-Control-Allow-Headers')).toMatch(/X-Passphrase/);
    expect(ok.headers.get('Access-Control-Allow-Methods')).toMatch(/POST/);
    expect(ok.headers.get('Vary')).toBe('Origin');

    const bad = await worker.fetch(opts('https://evil.example'), env);
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('never answers with a wildcard, even if configured', async () => {
    const res = await worker.fetch(opts('https://x.example'), makeEnv({ ALLOWED_ORIGIN: '*' }));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('adds the allowed origin to real answers and error answers', async () => {
    upstreamShip24();
    const env = makeEnv({ ALLOWED_ORIGIN: 'https://parcels.example.test' });
    const headers = { Origin: 'https://parcels.example.test' };
    const ok = await call(post({ number: USPS }, { headers }), env);
    expect(ok.res.headers.get('Access-Control-Allow-Origin')).toBe('https://parcels.example.test');
    const unauthorized = await call(post({ number: USPS }, { headers, pass: 'nope' }), env);
    expect(unauthorized.res.headers.get('Access-Control-Allow-Origin')).toBe('https://parcels.example.test');
    const other = await call(post({ number: USPS }, { headers: { Origin: 'https://evil.example' } }), env);
    expect(other.res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('secrets and logging', () => {
  it('never puts a key or the passphrase in any response, and never logs them', async () => {
    const secrets = [FAKE.dhl, FAKE.ship24, FAKE.pass];
    const cases: [unknown, () => void][] = [
      [{ number: USPS }, () => mockFetch(() => jsonResponse(ship24Customs))],
      [{ number: DHL_NUMBER }, () => mockFetch(() => jsonResponse(dhlInTransit))],
      [{ number: DHL_NUMBER }, () => mockFetch(() => jsonResponse({}, 401))],
      [{ number: USPS }, () => mockFetch(() => jsonResponse({}, 401))],
      [{ number: USPS }, () => mockFetch(() => new Response('boom ' + FAKE.ship24, { status: 500 }))],
      [{ number: USPS }, () => mockFetch(() => { throw new Error('Bearer ' + FAKE.ship24); })],
      [{ number: '' }, () => mockFetch(() => jsonResponse({}))],
    ];
    const logged: string[] = [];
    const capture = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);

    for (const [payload, arm] of cases) {
      arm();
      const { res, text } = await call(post(payload), makeEnv());
      for (const s of secrets) expect(text).not.toContain(s);
      for (const [k, v] of res.headers) for (const s of secrets) expect(`${k}: ${v}`).not.toContain(s);
    }
    // the unauthorized path too, with a guess in the header
    const bad = await call(post({ number: USPS }, { pass: 'guess-' + FAKE.pass }), makeEnv());
    expect(bad.text).not.toContain(FAKE.pass);
    for (const line of logged) for (const s of secrets) expect(line).not.toContain(s);
  });

  it('sends no-store and nosniff on answers', async () => {
    upstreamShip24();
    const { res } = await call(post({ number: USPS }), makeEnv());
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Type')).toMatch(/application\/json/);
  });

  it('exports a plain fake KV usable by other tests', () => {
    expect(new FakeKV().store.size).toBe(0);
  });
});
