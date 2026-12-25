import { detectCarriers, normalizeNumber } from '../../src/carriers/detect';
import type { ApiErrorBody, TrackResponse } from '../../src/status/types';
import { FORCE_MIN_AGE_MS, cacheKey, isRefusal, readCache, takeShip24Call, writeCache, writeRefusal } from './cache';
import { CARRIERS } from '../../src/carriers/registry';
import { withCarrier } from './common';
import { fetchDhl } from './dhl';
import { HttpError } from './env';
import type { Env } from './env';
import { fetchShip24 } from './ship24';

const MAX_BODY_BYTES = 2048;

// ---- small helpers ---------------------------------------------------------

function baseHeaders(): Headers {
  const h = new Headers();
  h.set('Cache-Control', 'no-store');
  h.set('X-Content-Type-Options', 'nosniff');
  return h;
}

function json(status: number, body: unknown, extra?: Headers): Response {
  const h = baseHeaders();
  h.set('Content-Type', 'application/json; charset=utf-8');
  extra?.forEach((v, k) => h.set(k, v));
  return new Response(JSON.stringify(body), { status, headers: h });
}

function errorBody(code: string, message: string): ApiErrorBody {
  return { error: { code, message } };
}

/** CORS headers, only when ALLOWED_ORIGIN is set and matches the caller. Never '*'. */
function corsHeaders(request: Request, env: Env): Headers {
  const h = new Headers();
  const allowed = (env.ALLOWED_ORIGIN ?? '').trim();
  const origin = request.headers.get('Origin');
  if (!allowed || allowed === '*' || !origin || origin !== allowed) return h;
  h.set('Access-Control-Allow-Origin', allowed);
  h.set('Vary', 'Origin');
  h.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  h.set('Access-Control-Allow-Headers', 'Content-Type, X-Passphrase');
  h.set('Access-Control-Max-Age', '86400');
  return h;
}

/** Compare secrets without leaking where they differ (hash both, then XOR every byte). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/** Read the body but stop (and refuse) beyond MAX_BODY_BYTES. */
async function readLimitedText(request: Request): Promise<string> {
  const tooBig = () => new HttpError(413, 'payload_too_large', 'That request is too large.');
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw tooBig();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

type TrackRequest = { number: string; carrier?: string; force: boolean };

function parseTrackRequest(text: string): TrackRequest {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', "We couldn't read that request.");
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new HttpError(400, 'invalid_json', "We couldn't read that request.");
  }
  const d = data as Record<string, unknown>;
  if (typeof d.number !== 'string') {
    throw new HttpError(400, 'invalid_number', 'Please send a tracking number.');
  }
  const number = normalizeNumber(d.number);
  if (!/^[A-Z0-9]{5,40}$/.test(number)) {
    throw new HttpError(400, 'invalid_number', 'A tracking number is 5 to 40 letters and digits.');
  }
  let carrier: string | undefined;
  if (d.carrier !== undefined && d.carrier !== null) {
    if (typeof d.carrier !== 'string' || d.carrier.length > 30) {
      throw new HttpError(400, 'invalid_carrier', 'That carrier name is not valid.');
    }
    // Only carriers in our registry count; anything else is ignored (we detect from the number instead).
    const wanted = d.carrier.trim().toLowerCase();
    carrier = wanted && Object.hasOwn(CARRIERS, wanted) ? wanted : undefined;
  }
  if (d.force !== undefined && typeof d.force !== 'boolean') {
    throw new HttpError(400, 'invalid_request', 'The "force" option must be true or false.');
  }
  return { number, ...(carrier ? { carrier } : {}), force: d.force === true };
}

function chooseRoute(req: TrackRequest): { route: 'dhl' | 'ship24'; carrier: string } {
  if (req.carrier) return { route: req.carrier === 'dhl' ? 'dhl' : 'ship24', carrier: req.carrier };
  const top = detectCarriers(req.number).candidates[0]?.carrier;
  return { route: top === 'dhl' ? 'dhl' : 'ship24', carrier: top ?? 'unknown' };
}

// ---- the /track handler ------------------------------------------------------

async function handleTrack(request: Request, env: Env, now: Date): Promise<TrackResponse> {
  const secret = env.APP_PASSPHRASE;
  if (!secret) {
    // Fail closed: without a passphrase nobody gets in, and we say nothing about why.
    throw new HttpError(500, 'misconfigured', 'The server is not set up correctly.');
  }
  const given = request.headers.get('X-Passphrase') ?? '';
  if (!(await safeEqual(given, secret))) {
    throw new HttpError(401, 'unauthorized', "The passphrase didn't match.");
  }

  const type = (request.headers.get('Content-Type') ?? '').toLowerCase();
  if (!/^application\/json\s*(;|$)/.test(type)) {
    throw new HttpError(415, 'unsupported_media_type', 'Please send JSON.');
  }
  const req = parseTrackRequest(await readLimitedText(request));
  const { route, carrier } = chooseRoute(req);
  const key = cacheKey(route, req.number);

  const cached = await readCache(env.CACHE, key);
  if (cached) {
    const age = now.getTime() - new Date(cached.cachedAt ?? (cached as TrackResponse).fetchedAt).getTime();
    const stale = age >= FORCE_MIN_AGE_MS;
    if (!(req.force && stale)) {
      if (isRefusal(cached)) throw new HttpError(cached.refusal.status, cached.refusal.code, cached.refusal.message);
      // The cache is carrier-independent: derive the carrier and its action links now.
      return { ...withCarrier(cached, carrier), cached: true, ...(req.force ? { refreshTooSoon: true } : {}) };
    }
  }

  let live: TrackResponse;
  if (route === 'dhl') {
    live = await fetchDhl(req.number, carrier, env, now);
  } else {
    if (!env.SHIP24_API_KEY) throw new HttpError(500, 'misconfigured', 'The server is not set up correctly.');
    await takeShip24Call(env, now); // counted before the call: a timed-out call may still be billed
    try {
      live = await fetchShip24(req.number, carrier, env, now);
    } catch (e) {
      // Never replace a good remembered answer with a refusal.
      if (!cached || isRefusal(cached)) await writeRefusal(env.CACHE, key, e, now);
      throw e;
    }
  }
  await writeCache(env.CACHE, key, live);
  return withCarrier(live, carrier);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== '/track') {
      // Everything else is the PWA's static files (normally served without running this code).
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return json(404, errorBody('not_found', 'Nothing here.'));
    }

    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      const h = baseHeaders();
      cors.forEach((v, k) => h.set(k, v));
      return new Response(null, { status: 204, headers: h });
    }
    if (request.method !== 'POST') {
      const h = new Headers(cors);
      h.set('Allow', 'POST, OPTIONS');
      return json(405, errorBody('method_not_allowed', 'Use POST.'), h);
    }

    try {
      const result = await handleTrack(request, env, new Date());
      return json(200, result, cors);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, errorBody(e.code, e.message), cors);
      // Unexpected: no details to the caller, and nothing sensitive in the logs.
      console.error('track failed:', e instanceof Error ? e.name : 'unknown error');
      return json(500, errorBody('internal_error', 'Something went wrong on the server. Please try again.'), cors);
    }
  },
};
