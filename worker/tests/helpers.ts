import { vi } from 'vitest';
import worker from '../src/index';
import type { Env, KVLike } from '../src/env';

/** In-memory KV that remembers the TTL each key was written with. */
export class FakeKV implements KVLike {
  store = new Map<string, string>();
  ttls = new Map<string, number | undefined>();
  puts: string[] = [];
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string, options?: { expirationTtl?: number }) {
    this.store.set(key, value);
    this.ttls.set(key, options?.expirationTtl);
    this.puts.push(key);
  }
}

// Obviously fake values. Real secrets never appear in tests.
export const FAKE = {
  pass: 'test-passphrase',
  dhl: 'test-dhl-key',
  ship24: 'test-ship24-key',
};

export function makeEnv(over: Partial<Env> = {}): Env & { CACHE: FakeKV } {
  return {
    CACHE: new FakeKV(),
    APP_PASSPHRASE: FAKE.pass,
    DHL_API_KEY: FAKE.dhl,
    SHIP24_API_KEY: FAKE.ship24,
    ALLOWED_ORIGIN: '',
    SHIP24_ENDPOINT: 'search',
    SHIP24_MONTHLY_LIMIT: '90',
    ...over,
  } as Env & { CACHE: FakeKV };
}

export type Call = { url: string; init: RequestInit };

/** Replace global fetch. `handler` decides each upstream answer. */
export function mockFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn };
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function post(
  body: unknown,
  opts: { pass?: string | null; headers?: Record<string, string>; raw?: string } = {},
): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...opts.headers };
  if (opts.pass !== null) headers['X-Passphrase'] = opts.pass ?? FAKE.pass;
  return new Request('https://app.example.test/track', {
    method: 'POST',
    headers,
    body: opts.raw ?? JSON.stringify(body),
  });
}

export async function call(req: Request, env: Env) {
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { res, body, text };
}
