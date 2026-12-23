/** The small part of Workers KV this code uses (lets tests pass a fake). */
export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface Env {
  /** Cache and monthly-quota counter. */
  CACHE: KVLike;
  /** Static files of the PWA (present when deployed with [assets]). */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  /** Exact origin allowed to call /track from another site. Empty = same origin only. */
  ALLOWED_ORIGIN?: string;
  SHIP24_ENDPOINT?: string;
  SHIP24_MONTHLY_LIMIT?: string;
  // Secrets (wrangler secret put). Never logged, never returned.
  DHL_API_KEY?: string;
  SHIP24_API_KEY?: string;
  APP_PASSPHRASE?: string;
}

/** Thrown inside handlers; turned into a JSON error response by index.ts. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const UPSTREAM_TIMEOUT_MS = 55_000;

export type UpstreamAnswer = { status: number; ok: boolean; text: string };

/**
 * fetch() with a hard timeout that covers the whole answer, body included: the
 * timer is cleared only after the body has been read, so a server that sends
 * headers and then stalls is still cut off (504). Redirects are never followed,
 * so credentials are never sent to another address; any 3xx is an upstream
 * error. The body is read only for 2xx answers. Upstream URLs are never logged.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = UPSTREAM_TIMEOUT_MS,
): Promise<UpstreamAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
    if ((res.status >= 300 && res.status < 400) || res.status === 0 || (res.type as string) === 'opaqueredirect') {
      await res.body?.cancel().catch(() => {});
      throw new HttpError(502, 'upstream_error', 'The tracking service had a problem. Please try again later.');
    }
    const ok = res.status >= 200 && res.status < 300;
    let text = '';
    if (ok) text = await res.text();
    else await res.body?.cancel().catch(() => {});
    return { status: res.status, ok, text };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
      throw new HttpError(504, 'courier_timeout', 'The courier took too long to answer. Please try again in a minute.');
    }
    throw new HttpError(502, 'upstream_error', "Couldn't reach the courier's tracking service. Please try again later.");
  } finally {
    clearTimeout(timer);
  }
}
