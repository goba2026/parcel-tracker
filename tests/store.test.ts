import { describe, expect, it, vi } from 'vitest';
import { BACKUP_KEY, createStorage, STORAGE_KEY } from '../src/model/storage';
import { createStore, windowStorageHook } from '../src/model/store';
import { MemoryStorage } from './helpers';

let tabs = 0; // distinct id prefix per extra "tab" sharing one storage
function setup(mem = new MemoryStorage(), prefix = 'id') {
  let n = 0;
  let t = Date.parse('2026-01-01T00:00:00Z') + tabs++ * 100_000;
  const store = createStore(createStorage(mem), {
    newId: () => `${prefix}-${++n}`,
    now: () => new Date((t += 1000)),
    watchExternal: () => () => {},
  });
  return { store, mem };
}

const add = (store: ReturnType<typeof setup>['store'], number: string, label?: string) =>
  store.add({ number, carrier: 'ups', carrierSource: 'detected', label });

describe('store', () => {
  it('adds, normalizes and lists newest first', () => {
    const { store } = setup();
    add(store, 'aaa-111', '  Headphones ');
    add(store, 'bbb 222');
    const list = store.list();
    expect(list.map((p) => p.number)).toEqual(['BBB222', 'AAA111']);
    expect(list[1]!.label).toBe('Headphones');
    expect(list[0]!.label).toBeUndefined();
    expect(list[0]!.id).toBe('id-2');
  });

  it('rejects empty input', () => {
    expect(add(setup().store, ' - ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects duplicates regardless of formatting', () => {
    const { store } = setup();
    add(store, 'AAA111');
    const r = add(store, 'aaa 111');
    expect(r).toMatchObject({ ok: false, reason: 'duplicate' });
    expect(store.list()).toHaveLength(1);
  });

  it('adds a batch in paste order with one notification, skipping saved and repeated numbers', () => {
    const { store, mem } = setup();
    add(store, 'AAA111', 'Saved');
    const listener = vi.fn();
    store.subscribe(listener);
    const results = store.addMany(['BBB222', 'aaa-111', 'bbb 222', 'CCC333'].map((number) => ({
      number, carrier: 'ups', carrierSource: 'detected',
    })));
    expect(results.map((r) => r.ok)).toEqual([true, false, false, true]);
    expect(listener).toHaveBeenCalledOnce();
    expect(setup(mem).store.list().map((p) => p.label ?? p.number)).toEqual(['BBB222', 'CCC333', 'Saved']);
  });

  it('renames via update, trims the nickname and clears it when blank', () => {
    const { store, mem } = setup();
    add(store, 'AAA111');
    const original = store.list()[0];
    store.update(original.id, { label: '  Shoes  ' });
    expect(setup(mem).store.list()).toEqual([{ ...original, label: 'Shoes' }]);
    store.update(original.id, { label: '   ' });
    expect(store.list()[0]).not.toHaveProperty('label');
    expect(setup(mem).store.list()).toEqual([original]);
  });

  it('removes, and restore puts it back in its original place', () => {
    const { store } = setup();
    add(store, 'AAA');
    const b = add(store, 'BBB');
    add(store, 'CCC');
    const removed = store.remove(b.ok ? b.pkg.id : '')!;
    expect(store.list().map((p) => p.number)).toEqual(['CCC', 'AAA']);
    store.restore(removed);
    expect(store.list().map((p) => p.number)).toEqual(['CCC', 'BBB', 'AAA']);
    store.restore(removed); // second restore is a no-op
    expect(store.list()).toHaveLength(3);
  });

  it.each([0, 1, 2])('restores batch item %i in paste order even after another tab adds a package', (index) => {
    const { store, mem } = setup();
    store.addMany(['AAA', 'BBB', 'CCC'].map((number) => ({ number, carrier: 'ups', carrierSource: 'detected' })));
    const original = store.list();
    const removed = store.remove(original[index].id)!;
    add(setup(mem, 'other').store, 'NEW');
    store.restore(removed);
    expect(store.list().map((p) => p.number)).toEqual(['NEW', 'AAA', 'BBB', 'CCC']);
    expect(setup(mem).store.list().slice(1)).toEqual(original);
  });

  it('keeps the first batch item ahead of its peers if another tab removes the next item', () => {
    const { store, mem } = setup();
    store.addMany(['AAA', 'BBB', 'CCC'].map((number) => ({ number, carrier: 'ups', carrierSource: 'detected' })));
    const [first, second] = store.list();
    const removed = store.remove(first.id)!;
    setup(mem, 'other').store.remove(second.id);
    store.restore(removed);
    expect(store.list().map((p) => p.number)).toEqual(['AAA', 'CCC']);
  });

  it('restores after the nearest surviving earlier batch item when another tab deletes its neighbour', () => {
    const { store, mem } = setup();
    store.addMany(['A', 'B', 'C'].map((number) => ({ number, carrier: 'ups', carrierSource: 'detected' })));
    const [a, b, c] = store.list();
    const removed = store.remove(c.id)!;
    setup(mem, 'other').store.remove(b.id);
    store.restore(removed);
    expect(store.list()).toEqual([a, c]);
  });

  it('restores before a surviving later peer when another tab removes the next item and prepends a package', () => {
    const { store, mem } = setup();
    store.addMany(['A', 'B', 'C'].map((number) => ({ number, carrier: 'ups', carrierSource: 'detected' })));
    const [a, b, c] = store.list();
    const removed = store.remove(a.id)!;
    const other = setup(mem, 'other').store;
    other.remove(b.id);
    add(other, 'NEW');
    store.restore(removed);
    expect(store.list()).toEqual([other.list()[0], a, c]);
    expect(createStorage(mem).load().map((p) => p.number)).toEqual(['NEW', 'A', 'C']);
  });

  it('prefers the previous neighbour when another tab restores a row between the neighbours', () => {
    const { store, mem } = setup();
    store.addMany(['A', 'B', 'C', 'D'].map((number) => ({ number, carrier: 'ups', carrierSource: 'detected' })));
    const original = store.list();
    const other = setup(mem, 'other').store;
    const c = other.remove(original[2].id)!;
    const b = store.remove(original[1].id)!;
    other.restore(c); // B is missing, so C goes just before D.
    expect(other.list().map((p) => p.number)).toEqual(['A', 'C', 'D']);
    store.restore(b); // A and D both survive; insert immediately after A.
    expect(store.list()).toEqual(original);
  });

  it('remove of unknown id returns undefined', () => {
    expect(setup().store.remove('nope')).toBeUndefined();
  });

  it('updates with a partial and never changes the id', () => {
    const { store } = setup();
    const r = add(store, 'AAA');
    const id = r.ok ? r.pkg.id : '';
    const next = store.update(id, { carrier: 'dhl', carrierSource: 'manual', id: 'hacked' } as never);
    expect(next).toMatchObject({ id, carrier: 'dhl', carrierSource: 'manual', number: 'AAA' });
    expect(store.update('missing', { label: 'x' })).toBeUndefined();
  });

  it('persists and reloads', () => {
    const { store, mem } = setup();
    add(store, 'AAA', 'Thing');
    expect(setup(mem).store.list()).toEqual(store.list());
  });

  it('two tabs: a stale tab merges with the saved list instead of overwriting it', () => {
    const mem = new MemoryStorage();
    const tabA = setup(mem, 'a').store;
    const tabB = setup(mem, 'b').store; // opened before A adds anything
    add(tabA, 'AAA');
    add(tabB, 'BBB'); // B's in-memory snapshot is stale
    expect(tabB.list().map((p) => p.number).sort()).toEqual(['AAA', 'BBB']);
    expect(createStorage(mem).load().map((p) => p.number).sort()).toEqual(['AAA', 'BBB']);

    // removing / updating / restoring also work from the fresh list
    const c = add(tabA, 'CCC');
    const idC = c.ok ? c.pkg.id : '';
    expect(tabB.update(idC, { label: 'from B' })).toMatchObject({ label: 'from B' });
    expect(tabA.remove(idC)).toMatchObject({ number: 'CCC', label: 'from B' });
    expect(createStorage(mem).load().map((p) => p.number).sort()).toEqual(['AAA', 'BBB']);
    // B removes something A already removed: no-op, but B catches up and re-renders
    const seen = vi.fn();
    tabB.subscribe(seen);
    expect(tabB.remove(idC)).toBeUndefined();
    expect(tabB.list()).toHaveLength(2);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a duplicate check sees numbers added by another tab', () => {
    const mem = new MemoryStorage();
    const tabA = setup(mem, 'a').store;
    const tabB = setup(mem, 'b').store;
    add(tabA, 'AAA');
    expect(add(tabB, 'aaa')).toMatchObject({ ok: false, reason: 'duplicate' });
    expect(tabB.list()).toHaveLength(1); // and it caught up
  });

  it('reloads and notifies when another tab changes the list (storage event hook)', () => {
    const mem = new MemoryStorage();
    let fire = () => {};
    const unsub = vi.fn();
    const watchExternal = (cb: () => void) => {
      fire = cb;
      return unsub;
    };
    const store = createStore(createStorage(mem), { watchExternal });
    const fn = vi.fn();
    store.subscribe(fn);
    add(setup(mem, 'other').store, 'OTHER'); // another tab writes
    expect(store.list()).toHaveLength(0); // not seen yet
    fire();
    expect(store.list().map((p) => p.number)).toEqual(['OTHER']);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('the default hook listens for the window storage event (key filter)', () => {
    const calls: string[] = [];
    const listeners: ((e: { key: string | null }) => void)[] = [];
    vi.stubGlobal('window', {
      addEventListener: (_: string, h: never) => listeners.push(h),
      removeEventListener: () => {},
    });
    try {
      windowStorageHook(() => calls.push('x'));
      listeners[0]!({ key: 'something-else' });
      listeners[0]!({ key: STORAGE_KEY });
      listeners[0]!({ key: null });
      expect(calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports storage problems and lets the user reset unreadable data', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, '{not json');
    const { store } = setup(mem);
    expect(store.problem()).toBe('unreadable');
    add(store, 'AAA');
    expect(mem.getItem(STORAGE_KEY)).toBe('{not json'); // original untouched
    store.resetStorage();
    expect(store.problem()).toBe('none');
    expect(store.list().map((p) => p.number)).toEqual(['AAA']); // this session's list is kept
    expect(createStorage(mem).load().map((p) => p.number)).toEqual(['AAA']);
    expect(mem.getItem(BACKUP_KEY)).toBe('{not json');
  });

  it('notifies subscribers on changes until unsubscribed', () => {
    const { store } = setup();
    const fn = vi.fn();
    const off = store.subscribe(fn);
    const r = add(store, 'AAA');
    store.update(r.ok ? r.pkg.id : '', { label: 'x' });
    store.remove(r.ok ? r.pkg.id : '');
    expect(fn).toHaveBeenCalledTimes(3);
    off();
    add(store, 'BBB');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
