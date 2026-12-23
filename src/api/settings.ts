import type { StorageLike } from '../model/storage';

/**
 * Where the status service lives and the shared passphrase for it. Kept in
 * localStorage under its own key, on this device only. The passphrase is a
 * shared secret that only keeps strangers from using your Worker; it is not an
 * account password.
 */
export type Settings = { workerUrl: string; passphrase: string };

export const SETTINGS_KEY = 'parcel-tracker:settings';

export const EMPTY_SETTINGS: Settings = { workerUrl: '', passphrase: '' };

export function loadSettings(backing: StorageLike | null): Settings {
  if (!backing) return { ...EMPTY_SETTINGS };
  try {
    const raw = backing.getItem(SETTINGS_KEY);
    if (!raw) return { ...EMPTY_SETTINGS };
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return { ...EMPTY_SETTINGS };
    const o = v as Record<string, unknown>;
    const url = typeof o.workerUrl === 'string' ? o.workerUrl : '';
    return {
      workerUrl: validateWorkerUrl(url).ok ? url : '',
      passphrase: typeof o.passphrase === 'string' ? o.passphrase : '',
    };
  } catch {
    return { ...EMPTY_SETTINGS };
  }
}

/** Returns false when the browser refused to save (private mode, full storage). */
export function saveSettings(backing: StorageLike | null, s: Settings): boolean {
  if (!backing) return false;
  try {
    backing.setItem(SETTINGS_KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export function defaultSettingsBacking(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export type UrlCheck = { ok: true; value: string } | { ok: false; message: string };

/** Empty (same website) or an https address. http is accepted only for a local test server. */
export function validateWorkerUrl(input: string): UrlCheck {
  const t = input.trim();
  if (!t) return { ok: true, value: '' };
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return { ok: false, message: 'That doesn’t look like a web address. It should start with https://' };
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    return { ok: false, message: 'The address must start with https://' };
  }
  if (u.username || u.password) return { ok: false, message: 'Please leave out any user name or password.' };
  const path = u.pathname.replace(/\/+$/, '').replace(/\/track$/, '');
  return { ok: true, value: `${u.origin}${path}` };
}

/** The full URL to POST to. Empty setting = the website the app was loaded from. */
export function trackEndpoint(s: Settings): string {
  return `${s.workerUrl.replace(/\/+$/, '')}/track`;
}
