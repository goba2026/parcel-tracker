import { describe, expect, it } from 'vitest';
import { BACKUP_KEY, createStorage, migrate, STORAGE_KEY } from '../src/model/storage';
import type { Package } from '../src/model/types';
import { MemoryStorage, ThrowingStorage } from './helpers';

const pkg = (n: string, extra: Partial<Package> = {}): Package => ({
  id: `id-${n}`,
  number: n,
  carrier: 'ups',
  carrierSource: 'detected',
  addedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('storage', () => {
  it('round-trips packages in a versioned envelope', () => {
    const mem = new MemoryStorage();
    const s = createStorage(mem);
    const list = [pkg('AAA', { label: 'Headphones' }), pkg('BBB')];
    s.save(list);
    expect(JSON.parse(mem.getItem(STORAGE_KEY)!)).toEqual({ version: 1, packages: list });
    expect(createStorage(mem).load()).toEqual(list);
  });

  it('starts empty when nothing is stored', () => {
    expect(createStorage(new MemoryStorage()).load()).toEqual([]);
  });

  it('round-trips a saved live status', () => {
    const mem = new MemoryStorage();
    const withStatus = pkg('AAA', {
      status: {
        number: 'AAA',
        carrier: 'ups',
        source: 'ship24',
        fetchedAt: '2026-12-01T10:00:00.000Z',
        status: 'in_transit',
        lastEvent: 'Departed facility',
        eta: '2026-12-09',
        events: [{ at: '2026-12-01T09:00:00.000Z', text: 'Departed facility', location: 'Leeds, GB' }],
        needsAction: [],
      },
    });
    createStorage(mem).save([withStatus]);
    expect(createStorage(mem).load()).toEqual([withStatus]);
  });

  it('loads old rows without status, and drops a status it cannot use without losing the row', () => {
    const mem = new MemoryStorage();
    const row = { id: 'a', number: 'AAA111', carrier: 'ups', carrierSource: 'detected', addedAt: '2026-01-01T00:00:00.000Z' };
    mem.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        packages: [
          row,
          { ...row, id: 'b', number: 'BBB222', status: { source: 'manual', stage: 'in_transit' } },
          { ...row, id: 'c', number: 'CCC333', status: 'garbage' },
          { ...row, id: 'd', number: 'DDD444', status: { source: 'ship24', fetchedAt: '2026-01-02T00:00:00Z', status: 'weird', events: [{ nope: 1 }, { at: 'bad', text: 'x' }], needsAction: 'x' } },
        ],
      }),
    );
    const loaded = createStorage(mem).load();
    expect(loaded).toHaveLength(4);
    expect(loaded[0]!.status).toBeUndefined();
    expect(loaded[1]!.status).toBeUndefined();
    expect(loaded[2]!.status).toBeUndefined();
    expect(loaded[3]!.status).toMatchObject({ status: 'unknown', events: [], needsAction: [] });
  });

  it('corrupt JSON: does not throw, starts empty, backs up the raw text', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, '{not json');
    expect(createStorage(mem).load()).toEqual([]);
    expect(mem.getItem(BACKUP_KEY)).toBe('{not json');
  });

  it('wrong shape is treated as corrupt', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, JSON.stringify({ version: 1, packages: 'nope' }));
    expect(createStorage(mem).load()).toEqual([]);
    expect(mem.getItem(BACKUP_KEY)).not.toBeNull();
  });

  it('drops invalid records but keeps good ones (and backs up)', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, JSON.stringify({ version: 1, packages: [pkg('AAA'), { id: 5 }, null] }));
    expect(createStorage(mem).load()).toEqual([pkg('AAA')]);
    expect(mem.getItem(BACKUP_KEY)).not.toBeNull();
  });

  it('data from a newer version is not clobbered silently', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, JSON.stringify({ version: 99, packages: [pkg('AAA')] }));
    expect(createStorage(mem).load()).toEqual([]);
    expect(mem.getItem(BACKUP_KEY)).not.toBeNull();
  });

  it('quarantines malformed rows (bad number, lone surrogate, empty, duplicates) and keeps the rest', () => {
    const mem = new MemoryStorage();
    const rows = [
      pkg('GOOD'),
      pkg('BAD\uD800', { id: 'surrogate' }),
      pkg('', { id: 'empty' }),
      pkg(' - ', { id: 'dashes' }),
      { ...pkg('X'), id: 'num', number: 5 },
      { ...pkg('Y'), id: 'date', addedAt: 7 },
      pkg('GOOD', { id: 'dupe-number' }),
    ];
    const raw = JSON.stringify({ version: 1, packages: rows });
    mem.setItem(STORAGE_KEY, raw);
    const s = createStorage(mem);
    expect(s.load().map((p) => p.number)).toEqual(['GOOD']);
    expect(mem.getItem(BACKUP_KEY)).toBe(raw);
    expect(s.problem).toBe('none'); // quarantine is not a storage failure
  });

  it('coerces an unknown or inherited carrier id to unknown instead of crashing', () => {
    const mem = new MemoryStorage();
    const rows = ['constructor', '__proto__', 'martian-post', 42].map((carrier, i) => ({
      ...pkg(`N${i}`),
      id: `id${i}`,
      carrier,
    }));
    mem.setItem(STORAGE_KEY, JSON.stringify({ version: 1, packages: rows }));
    const loaded = createStorage(mem).load();
    expect(loaded).toHaveLength(4);
    expect(loaded.every((p) => p.carrier === 'unknown')).toBe(true);
  });

  it('normalizes saved USPS rows that still carry a 420 + ZIP prefix', () => {
    const mem = new MemoryStorage();
    mem.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, packages: [pkg('42012345' + '9400000000000000000000', { carrier: 'usps' })] }),
    );
    expect(createStorage(mem).load()[0]!.number).toBe('9400000000000000000000');
  });

  it('unreadable data is never overwritten: the app runs in memory and says so', () => {
    for (const original of ['{not json', JSON.stringify({ version: 99, packages: [pkg('AAA')] })]) {
      const mem = new MemoryStorage();
      mem.setItem(STORAGE_KEY, original);
      const s = createStorage(mem);
      expect(s.load()).toEqual([]);
      expect(s.problem).toBe('unreadable');
      expect(s.persistent).toBe(false);
      s.save([pkg('NEW')]);
      expect(mem.getItem(STORAGE_KEY)).toBe(original); // untouched
      expect(s.load()).toEqual([pkg('NEW')]); // still usable this session
      expect(createStorage(mem).load()).toEqual([]); // a fresh load still sees the original
    }
  });

  it('reset() keeps a backup copy, then writes normally again', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, '{not json');
    const s = createStorage(mem);
    s.load();
    s.reset();
    expect(mem.getItem(BACKUP_KEY)).toBe('{not json');
    expect(mem.getItem(STORAGE_KEY)).toBeNull();
    expect(s.problem).toBe('none');
    s.save([pkg('AAA')]);
    expect(createStorage(mem).load()).toEqual([pkg('AAA')]);
  });

  it('reports not-saved when writes fail or there is no storage', () => {
    const s = createStorage(new ThrowingStorage());
    expect(s.problem).toBe('none');
    s.save([pkg('AAA')]);
    expect(s.problem).toBe('not-saved');
    expect(createStorage(null).problem).toBe('not-saved');
  });

  it('runs the migration hook for older versions', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, JSON.stringify({ version: 0, items: [pkg('AAA')] }));
    const s = createStorage(mem, { 0: (d) => ({ version: 1, packages: d.items }) });
    expect(s.load()).toEqual([pkg('AAA')]);
  });

  it('migrate() chains steps and rejects gaps', () => {
    const steps = {
      0: (d: Record<string, unknown>) => ({ ...d, version: 1 }),
      1: (d: Record<string, unknown>) => ({ ...d, version: 2 }),
    };
    expect(migrate({ version: 0, packages: [] }, steps, 2)).toEqual({ version: 2, packages: [] });
    expect(migrate({ version: 0, packages: [] }, {}, 1)).toBeNull();
    expect(migrate('junk')).toBeNull();
    expect(migrate({ packages: [] })).toBeNull();
  });

  it('falls back to memory when writes throw (quota / private mode)', () => {
    const s = createStorage(new ThrowingStorage());
    expect(s.persistent).toBe(true);
    expect(() => s.save([pkg('AAA')])).not.toThrow();
    expect(s.persistent).toBe(false);
    expect(s.load()).toEqual([pkg('AAA')]); // still readable this session
  });

  it('falls back to memory when reads throw', () => {
    const s = createStorage(new ThrowingStorage(true));
    expect(s.load()).toEqual([]);
    expect(s.persistent).toBe(false);
  });

  it('works with no storage at all', () => {
    const s = createStorage(null);
    s.save([pkg('AAA')]);
    expect(s.load()).toEqual([pkg('AAA')]);
  });
});
