import type { TrackResponse } from '../../src/status/types';
import { HttpError } from './env';
import type { Env, KVLike } from './env';

export const TTL_NORMAL = 7200; // 2 hours
export const TTL_NO_DATA = 900; // 15 minutes
export const TTL_DELIVERED = 7 * 86400; // 7 days
/** 'force' is ignored while the cached answer is younger than this. */
export const FORCE_MIN_AGE_MS = 10 * 60 * 1000;
const QUOTA_TTL = 40 * 86400;
const DEFAULT_LIMIT = 90;

export const cacheKey = (route: 'dhl' | 'ship24', number: string) => `v1:${route}:${number}`;

export function ttlFor(r: TrackResponse): number {
  if (r.status === 'delivered') return TTL_DELIVERED;
  if (r.status === 'unknown' && r.events.length === 0) return TTL_NO_DATA;
  return TTL_NORMAL;
}

/** A definite "no" from Ship24 for one number. Kept briefly so a repeat tap doesn't spend another check. */
export type CachedRefusal = { refusal: { status: number; code: string; message: string }; cachedAt: string };
// Not 'number_rejected': Ship24 also answers 400/422 for key and plan problems, which the owner can fix.
const REMEMBERED = new Set(['not_found']);

export const isRefusal = (v: TrackResponse | CachedRefusal): v is CachedRefusal => 'refusal' in v;

export async function readCache(kv: KVLike, key: string): Promise<TrackResponse | CachedRefusal | null> {
  let raw: string | null;
  try {
    raw = await kv.get(key);
  } catch {
    return null; // a cache problem must never break tracking
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || typeof v.cachedAt !== 'string') return null;
    const r = v.refusal;
    if (r && typeof r.status === 'number' && REMEMBERED.has(r.code) && typeof r.message === 'string') return v as CachedRefusal;
    return Array.isArray(v.events) ? (v as TrackResponse) : null;
  } catch {
    return null;
  }
}

export async function writeCache(kv: KVLike, key: string, r: TrackResponse): Promise<TrackResponse> {
  // Only carrier-independent status is cached (events, stage, eta, location).
  // The carrier and the action links are derived per request, after the
  // carrier is resolved, so one carrier's links can never leak to another.
  const stored: TrackResponse = { ...r, carrier: 'unknown', needsAction: [], cachedAt: r.fetchedAt };
  try {
    await kv.put(key, JSON.stringify(stored), { expirationTtl: ttlFor(r) });
  } catch {
    /* best effort */
  }
  return stored;
}

/** Remember a refusal about the number itself. Timeouts, 5xx, key and rate-limit errors are never kept. */
export async function writeRefusal(kv: KVLike, key: string, e: unknown, now: Date): Promise<void> {
  if (!(e instanceof HttpError) || !REMEMBERED.has(e.code)) return;
  const stored: CachedRefusal = {
    refusal: { status: e.status, code: e.code, message: e.message },
    cachedAt: now.toISOString(),
  };
  try {
    await kv.put(key, JSON.stringify(stored), { expirationTtl: TTL_NO_DATA });
  } catch {
    /* best effort */
  }
}

export function quotaKey(now: Date): string {
  return `ship24:calls:${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthlyLimit(env: Env): number {
  const n = Number.parseInt(env.SHIP24_MONTHLY_LIMIT ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_LIMIT;
}

/**
 * Count one live Ship24 call, or refuse once the monthly limit is reached.
 *
 * This guard is APPROXIMATE and best effort, on purpose:
 *  - KV is eventually consistent and not atomic, so near-simultaneous calls can
 *    both pass, and a just-written count may not be visible everywhere yet;
 *  - KV allows about one write per second per key; a refused or failed write is
 *    swallowed (never a 500), so that call simply goes uncounted;
 *  - it counts the UTC calendar month, not Ship24's own billing period;
 *  - production and preview budget 90 + 5 of the 100 shared checks.
 * The Ship24 dashboard is the source of truth for how many calls were used.
 * Call this only when a live call is really about to be made.
 */
export async function takeShip24Call(env: Env, now: Date): Promise<void> {
  const key = quotaKey(now);
  // A counter we cannot READ at all (KV down) is not guessed at: that fails the
  // lookup rather than risk quietly spending the free plan. Only WRITES are best effort.
  const used = Number.parseInt((await env.CACHE.get(key)) ?? '0', 10) || 0;
  const limit = monthlyLimit(env);
  if (used >= limit) {
    throw new HttpError(
      429,
      'quota_guard',
      `To stay inside Ship24's free plan, live checks are paused for this month (${used} of ${limit} used). Cached results still work, and checks resume next month.`,
    );
  }
  try {
    await env.CACHE.put(key, String(used + 1), { expirationTtl: QUOTA_TTL });
  } catch {
    /* rate-limited or failed counter write: never turn a lookup into an error */
  }
}
