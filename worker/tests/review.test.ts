import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAKE, call, jsonResponse, makeEnv, mockFetch, post } from './helpers';
import { DHL_NUMBER } from './fixtures';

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

const waitForCall = async (m: { calls: unknown[] }) => {
  while (m.calls.length === 0) await new Promise((r) => setImmediate(r));
};

/** Headers arrive at once; the body then never delivers anything until the request is aborted. */
function stalledBodyResponse(signal: AbortSignal): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

const ship24Event = (over: Record<string, unknown>) => ({
  data: {
    trackings: [
      {
        shipment: { statusMilestone: over.shipmentMilestone ?? null, delivery: {} },
        events: [
          {
            status: over.text ?? 'Some text',
            occurrenceDatetime: '2026-12-06T09:00:00Z',
            location: 'Somewhere',
            ...(over.event as object),
          },
        ],
      },
    ],
  },
});

const dhlWith = (statusCode: string, description: string) => ({
  shipments: [{ status: { timestamp: '2026-11-24T15:00:00', statusCode, description }, events: [] }],
});

describe('B: the timeout covers the response body', () => {
  it.each([
    ['Ship24', { number: USPS }],
    ['DHL', { number: DHL_NUMBER, carrier: 'dhl' }],
  ])('%s: headers arrive but the body stalls -> 504 courier_timeout, nothing cached', async (_n, payload) => {
    const m = mockFetch(({ init }) => stalledBodyResponse(init.signal!));
    const env = makeEnv();
    const pending = call(post(payload), env);
    await waitForCall(m);
    await vi.advanceTimersByTimeAsync(56_000);
    const { res, body } = await pending;
    expect(res.status).toBe(504);
    expect(body.error.code).toBe('courier_timeout');
    expect([...env.CACHE.store.keys()].filter((k) => k.startsWith('v1:'))).toEqual([]);
  });

  it('still succeeds when the body arrives in time', async () => {
    mockFetch(() => jsonResponse({ data: { trackings: [] } }));
    expect((await call(post({ number: USPS }), makeEnv())).res.status).toBe(200);
  });
});

describe('C: redirects are never followed', () => {
  it.each([
    ['Ship24', { number: USPS }],
    ['DHL', { number: DHL_NUMBER, carrier: 'dhl' }],
  ])('%s: asks for manual redirects and treats a 3xx as upstream_error', async (_n, payload) => {
    const m = mockFetch(() => new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }));
    const { res, body, text } = await call(post(payload), makeEnv());
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.init.redirect).toBe('manual');
    expect(res.status).toBe(502);
    expect(body.error.code).toBe('upstream_error');
    expect(text).not.toContain('evil.example');
    expect(m.calls.every((c) => !c.url.includes('evil.example'))).toBe(true);
  });
});

describe('D: carrier validation and carrier-independent cache', () => {
  it('ignores an unknown carrier id and detects from the number instead', async () => {
    mockFetch(() => jsonResponse({ data: { trackings: [] } }));
    const { res, body } = await call(post({ number: USPS, carrier: 'not-a-carrier' }), makeEnv());
    expect(res.status).toBe(200);
    expect(body.carrier).toBe('usps');
  });

  it('does not treat inherited object keys as carriers', async () => {
    mockFetch(() => jsonResponse({ data: { trackings: [] } }));
    const { body } = await call(post({ number: USPS, carrier: 'constructor' }), makeEnv());
    expect(body.carrier).toBe('usps');
  });

  const customsEvents = ship24Event({ text: 'Duties and taxes are due before delivery', event: { statusMilestone: 'in_transit' } });

  it('an entry seeded via carrier A never leaks A\'s action URL to a request for carrier B', async () => {
    const m = mockFetch(() => jsonResponse(customsEvents));
    const env = makeEnv();
    const a = await call(post({ number: USPS, carrier: 'ups' }), env);
    expect(a.body.needsAction[0].url).toContain('ups.com');
    // Same number, other carrier, served from the shared cache
    const b = await call(post({ number: USPS, carrier: 'fedex' }), env);
    expect(m.calls).toHaveLength(1);
    expect(b.body.cached).toBe(true);
    expect(b.body.carrier).toBe('fedex');
    expect(b.body.needsAction[0].url).toContain('fedex.com');
    expect(JSON.stringify(b.body)).not.toContain('ups.com');
    // and a carrier with no official page gets no link at all
    const c = await call(post({ number: USPS, carrier: 'postal' }), env);
    expect(c.body.needsAction[0]).toBeDefined();
    expect(c.body.needsAction[0].url).toBeUndefined();
  });

  it('stores only carrier-independent status in KV', async () => {
    mockFetch(() => jsonResponse(customsEvents));
    const env = makeEnv();
    await call(post({ number: USPS, carrier: 'ups' }), env);
    const raw = env.CACHE.store.get(`v1:ship24:${USPS}`)!;
    expect(raw).not.toContain('ups.com');
    const stored = JSON.parse(raw);
    expect(stored.needsAction).toEqual([]);
    expect(stored.carrier).toBe('unknown');
    expect(stored.events.length).toBe(1);
  });
});

describe('E: DHL pickup detection', () => {
  const stageOf = async (statusCode: string, description: string) => {
    mockFetch(() => jsonResponse(dhlWith(statusCode, description)));
    const { body } = await call(post({ number: DHL_NUMBER, carrier: 'dhl' }), makeEnv());
    return body;
  };

  it.each([
    'Shipment arrived at service point in Leeds',
    'Departed from service point',
    'Processed at the parcel shop depot',
    'Left the service point and is on its way to the hub',
    'Shipment forwarded to the service point network',
  ])('a bare service point mention is transit: %s', async (text) => {
    const body = await stageOf('transit', text);
    expect(body.status).toBe('in_transit');
    expect(body.needsAction.map((a: { kind: string }) => a.kind)).not.toContain('pickup_ready');
  });

  it.each([
    'Your parcel is ready for pickup at the service point',
    'Parcel is available for collection',
    'Held at the service point for collection',
    'Please collect your parcel at the parcel shop',
    'Parcel locker: ready',
  ])('affirmative wording is a pickup: %s', async (text) => {
    expect((await stageOf('transit', text)).status).toBe('available_for_pickup');
  });

  it('checks pickup wording BEFORE returning for statusCode failure', async () => {
    const body = await stageOf('failure', 'Delivery attempt failed. Parcel is ready for pickup at the service point');
    expect(body.status).toBe('available_for_pickup');
    expect((await stageOf('failure', 'Delivery attempted, recipient not available')).status).toBe('exception');
  });
});

describe('F: Ship24 structured signals', () => {
  const run = async (over: Record<string, unknown>) => {
    mockFetch(() => jsonResponse(ship24Event(over)));
    return (await call(post({ number: USPS, carrier: 'ups' }), makeEnv())).body;
  };
  const kinds = (b: { needsAction: { kind: string }[] }) => b.needsAction.map((a) => a.kind);

  it('maps exception_return* codes to returned, whatever language the text is in', async () => {
    const b = await run({
      text: 'Retour à l’expéditeur',
      shipmentMilestone: 'exception',
      event: { statusCode: 'exception_return_to_sender', statusCategory: 'exception', statusMilestone: 'exception' },
    });
    expect(b.status).toBe('returned');
    expect(kinds(b)).toContain('delivery_exception');
  });

  it('maps failed_attempt to exception with a delivery_attempted action (non-English text)', async () => {
    const b = await run({
      text: 'Zustellversuch erfolglos',
      shipmentMilestone: 'failed_attempt',
      event: { statusCode: 'failed_attempt', statusCategory: 'delivery', statusMilestone: 'failed_attempt' },
    });
    expect(b.status).toBe('exception');
    expect(kinds(b)).toContain('delivery_attempted');
    expect(b.needsAction[0].url).toContain('ups.com');
  });

  it('maps available_for_pickup (non-English text) to a pickup stage and action', async () => {
    const b = await run({
      text: 'Colis disponible au point relais',
      event: { statusCode: 'delivery_available_for_pickup', statusCategory: 'delivery', statusMilestone: 'available_for_pickup' },
    });
    expect(b.status).toBe('available_for_pickup');
    expect(kinds(b)).toContain('pickup_ready');
  });

  it('maps delivery_* delivered codes to delivered with no actions', async () => {
    const b = await run({
      text: 'Entregado',
      event: { statusCode: 'delivery_delivered', statusCategory: 'delivery', statusMilestone: 'delivered' },
    });
    expect(b.status).toBe('delivered');
    expect(b.needsAction).toEqual([]);
  });

  it('maps out_for_delivery from the code alone', async () => {
    const b = await run({ text: 'In Zustellung', event: { statusMilestone: 'out_for_delivery' } });
    expect(b.status).toBe('out_for_delivery');
  });

  it('a later ordinary transit event ends an earlier failed attempt', async () => {
    mockFetch(() =>
      jsonResponse({
        data: {
          trackings: [
            {
              shipment: { statusMilestone: 'in_transit', delivery: {} },
              events: [
                { status: 'x1', occurrenceDatetime: '2026-12-05T09:00:00Z', statusMilestone: 'failed_attempt' },
                { status: 'x2', occurrenceDatetime: '2026-12-06T09:00:00Z', statusMilestone: 'in_transit' },
              ],
            },
          ],
        },
      }),
    );
    const { body } = await call(post({ number: USPS }), makeEnv());
    expect(body.status).toBe('in_transit');
    expect(body.needsAction).toEqual([]);
  });

  it('keeps the English wording fallback when there are no codes at all', async () => {
    mockFetch(() =>
      jsonResponse({
        data: { trackings: [{ shipment: { statusMilestone: 'in_transit', delivery: {} }, events: [{ status: 'Returned to sender', occurrenceDatetime: '2026-12-06T09:00:00Z' }] }] },
      }),
    );
    expect((await call(post({ number: USPS }), makeEnv())).body.status).toBe('returned');
  });
});

describe('secrets stay out of every answer', () => {
  it('never echoes keys', async () => {
    mockFetch(() => new Response(null, { status: 307, headers: { Location: 'https://x.example' } }));
    const { text } = await call(post({ number: USPS }), makeEnv());
    expect(text).not.toContain(FAKE.ship24);
  });
});
