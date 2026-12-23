import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_TIMEOUT_MS, createClient, MESSAGES } from '../src/api/client';
import { SETTINGS_KEY, loadSettings, saveSettings, trackEndpoint, validateWorkerUrl } from '../src/api/settings';
import { MemoryStorage, ThrowingStorage } from './helpers';

const settings = { workerUrl: '', passphrase: 'test-passphrase' };
const okBody = {
  number: 'AAA111',
  carrier: 'ups',
  source: 'ship24',
  fetchedAt: '2026-12-01T10:00:00.000Z',
  status: 'in_transit',
  events: [{ at: '2026-12-01T09:00:00.000Z', text: 'Departed facility' }],
  needsAction: [],
};
const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('api client', () => {
  it('posts JSON with the passphrase header to /track (same origin by default)', async () => {
    const fetch = vi.fn(async () => res(okBody));
    const r = await createClient({ fetch, getSettings: () => settings, isOnline: () => true }).track('AAA111', 'ups', true);
    expect(r.ok).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/track');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['X-Passphrase']).toBe('test-passphrase');
    expect(JSON.parse(String(init.body))).toEqual({ number: 'AAA111', carrier: 'ups', force: true });
    expect(init.credentials).toBe('omit');
  });

  it('uses a configured worker address', async () => {
    const fetch = vi.fn(async () => res(okBody));
    await createClient({
      fetch,
      getSettings: () => ({ ...settings, workerUrl: 'https://tracker.example.test' }),
      isOnline: () => true,
    }).track('AAA111', 'ups', false);
    expect((fetch.mock.calls[0] as unknown[])[0]).toBe('https://tracker.example.test/track');
  });

  it('refuses to call without a passphrase', async () => {
    const fetch = vi.fn();
    const r = await createClient({ fetch, getSettings: () => ({ ...settings, passphrase: '' }) }).track('AAA111', 'ups', false);
    expect(r).toEqual({ ok: false, code: 'no_passphrase', message: MESSAGES.noPassphrase });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says offline without calling when the browser is offline, and when fetch throws', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const off = createClient({ fetch, getSettings: () => settings, isOnline: () => false });
    expect(await off.track('AAA111', 'ups', false)).toMatchObject({ ok: false, code: 'offline', message: "You're offline - showing the last update" });
    expect(fetch).not.toHaveBeenCalled();
    const on = createClient({ fetch, getSettings: () => settings, isOnline: () => true });
    expect(await on.track('AAA111', 'ups', false)).toMatchObject({ ok: false, code: 'offline' });
  });

  it('maps a wrong passphrase to the friendly text', async () => {
    const fetch = async () => res({ error: { code: 'unauthorized', message: 'x' } }, 401);
    const r = await createClient({ fetch, getSettings: () => settings, isOnline: () => true }).track('AAA111', 'ups', false);
    expect(r).toEqual({ ok: false, code: 'unauthorized', message: "Passphrase didn't match - check Settings" });
  });

  it('passes through plain-text server errors such as the quota guard', async () => {
    const fetch = async () => res({ error: { code: 'quota_guard', message: 'Live checks are paused this month.' } }, 429);
    const r = await createClient({ fetch, getSettings: () => settings, isOnline: () => true }).track('AAA111', 'ups', false);
    expect(r).toEqual({ ok: false, code: 'quota_guard', message: 'Live checks are paused this month.' });
  });

  it('copes with a non-JSON 404 (no status service at this address) and junk answers', async () => {
    const c = (fetch: () => Promise<Response>) => createClient({ fetch, getSettings: () => settings, isOnline: () => true });
    expect(await c(async () => new Response('<html>Not found</html>', { status: 404 })).track('A', 'ups', false)).toMatchObject({
      ok: false,
      code: 'no_server',
      message: MESSAGES.noServer,
    });
    expect(await c(async () => new Response('oops', { status: 200 })).track('AAA111', 'ups', false)).toMatchObject({ ok: false, code: 'bad_answer' });
    expect(await c(async () => res({ hello: 1 })).track('AAA111', 'ups', false)).toMatchObject({ ok: false, code: 'bad_answer' });
  });

  it('reports refreshTooSoon', async () => {
    const fetch = async () => res({ ...okBody, refreshTooSoon: true, cached: true });
    const r = await createClient({ fetch, getSettings: () => settings, isOnline: () => true }).track('AAA111', 'ups', true);
    expect(r).toMatchObject({ ok: true, tooSoon: true });
  });

  describe('timeout', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    it('gives up after 60 seconds', async () => {
      const fetch = (_url: string, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))));
      const p = createClient({ fetch, getSettings: () => settings, isOnline: () => true }).track('AAA111', 'ups', false);
      await vi.advanceTimersByTimeAsync(CLIENT_TIMEOUT_MS - 1);
      let done = false;
      void p.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toMatchObject({ ok: false, code: 'timeout' });
    });
  });

  it('ping: accepts the service answering "invalid number" (passphrase was fine), rejects a bad passphrase', async () => {
    const ok = createClient({
      fetch: async () => res({ error: { code: 'invalid_number', message: 'x' } }, 400),
      getSettings: () => settings,
      isOnline: () => true,
    });
    expect(await ok.ping()).toEqual({ ok: true });
    const bad = createClient({
      fetch: async () => res({ error: { code: 'unauthorized', message: 'x' } }, 401),
      getSettings: () => settings,
      isOnline: () => true,
    });
    expect(await bad.ping()).toMatchObject({ ok: false, code: 'unauthorized' });
  });
});

describe('settings', () => {
  it('validates the worker address', () => {
    expect(validateWorkerUrl('')).toEqual({ ok: true, value: '' });
    expect(validateWorkerUrl('  ')).toEqual({ ok: true, value: '' });
    expect(validateWorkerUrl('https://a.example.test/')).toEqual({ ok: true, value: 'https://a.example.test' });
    expect(validateWorkerUrl('https://a.example.test/track')).toEqual({ ok: true, value: 'https://a.example.test' });
    expect(validateWorkerUrl('http://localhost:8787')).toEqual({ ok: true, value: 'http://localhost:8787' });
    for (const bad of ['http://a.example.test', 'ftp://a.example.test', 'not a url', 'javascript:alert(1)', 'https://user:pw@a.example.test']) {
      expect(validateWorkerUrl(bad).ok).toBe(false);
    }
  });

  it('builds the endpoint', () => {
    expect(trackEndpoint({ workerUrl: '', passphrase: '' })).toBe('/track');
    expect(trackEndpoint({ workerUrl: 'https://a.example.test/', passphrase: '' })).toBe('https://a.example.test/track');
  });

  it('round-trips under its own namespaced key and survives bad data', () => {
    const mem = new MemoryStorage();
    expect(saveSettings(mem, { workerUrl: 'https://a.example.test', passphrase: 'test-passphrase' })).toBe(true);
    expect(mem.getItem(SETTINGS_KEY)).not.toBeNull();
    expect(SETTINGS_KEY).toMatch(/^parcel-tracker:/);
    expect(loadSettings(mem)).toEqual({ workerUrl: 'https://a.example.test', passphrase: 'test-passphrase' });
    mem.setItem(SETTINGS_KEY, '{nope');
    expect(loadSettings(mem)).toEqual({ workerUrl: '', passphrase: '' });
    mem.setItem(SETTINGS_KEY, JSON.stringify({ workerUrl: 'http://evil.example.test', passphrase: 5 }));
    expect(loadSettings(mem)).toEqual({ workerUrl: '', passphrase: '' });
    expect(saveSettings(new ThrowingStorage(), { workerUrl: '', passphrase: '' })).toBe(false);
    expect(loadSettings(null)).toEqual({ workerUrl: '', passphrase: '' });
  });
});
