import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_TIMEOUT_MS, MESSAGES, STOP_ALL_CODES, createClient } from '../src/api/client';

const settings = { workerUrl: '', passphrase: 'test-passphrase' };
const make = (fetch: (url: string, init?: RequestInit) => Promise<Response>, online = true) =>
  createClient({ fetch, getSettings: () => settings, isOnline: () => online });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Headers now; the body never delivers anything until the request is aborted. */
const stalledBody = (init?: RequestInit) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        init!.signal!.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
      },
    }),
    { status: 200 },
  );

describe('timeout covers the response body (review B)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('track: headers arrive but the body stalls -> timeout', async () => {
    const p = make(async (_u, init) => stalledBody(init)).track('AAA111', 'ups', false);
    await vi.advanceTimersByTimeAsync(CLIENT_TIMEOUT_MS - 1);
    let done = false;
    void p.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, code: 'timeout', message: MESSAGES.timeout });
  });

  it('ping: a stalled body is a timeout too, not a success', async () => {
    const p = make(async (_u, init) => stalledBody(init)).ping();
    await vi.advanceTimersByTimeAsync(CLIENT_TIMEOUT_MS);
    expect(await p).toMatchObject({ ok: false, code: 'timeout' });
  });

  it('the timer is cleared once the body has been read', async () => {
    const r = await make(async () => json({ error: { code: 'invalid_number', message: 'x' } }, 400)).ping();
    expect(r).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('redirects (review C)', () => {
  it("asks fetch to refuse redirects so the passphrase can't follow one", async () => {
    const fetch = vi.fn(async () => json({}, 200));
    await make(fetch).track('AAA111', 'ups', false);
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe('error');
  });

  it('a refused redirect (fetch throws) is reported, not followed', async () => {
    const fetch = async () => {
      throw new TypeError('redirect mode is set to error');
    };
    expect(await make(fetch).track('AAA111', 'ups', false)).toMatchObject({ ok: false });
    expect(await make(fetch).ping()).toMatchObject({ ok: false, code: 'no_connect' });
  });
});

describe('connection test (review J)', () => {
  it('sends a deliberately invalid number, only after which the 400 counts as success', async () => {
    const fetch = vi.fn(async () => json({ error: { code: 'invalid_number', message: 'x' } }, 400));
    expect(await make(fetch).ping()).toEqual({ ok: true });
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ number: '!' });
    expect((init.headers as Record<string, string>)['X-Passphrase']).toBe('test-passphrase');
  });

  it('401 is a wrong passphrase', async () => {
    const r = await make(async () => json({ error: { code: 'unauthorized', message: 'x' } }, 401)).ping();
    expect(r).toEqual({ ok: false, code: 'unauthorized', message: MESSAGES.unauthorized });
  });

  it('a 2xx page (static fallback, HTML or JSON) is "not your tracker"', async () => {
    for (const res of [
      new Response('<html>hello</html>', { status: 200 }),
      json({ any: 'thing' }, 200),
      new Response('<html>nope</html>', { status: 404 }),
    ]) {
      expect(await make(async () => res.clone()).ping()).toEqual({ ok: false, code: 'not_tracker', message: MESSAGES.notYourTracker });
    }
  });

  it('other JSON errors from the service are not success', async () => {
    const r = await make(async () => json({ error: { code: 'misconfigured', message: 'Not set up.' } }, 500)).ping();
    expect(r).toMatchObject({ ok: false, code: 'misconfigured' });
  });

  it('a fetch failure while the browser says online is "couldn\'t connect", not offline', async () => {
    const fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await make(fetch, true).ping()).toEqual({ ok: false, code: 'no_connect', message: MESSAGES.cantConnect });
    expect(await make(fetch, false).ping()).toMatchObject({ code: 'offline' });
  });
});

describe('Refresh all stop codes (review H)', () => {
  it('stops only on passphrase problems, never on a per-package quota error', () => {
    expect([...STOP_ALL_CODES].sort()).toEqual(['no_passphrase', 'unauthorized']);
    expect(STOP_ALL_CODES.has('quota_guard')).toBe(false);
  });
});
