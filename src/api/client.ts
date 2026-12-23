import { sanitizeStatus } from '../status/sanitize';
import type { TrackResponse } from '../status/types';
import { trackEndpoint } from './settings';
import type { Settings } from './settings';

export const CLIENT_TIMEOUT_MS = 60_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type TrackResult =
  | { ok: true; data: TrackResponse; tooSoon: boolean }
  | { ok: false; code: string; message: string };

/**
 * Codes after which trying the next package in a "Refresh all" run is pointless:
 * the passphrase is wrong or missing, so every other package would fail the same way.
 * Per-package problems (quota, courier errors, timeouts) must NOT stop the run.
 */
export const STOP_ALL_CODES = new Set(['unauthorized', 'no_passphrase']);

const fail = (code: string, message: string): TrackResult => ({ ok: false, code, message });

export const MESSAGES = {
  offline: "You're offline - showing the last update",
  unauthorized: "Passphrase didn't match - check Settings",
  noPassphrase: 'Add your passphrase in Settings first.',
  timeout: 'The courier is slow to answer. Please try again in a minute.',
  noServer: "Couldn't reach the status service. Check the address in Settings.",
  notYourTracker: 'That address is not your tracker. Check the address in Settings.',
  cantConnect: "Couldn't connect to that address. Check the address and your connection.",
  generic: 'Something went wrong while checking. Please try again later.',
} as const;

export interface ClientDeps {
  fetch: FetchLike;
  getSettings: () => Settings;
  timeoutMs?: number;
  isOnline?: () => boolean;
}

/** What came back, with the body already read (inside the timeout). */
type Raw = { status: number; ok: boolean; text: string };

export function createClient(deps: ClientDeps) {
  const timeoutMs = deps.timeoutMs ?? CLIENT_TIMEOUT_MS;
  const online = deps.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  /**
   * One POST. The timer keeps running until the BODY has been read, so a server
   * that sends headers and then stalls is still cut off. Redirects are refused:
   * the passphrase must only ever go to the address that was typed in.
   */
  async function post(payload: unknown): Promise<{ raw: Raw } | { net: true } | TrackResult> {
    const settings = deps.getSettings();
    if (!settings.passphrase) return fail('no_passphrase', MESSAGES.noPassphrase);
    if (!online()) return fail('offline', MESSAGES.offline);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await deps.fetch(trackEndpoint(settings), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Passphrase': settings.passphrase },
        body: JSON.stringify(payload),
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
      });
      const text = await res.text();
      return { raw: { status: res.status, ok: res.ok, text } };
    } catch (e) {
      if (controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
        return fail('timeout', MESSAGES.timeout);
      }
      return { net: true }; // a network failure, a refused redirect, or an unreadable body
    } finally {
      clearTimeout(timer);
    }
  }

  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };

  function errorFrom(raw: Raw): TrackResult {
    let code = '';
    let message = '';
    const body = parse(raw.text);
    const err = (body as { error?: { code?: unknown; message?: unknown } } | null | undefined)?.error;
    if (typeof err?.code === 'string') code = err.code;
    if (typeof err?.message === 'string') message = err.message.slice(0, 300);
    if (raw.status === 401 || code === 'unauthorized') return fail('unauthorized', MESSAGES.unauthorized);
    if (!code) return fail('no_server', raw.status === 404 || raw.status === 405 ? MESSAGES.noServer : MESSAGES.generic);
    return fail(code, message || MESSAGES.generic);
  }

  return {
    async track(number: string, carrier: string, force: boolean): Promise<TrackResult> {
      const sent = await post({ number, carrier, force });
      if ('net' in sent) return fail('offline', MESSAGES.offline); // the usual cause is no connection
      if (!('raw' in sent)) return sent;
      const { raw } = sent;
      if (!raw.ok) return errorFrom(raw);
      const body = parse(raw.text);
      const data = sanitizeStatus(body);
      const tooSoon = (body as { refreshTooSoon?: unknown } | null | undefined)?.refreshTooSoon === true;
      return data ? { ok: true, data: { ...data, number, carrier }, tooSoon } : fail('bad_answer', MESSAGES.generic);
    },

    /**
     * Checks the address and passphrase without asking any courier. It sends a
     * deliberately invalid number ("!"): the service checks the passphrase first
     * and only then rejects the number with 400 invalid_number, the one answer
     * that proves "this is my tracker and the passphrase is right". A plain web
     * page answering 2xx (the static fallback) is NOT that answer.
     */
    async ping(): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
      const sent = await post({ number: '!' });
      if ('net' in sent) {
        // Online but the request failed: the address is the problem, not the user's connection.
        return online() ? fail('no_connect', MESSAGES.cantConnect) : fail('offline', MESSAGES.offline);
      }
      if (!('raw' in sent)) return sent;
      const { raw } = sent;
      if (raw.status === 401) return fail('unauthorized', MESSAGES.unauthorized);
      const body = parse(raw.text) as { error?: { code?: unknown } } | null | undefined;
      if (raw.status === 400 && body?.error?.code === 'invalid_number') return { ok: true };
      if (raw.ok) return fail('not_tracker', MESSAGES.notYourTracker);
      const err = errorFrom(raw);
      if (!err.ok && err.code === 'no_server') return fail('not_tracker', MESSAGES.notYourTracker);
      return err;
    },
  };
}

export type Client = ReturnType<typeof createClient>;
