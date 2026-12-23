import { normalizeNumber } from '../carriers/detect';
import { CARRIERS } from '../carriers/registry';
import { sanitizeStatus } from '../status/sanitize';
import type { Package } from './types';

/** The subset of the Web Storage API we use (lets tests inject a fake). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const STORAGE_KEY = 'parcel-tracker:data';
export const BACKUP_KEY = 'parcel-tracker:data:corrupt-backup';
export const CURRENT_VERSION = 1;

export type RawEnvelope = { version: number; packages: unknown[] };
/** migrations[n] upgrades stored data from version n to n + 1. */
export type Migrations = Record<number, (data: Record<string, unknown>) => Record<string, unknown>>;
export const MIGRATIONS: Migrations = {}; // nothing to migrate yet

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Upgrade parsed JSON to the target version. Returns null if it can't be understood. */
export function migrate(
  data: unknown,
  migrations: Migrations = MIGRATIONS,
  target: number = CURRENT_VERSION,
): RawEnvelope | null {
  let cur = data;
  for (let i = 0; i < 100; i++) {
    if (!isRecord(cur) || typeof cur.version !== 'number') return null;
    if (cur.version === target) {
      return Array.isArray(cur.packages) ? { version: target, packages: cur.packages } : null;
    }
    const step = migrations[cur.version];
    if (cur.version > target || !step) return null; // data from a newer app, or a gap
    cur = step(cur);
  }
  return null;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Validate (and gently repair) one saved row so it can never crash rendering.
 * Returns null when the row is unusable. An unknown carrier becomes 'unknown'.
 */
export function sanitizePackage(v: unknown): Package | null {
  if (!isRecord(v)) return null;
  if (typeof v.id !== 'string' || typeof v.addedAt !== 'string') return null;
  if (typeof v.number !== 'string' || LONE_SURROGATE.test(v.number)) return null;
  const number = normalizeNumber(v.number); // also strips a USPS 420 + ZIP prefix
  if (!number) return null;
  const carrier =
    typeof v.carrier === 'string' && Object.hasOwn(CARRIERS, v.carrier) ? (v.carrier as Package['carrier']) : 'unknown';
  const label = typeof v.label === 'string' && !LONE_SURROGATE.test(v.label) ? v.label : undefined;
  const status = sanitizeStatus(v.status); // old rows without (or with unusable) status just have none
  return {
    id: v.id,
    number,
    carrier,
    carrierSource: v.carrierSource === 'manual' ? 'manual' : 'detected',
    ...(label !== undefined ? { label } : {}),
    addedAt: v.addedAt,
    ...(status ? { status } : {}),
  };
}

/** What, if anything, is wrong with saving right now. */
export type StorageProblem = 'none' | 'not-saved' | 'unreadable';

export interface PackageStorage {
  load(): Package[];
  save(packages: readonly Package[]): void;
  /** false once we've fallen back to memory (e.g. Safari private mode). */
  readonly persistent: boolean;
  /**
   * 'not-saved': writes fail, the list lives in memory only.
   * 'unreadable': the saved data is corrupt or from a newer version; it is left
   * untouched and the app works in memory until reset() is called.
   */
  readonly problem: StorageProblem;
  /** Explicit user choice: keep a backup copy of the unreadable data, then start a new list. */
  reset(): void;
}

/** localStorage, or null when even touching it throws (blocked cookies etc.). */
export function defaultBacking(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createStorage(
  backing: StorageLike | null = defaultBacking(),
  migrations: Migrations = MIGRATIONS,
): PackageStorage {
  let useMemory = backing === null;
  let locked = false; // saved envelope unreadable / newer: never overwrite it
  let memory: string | null = null;

  // Keep a copy of data we couldn't fully use so nothing is silently lost.
  const backup = (raw: string) => {
    if (!backing) return;
    try {
      if (backing.getItem(BACKUP_KEY) !== raw) backing.setItem(BACKUP_KEY, raw);
    } catch {
      /* best effort */
    }
  };

  return {
    get persistent() {
      return !useMemory && !locked;
    },
    get problem() {
      return locked ? 'unreadable' : useMemory ? 'not-saved' : 'none';
    },
    load() {
      let raw: string | null = memory;
      let live = false; // true when raw came from real storage
      if (backing && !useMemory && !locked) {
        try {
          raw = backing.getItem(STORAGE_KEY);
          live = true;
        } catch {
          useMemory = true;
        }
      }
      if (raw === null) return [];

      let env: RawEnvelope | null = null;
      try {
        env = migrate(JSON.parse(raw), migrations);
      } catch {
        env = null;
      }
      if (!env) {
        if (live) {
          backup(raw);
          locked = true; // leave the original exactly as it is
        }
        return [];
      }

      const seenIds = new Set<string>();
      const seenNumbers = new Set<string>();
      const packages: Package[] = [];
      for (const row of env.packages) {
        const p = sanitizePackage(row);
        if (!p || seenIds.has(p.id) || seenNumbers.has(p.number)) continue;
        seenIds.add(p.id);
        seenNumbers.add(p.number);
        packages.push(p);
      }
      // Quarantine: skipped rows stay recoverable under the backup key.
      if (live && packages.length !== env.packages.length) backup(raw);
      return packages;
    },
    save(packages) {
      const json = JSON.stringify({ version: CURRENT_VERSION, packages });
      if (backing && !useMemory && !locked) {
        try {
          backing.setItem(STORAGE_KEY, json);
          return;
        } catch {
          useMemory = true; // quota exceeded / private mode: keep working in memory
        }
      }
      memory = json;
    },
    reset() {
      if (!locked) return;
      if (backing) {
        try {
          const raw = backing.getItem(STORAGE_KEY);
          if (raw !== null) backup(raw);
          backing.removeItem(STORAGE_KEY);
        } catch {
          useMemory = true;
        }
      }
      locked = false;
      memory = null;
    },
  };
}
