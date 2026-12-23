// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_KEY } from '../src/api/settings';
import { createStorage } from '../src/model/storage';
import { createStore } from '../src/model/store';
import type { PackageStore } from '../src/model/store';
import type { Stage, TrackEvent, TrackResponse } from '../src/status/types';
import { mountApp } from '../src/ui/app';
import type { AppDeps } from '../src/ui/app';
import { MemoryStorage } from './helpers';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const qa = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = async (el: HTMLElement) => {
  el.click();
  await flush();
};

function status(over: Partial<TrackResponse> & { events?: TrackEvent[] } = {}): TrackResponse {
  return {
    number: 'AAA111',
    carrier: 'ups',
    source: 'ship24',
    fetchedAt: minutesAgo(5),
    status: 'in_transit',
    lastEvent: 'Departed facility',
    location: 'Leeds, GB',
    events: [
      { at: '2026-12-06T10:00:00.000Z', text: 'Departed facility', location: 'Leeds, GB' },
      { at: '2026-12-05T08:00:00.000Z', text: 'Label created' },
    ],
    needsAction: [],
    ...over,
  };
}

const jsonRes = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });

type Ctx = { store: PackageStore; mem: MemoryStorage; settings: MemoryStorage; fetch: ReturnType<typeof vi.fn> };

function mount(opts: { fetch?: (url: string, init?: RequestInit) => Promise<Response>; deps?: AppDeps; passphrase?: string } = {}): Ctx {
  document.body.innerHTML = '<div id="app"></div>';
  const mem = new MemoryStorage();
  const settings = new MemoryStorage();
  if (opts.passphrase !== '') {
    settings.setItem(SETTINGS_KEY, JSON.stringify({ workerUrl: '', passphrase: opts.passphrase ?? 'test-passphrase' }));
  }
  const store = createStore(createStorage(mem), { watchExternal: () => () => {} });
  const fetch = vi.fn(opts.fetch ?? (async () => jsonRes(status())));
  mountApp(q('#app'), store, { fetch, settingsStorage: settings, now: () => NOW, clipboard: null, ...opts.deps });
  return { store, mem, settings, fetch };
}

const addPkg = (store: PackageStore, number: string, extra: { label?: string; carrier?: 'ups' | 'dhl' | 'usps' } = {}) => {
  const r = store.add({ number, carrier: extra.carrier ?? 'ups', carrierSource: 'detected', ...(extra.label ? { label: extra.label } : {}) });
  if (!r.ok) throw new Error('add failed');
  return r.pkg;
};

describe('phone-first form', () => {
  beforeEach(() => mount());

  it('has a large, iOS-friendly paste field and a Paste button', () => {
    const n = q<HTMLInputElement>('#number');
    expect(n.getAttribute('inputmode')).toBe('text');
    expect(n.getAttribute('autocapitalize')).toBe('off');
    expect(n.getAttribute('enterkeyhint')).toBe('done');
    expect(n.getAttribute('autocorrect')).toBe('off');
    expect(n.getAttribute('spellcheck')).toBe('false');
    expect(n.getAttribute('autocomplete')).toBe('off');
    expect(q('main').firstElementChild).toBe(q('#paste-btn'));
    expect(q('#paste-btn').textContent).toBe('Paste tracking number(s)');
    expect(q('#paste-btn').getAttribute('type')).toBe('button');
  });

  it('has a gear button with an accessible name', () => {
    expect(q('#settings-btn').getAttribute('aria-label')).toBe('Settings');
  });
});

describe('Paste button', () => {
  const withClipboard = (text: string | object | null) => {
    const readText = vi.fn(async () => {
      if (typeof text === 'object' && text !== null) throw text;
      return text ?? '';
    });
    return { readText, ctx: mount({ deps: { clipboard: { readText } } }) };
  };

  it('reads the clipboard on tap, fills the field, runs detection and offers one-tap Add', async () => {
    const { readText, ctx } = withClipboard(' 1z 999 aa1 0123 456 784 ');
    await click(q('#paste-btn'));
    expect(readText).toHaveBeenCalledOnce();
    expect(q<HTMLInputElement>('#number').value).toBe('1Z999AA10123456784');
    expect(q('#detected').textContent).toBe('Detected: UPS');
    expect(q('#found').hidden).toBe(false);
    expect(q('#found').textContent).toContain('1Z999AA10123456784');
    await click(q('#add-found'));
    expect(ctx.store.list().map((p) => p.number)).toEqual(['1Z999AA10123456784']);
    expect(q('#found').hidden).toBe(true);
    expect(q<HTMLInputElement>('#number').value).toBe('');
    expect(qa('li.pkg')).toHaveLength(1);
  });

  it('finds a tracking number inside clipboard text with other words', async () => {
    withClipboard('Hi! Your package 1Z999AA10123456784 shipped today.');
    await click(q('#paste-btn'));
    expect(q<HTMLInputElement>('#number').value).toBe('1Z999AA10123456784');
    expect(q('#found').hidden).toBe(false);
  });

  it('immediately adds multiple packages with detected carriers, ignoring single-add form settings', async () => {
    const { ctx } = withClipboard('1z999aa10123456784\nTBA000000000123, 123456789012 1234567890');
    addPkg(ctx.store, '1Z999AA10123456784', { label: 'Saved' });
    q<HTMLInputElement>('#nickname').value = 'One item';
    q<HTMLSelectElement>('#carrier').value = 'usps';
    q('#carrier').dispatchEvent(new Event('change'));
    await click(q('#paste-btn'));
    expect(ctx.store.list().map((p) => [p.number, p.carrier, p.carrierSource, p.label])).toEqual([
      ['TBA000000000123', 'amazon', 'detected', undefined],
      ['123456789012', 'fedex', 'detected', undefined],
      ['1234567890', 'dhl', 'detected', undefined],
      ['1Z999AA10123456784', 'ups', 'detected', 'Saved'],
    ]);
    expect(q('#message[role="status"]').textContent).toBe('Added 3 packages (1 was already in your list).');
    expect(q('#found').hidden).toBe(true);
    expect(q<HTMLInputElement>('#number').value).toBe('');
    expect(ctx.fetch).not.toHaveBeenCalled();
    await click(q('#paste-btn'));
    expect(q('#message').textContent).toBe('Added 0 packages (4 were already in your list).');
    expect(qa('li.pkg')).toHaveLength(4);
  });

  it('explains when the clipboard has no tracking number, and offers nothing to add', async () => {
    withClipboard('see you at lunch');
    await click(q('#paste-btn'));
    expect(q('#paste-note').hidden).toBe(false);
    expect(q('#paste-note').textContent).toMatch(/doesn’t look like a tracking number/);
    expect(q('#paste-note').textContent).toMatch(/Long-press the box and choose Paste/);
    expect(document.activeElement).toBe(q('#number'));
    expect(q('#found').hidden).toBe(true);
    expect(q<HTMLInputElement>('#number').value).toBe('');
  });

  it('explains an empty clipboard', async () => {
    withClipboard('');
    await click(q('#paste-btn'));
    expect(q('#paste-note').textContent).toMatch(/clipboard is empty/);
    expect(q('#paste-note').textContent).toMatch(/Long-press/);
    expect(document.activeElement).toBe(q('#number'));
  });

  it('falls back to long-press when clipboard permission is denied', async () => {
    withClipboard(new DOMException('denied', 'NotAllowedError'));
    await click(q('#paste-btn'));
    expect(q('#paste-note').hidden).toBe(false);
    expect(q('#paste-note').textContent).toMatch(/Long-press/);
    expect(document.activeElement).toBe(q('#number'));
    expect(q('#found').hidden).toBe(true);
  });

  it('falls back to long-press when the clipboard API does not exist', async () => {
    mount({ deps: { clipboard: null } });
    await click(q('#paste-btn'));
    expect(q('#paste-note').textContent).toMatch(/Long-press/);
    expect(document.activeElement).toBe(q('#number'));
  });

  it('hides the found bar and the note once you type', async () => {
    withClipboard('1Z999AA10123456784');
    await click(q('#paste-btn'));
    const n = q<HTMLInputElement>('#number');
    n.value = '1Z999AA1012345678';
    n.dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('#found').hidden).toBe(true);
  });

  it('says so when the pasted number is already in the list', async () => {
    const { ctx } = withClipboard('1Z999AA10123456784');
    addPkg(ctx.store, '1Z999AA10123456784');
    await click(q('#paste-btn'));
    await click(q('#add-found'));
    expect(q('#message').textContent).toContain('already in your list');
    expect(qa('li.pkg')).toHaveLength(1);
  });
});

describe('Rename', () => {
  it('saves an edited nickname on the right card, then clears it with Enter', () => {
    const { store } = mount();
    addPkg(store, 'BBB222');
    addPkg(store, 'AAA111', { label: 'Old' });
    q('.rename').click();
    const input = q<HTMLInputElement>('.pkg input');
    expect(document.activeElement).toBe(input);
    expect(input.maxLength).toBe(60);
    expect(input.value).toBe('Old');
    input.value = '  Shoes  ';
    q('.save-rename').click();
    expect(qa('.pkg-title').map((el) => el.textContent)).toEqual(['Shoes', 'BBB222']);
    expect(q('.pkg-number').textContent).toBe('AAA111');
    expect(document.activeElement).toBe(q('.rename'));
    q('.rename').click();
    q<HTMLInputElement>('.pkg input').value = '';
    q('.pkg input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(store.list()[0].label).toBeUndefined();
    expect(q('.pkg-title').textContent).toBe('AAA111');
    expect(q('.pkg input')).toBeNull();
  });

  it.each(['Cancel', 'Escape'])('discards a draft with %s', (action) => {
    const { store } = mount();
    addPkg(store, 'AAA111', { label: 'Original' });
    q('.rename').click();
    q<HTMLInputElement>('.pkg input').value = 'Draft';
    if (action === 'Cancel') q('.cancel-rename').click();
    else q('.pkg input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(q('.pkg input')).toBeNull();
    expect(store.list()[0].label).toBe('Original');
  });

  it('keeps a draft during a status update and saves without overwriting the update', () => {
    const { store } = mount();
    const p = addPkg(store, 'AAA111');
    q('.rename').click();
    q<HTMLInputElement>('.pkg input').value = 'Draft';
    store.update(p.id, { status: status() });
    expect(document.activeElement).toBe(q('.pkg input'));
    q('.save-rename').click();
    expect(store.list()[0]).toMatchObject({ label: 'Draft', status: { lastEvent: 'Departed facility' } });
  });
});

describe('Refresh status', () => {
  it('posts to /track with the passphrase, saves the result, and shows it', async () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111', { label: 'Headphones' });
    expect(q('.refresh').textContent).toBe('Refresh status');
    expect(q('.refresh').getAttribute('aria-label')).toBe('Refresh status for Headphones');

    await click(q('.refresh'));
    const [url, init] = ctx.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/track');
    expect((init.headers as Record<string, string>)['X-Passphrase']).toBe('test-passphrase');
    expect(JSON.parse(String(init.body))).toEqual({ number: 'AAA111', carrier: 'ups', force: true });

    expect(ctx.store.list()[0]!.status?.status).toBe('in_transit');
    expect(JSON.parse(ctx.mem.getItem('parcel-tracker:data')!).packages[0].status.lastEvent).toBe('Departed facility');
    const card = q(`li[data-id="${p.id}"]`);
    expect(card.querySelector('.status-chip')!.textContent).toBe('In transit');
    expect(card.querySelector('.last-event')!.textContent).toBe('Last event: Departed facility');
    expect(card.querySelector('.location')!.textContent).toBe('Location: Leeds, GB');
    expect(card.querySelector('.updated')!.textContent).toBe('Updated 5 min ago');
  });

  it('shows "Refreshing…" and disables the button while waiting', async () => {
    let release!: (r: Response) => void;
    const ctx = mount({ fetch: () => new Promise<Response>((r) => (release = r)) });
    addPkg(ctx.store, 'AAA111');
    q('.refresh').click();
    await flush();
    expect(q<HTMLButtonElement>('.refresh').disabled).toBe(true);
    expect(q('.refresh').textContent).toBe('Refreshing…');
    release(jsonRes(status()));
    await flush();
    expect(q<HTMLButtonElement>('.refresh').disabled).toBe(false);
    expect(q('.refresh').textContent).toBe('Refresh status');
  });

  it('keeps focus on the refresh button after the card re-renders', async () => {
    const ctx = mount();
    addPkg(ctx.store, 'AAA111');
    q('.refresh').focus();
    await click(q('.refresh'));
    expect(document.activeElement).toBe(q('.refresh'));
  });

  it('shows the ETA as a friendly date', async () => {
    const ctx = mount({ fetch: async () => jsonRes(status({ eta: '2026-12-09' })) });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(q('.eta').textContent).toMatch(/^Arriving \w{3},? \w{3} 9$/);
  });

  it('wrong passphrase: friendly message, last good snapshot kept', async () => {
    const bad = mount({ fetch: async () => jsonRes({ error: { code: 'unauthorized', message: 'x' } }, 401) });
    const p2 = addPkg(bad.store, 'AAA111');
    bad.store.update(p2.id, { status: status({ fetchedAt: minutesAgo(15) }) });
    await click(q('.refresh'));
    expect(q('.refresh-error').textContent).toBe("Passphrase didn't match - check Settings");
    expect(bad.store.list()[0]!.status?.lastEvent).toBe('Departed facility');
    expect(q('.status-chip')).not.toBeNull();
  });

  it('offline: says so and keeps showing the last update', async () => {
    const ctx = mount({
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status({ fetchedAt: minutesAgo(15) }) });
    await click(q('.refresh'));
    expect(q('.refresh-error').textContent).toBe("You're offline - showing the last update");
    expect(q('.last-event').textContent).toContain('Departed facility');
  });

  it('shows the quota message in plain text', async () => {
    const ctx = mount({
      fetch: async () => jsonRes({ error: { code: 'quota_guard', message: 'Live checks are paused for this month.' } }, 429),
    });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(q('.refresh-error').textContent).toBe('Live checks are paused for this month.');
  });

  it('asks for the passphrase when none is saved, without calling anything', async () => {
    const ctx = mount({ passphrase: '' });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(q('.refresh-error').textContent).toBe('Add your passphrase in Settings first.');
    expect(ctx.fetch).not.toHaveBeenCalled();
  });

  it('skips a card check locally until exactly 10 minutes have passed', async () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status({ fetchedAt: minutesAgo(9) }) });
    await click(q('.refresh'));
    expect(ctx.fetch).not.toHaveBeenCalled();
    expect(q('.refresh-info').textContent).toContain('10 minutes');
    ctx.store.update(p.id, { status: status({ fetchedAt: minutesAgo(10) }) });
    await click(q('.refresh'));
    expect(ctx.fetch).toHaveBeenCalledOnce();
    expect(q('.refresh-info')).toBeNull();
  });

  it('says so when the service reports the check was too soon', async () => {
    const ctx = mount({ fetch: async () => jsonRes({ ...status(), refreshTooSoon: true, cached: true }) });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(q('.refresh-info').textContent).toMatch(/already up to date/i);
  });

  it('clears an old error after a good refresh', async () => {
    let fail = true;
    const ctx = mount({
      fetch: async () => (fail ? jsonRes({ error: { code: 'upstream_error', message: 'The tracking service had a problem.' } }, 502) : jsonRes(status())),
    });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(q('.refresh-error')).not.toBeNull();
    fail = false;
    await click(q('.refresh'));
    expect(q('.refresh-error')).toBeNull();
  });
});

describe('Refresh all', () => {
  it('is hidden with no packages', () => {
    mount();
    expect(q('#refresh-all').hidden).toBe(true);
  });

  it('goes one at a time, skips delivered and fresh packages', async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const ctx = mount({
      fetch: async (_u, init) => {
        active++;
        maxActive = Math.max(maxActive, active);
        const { number } = JSON.parse(String(init!.body));
        order.push(number);
        await new Promise((r) => setTimeout(r, 1));
        active--;
        return jsonRes(status({ number }));
      },
    });
    const stale = minutesAgo(30);
    const a = addPkg(ctx.store, 'AAA111');
    const b = addPkg(ctx.store, 'BBB222');
    const c = addPkg(ctx.store, 'CCC333');
    const d = addPkg(ctx.store, 'DDD444');
    ctx.store.update(a.id, { status: status({ fetchedAt: stale }) }); // stale: refresh
    ctx.store.update(b.id, { status: status({ status: 'delivered', fetchedAt: stale }) }); // delivered: skip
    ctx.store.update(c.id, { status: status({ fetchedAt: minutesAgo(29) }) }); // skip even after the card window
    void d; // never refreshed: refresh
    await click(q('#refresh-all'));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toMatch(/Updated 2 of 2/));
    expect(order.sort()).toEqual(['AAA111', 'DDD444']);
    expect(q('#refresh-note').textContent).toContain('last 30 minutes');
    expect(maxActive).toBe(1);
    expect(q<HTMLButtonElement>('#refresh-all').disabled).toBe(false);
  });

  it('explains the skip window when there is nothing to do', async () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status() });
    await click(q('#refresh-all'));
    expect(q('#refresh-note').textContent).toMatch(/Skipped delivered packages.*30 minutes/);
    expect(ctx.fetch).not.toHaveBeenCalled();
  });

  it('stops on a wrong passphrase instead of failing every package', async () => {
    const ctx = mount({ fetch: async () => jsonRes({ error: { code: 'unauthorized', message: 'x' } }, 401) });
    addPkg(ctx.store, 'AAA111');
    addPkg(ctx.store, 'BBB222');
    addPkg(ctx.store, 'CCC333');
    await click(q('#refresh-all'));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toBe("Passphrase didn't match - check Settings"));
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps going after an error that only affects one package', async () => {
    const ctx = mount({
      fetch: async (_u, init) => {
        const { number } = JSON.parse(String(init!.body));
        return number === 'AAA111' ? jsonRes({ error: { code: 'not_found', message: 'Unknown number.' } }, 404) : jsonRes(status({ number }));
      },
    });
    addPkg(ctx.store, 'BBB222');
    addPkg(ctx.store, 'AAA111');
    await click(q('#refresh-all'));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toMatch(/Updated 1 of 2/));
    expect(ctx.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('Settings sheet', () => {
  it('opens as an accessible dialog with the right fields, and closes with Escape', async () => {
    mount({ passphrase: '' });
    const gear = q('#settings-btn');
    gear.focus();
    expect(q('#settings-sheet').hasAttribute('open')).toBe(false);
    gear.click();
    const sheet = q('#settings-sheet');
    expect(sheet.tagName).toBe('DIALOG'); // native dialog: implicit role=dialog, modal via showModal()
    expect(sheet.hasAttribute('open')).toBe(true);
    expect(sheet.getAttribute('aria-labelledby')).toBe('settings-title');
    expect(q('#settings-title').textContent).toBe('Settings');
    expect(q('#passphrase').getAttribute('type')).toBe('password');
    expect(q('#passphrase').getAttribute('autocomplete')).toBe('off');
    expect(document.activeElement).toBe(q('#worker-url'));
    sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sheet.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(gear);
  });

  it('uses showModal() / close() when the browser has them, and returns focus to the opener', () => {
    // Give the dialog the native methods (the feature check runs when the app mounts)
    const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
    const saved = { showModal: proto.showModal, close: proto.close };
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    proto.showModal = showModal;
    proto.close = close;
    try {
      mount();
      const gear = q('#settings-btn');
      gear.focus();
      gear.click();
      expect(showModal).toHaveBeenCalledTimes(1);
      q('#close-settings').click();
      expect(close).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(gear);
    } finally {
      proto.showModal = saved.showModal;
      proto.close = saved.close;
      if (saved.showModal === undefined) delete proto.showModal;
      if (saved.close === undefined) delete proto.close;
    }
  });

  it('reserves the top safe-area inset in the panel', async () => {
    const css = (await import('node:fs')).readFileSync('src/style.css', 'utf8');
    expect(css).toMatch(/\.sheet-panel \{[^}]*padding: calc\(1rem \+ env\(safe-area-inset-top\)\)/);
    expect(css).toMatch(/dialog\.sheet::backdrop/);
  });

  it('wraps Tab inside the sheet', () => {
    mount();
    q('#settings-btn').click();
    q('#close-settings').focus();
    q('#settings-sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(q('#worker-url'));
  });

  it('saves the address and passphrase under its own key, and uses them', async () => {
    const ctx = mount({ passphrase: '' });
    q('#settings-btn').click();
    q<HTMLInputElement>('#worker-url').value = 'https://tracker.example.test/';
    q<HTMLInputElement>('#passphrase').value = 'test-passphrase';
    q('#save-settings').click();
    expect(q('#settings-msg').textContent).toBe('Saved on this device.');
    expect(JSON.parse(ctx.settings.getItem(SETTINGS_KEY)!)).toEqual({ workerUrl: 'https://tracker.example.test', passphrase: 'test-passphrase' });
    expect(ctx.mem.getItem(SETTINGS_KEY)).toBeNull(); // not mixed into the package list
    q('#close-settings').click();
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect((ctx.fetch.mock.calls[0] as unknown[])[0]).toBe('https://tracker.example.test/track');
  });

  it('rejects an address that is not https', () => {
    const ctx = mount({ passphrase: '' });
    q('#settings-btn').click();
    q<HTMLInputElement>('#worker-url').value = 'http://tracker.example.test';
    q('#save-settings').click();
    expect(q('#settings-msg').textContent).toMatch(/https/);
    expect(q('#settings-msg').classList.contains('error')).toBe(true);
    expect(ctx.settings.getItem(SETTINGS_KEY)).toBeNull();
  });

  it('shows the saved values when reopened', () => {
    mount({ passphrase: 'test-passphrase' });
    q('#settings-btn').click();
    expect(q<HTMLInputElement>('#passphrase').value).toBe('test-passphrase');
  });

  it('Test connection reports success and wrong-passphrase', async () => {
    const answers = [
      jsonRes({ error: { code: 'invalid_number', message: 'x' } }, 400),
      jsonRes({ error: { code: 'unauthorized', message: 'x' } }, 401),
    ];
    mount({ fetch: async () => answers.shift()! });
    q('#settings-btn').click();
    q<HTMLInputElement>('#passphrase').value = 'test-passphrase';
    await click(q('#test-conn'));
    expect(q('#settings-msg').textContent).toMatch(/^Connected/);
    await click(q('#test-conn'));
    expect(q('#settings-msg').textContent).toBe("Passphrase didn't match - check Settings");
  });
});

/** A fetch whose answers are released by hand, so races can be staged. */
function deferredFetch() {
  const pending: { number: string; resolve: (r: Response) => void }[] = [];
  const fn = (_u: string, init?: RequestInit) =>
    new Promise<Response>((resolve) => {
      pending.push({ number: JSON.parse(String(init!.body)).number, resolve });
    });
  return { fn, pending };
}

describe('refresh coordination (review H)', () => {
  it('shares one in-flight refresh per package between the card button and Refresh all', async () => {
    const d = deferredFetch();
    const ctx = mount({ fetch: d.fn });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    await click(q('#refresh-all'));
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
    d.pending[0]!.resolve(jsonRes(status({ number: 'AAA111' })));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toMatch(/Updated 1 of 1/));
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
  });

  it('a quota error on one package does not stop the rest', async () => {
    const ctx = mount({
      fetch: async (_u, init) => {
        const { number } = JSON.parse(String(init!.body));
        return number === 'AAA111'
          ? jsonRes({ error: { code: 'quota_guard', message: 'Live checks are paused this month.' } }, 429)
          : jsonRes(status({ number }));
      },
    });
    addPkg(ctx.store, 'AAA111');
    addPkg(ctx.store, 'BBB222');
    addPkg(ctx.store, 'CCC333');
    await click(q('#refresh-all'));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toMatch(/Updated 2 of 3/));
    expect(ctx.fetch).toHaveBeenCalledTimes(3);
    expect(q('#refresh-note').textContent).toMatch(/1 could not be checked/);
  });

  it('re-reads each package right before its turn (skips one that became fresh or was deleted)', async () => {
    const d = deferredFetch();
    const ctx = mount({ fetch: d.fn });
    addPkg(ctx.store, 'AAA111');
    addPkg(ctx.store, 'BBB222');
    addPkg(ctx.store, 'CCC333');
    await click(q('#refresh-all'));
    const first = d.pending[0]!.number; // whichever package goes first
    const others = ctx.store.list().filter((p) => p.number !== first);
    ctx.store.update(others[0]!.id, { status: status({ number: others[0]!.number }) }); // refreshed elsewhere: now fresh
    ctx.store.remove(others[1]!.id); // deleted meanwhile
    d.pending[0]!.resolve(jsonRes(status({ number: first })));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toMatch(/^Updated 1 of/));
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale out-of-order response', async () => {
    const d = deferredFetch();
    const ctx = mount({ fetch: d.fn });
    const a = addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    const newer = status({ fetchedAt: new Date(NOW.getTime() - 60_000).toISOString(), lastEvent: 'Newer one' });
    ctx.store.update(a.id, { status: newer });
    d.pending[0]!.resolve(jsonRes(status({ fetchedAt: new Date(NOW.getTime() - 3600_000).toISOString(), lastEvent: 'Older one' })));
    await flush();
    expect(ctx.store.list()[0]!.status!.lastEvent).toBe('Newer one');
    expect(q('.last-event').textContent).toContain('Newer one');
  });

  it('still stops on a wrong passphrase (and says so)', async () => {
    const ctx = mount({ fetch: async () => jsonRes({ error: { code: 'unauthorized', message: 'x' } }, 401) });
    addPkg(ctx.store, 'AAA111');
    addPkg(ctx.store, 'BBB222');
    await click(q('#refresh-all'));
    await vi.waitFor(() => expect(q('#refresh-note').textContent).toBe("Passphrase didn't match - check Settings"));
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('native paste into the box (review I)', () => {
  const paste = (text: string) => {
    const e = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'clipboardData', { value: { getData: () => text } });
    q('#number').dispatchEvent(e);
    return e;
  };

  it('extracts the tracking number from pasted text, prevents the raw paste and offers to add it', () => {
    mount();
    const e = paste('Your parcel 1Z999AA10123456784 has shipped');
    expect(e.defaultPrevented).toBe(true);
    expect(q<HTMLInputElement>('#number').value).toBe('1Z999AA10123456784');
    expect(q('#found').hidden).toBe(false);
    expect(q('#found-text, .found-text').textContent).toContain('1Z999AA10123456784');
    expect(q('#detected').hidden).toBe(false); // the preview/chip was filled in too
  });

  it('adds several distinct numbers immediately and dismisses an earlier single-number offer', () => {
    const { store } = mount();
    paste('1Z999AA10123456784');
    const e = paste('9400 1000 0000 0000 0000 00, TBA000000000123, tba-000000000123');
    expect(e.defaultPrevented).toBe(true);
    expect(store.list().map((p) => p.number)).toEqual(['9400100000000000000000', 'TBA000000000123']);
    expect(q('#found').hidden).toBe(true);
    expect(q('#message').textContent).toBe('Added 2 packages.');
  });

  it('keeps a labelled order number out of the list and offers just the tracking number', () => {
    const { store } = mount();
    paste('Order #1234567890, tracking: 1Z999AA10123456784');
    expect(store.list()).toEqual([]);
    expect(q<HTMLInputElement>('#number').value).toBe('1Z999AA10123456784');
    q('#add-found').click();
    expect(store.list().map((p) => p.number)).toEqual(['1Z999AA10123456784']);
  });

  it('restores the first card in a pasted batch to the top on Undo', () => {
    mount();
    paste('1234 5678 9012 9876 5432 1098');
    const titles = () => qa('.pkg-title').map((el) => el.textContent);
    q('.delete').click();
    expect(titles()).toEqual(['987654321098']);
    q('.toast button').click();
    expect(titles()).toEqual(['123456789012', '987654321098']);
  });

  it('explains when the pasted text has no tracking number', () => {
    mount();
    const e = paste('see you tomorrow');
    expect(e.defaultPrevented).toBe(true);
    expect(q<HTMLInputElement>('#number').value).toBe('');
    expect(q('#paste-note').hidden).toBe(false);
  });

  it('lets an empty paste through to the browser', () => {
    mount();
    expect(paste('').defaultPrevented).toBe(false);
  });
});

describe('Test connection tests the draft (review J)', () => {
  it('uses a separate client for the draft; the active settings change only on Save', async () => {
    const seen: { url: string; pass: string }[] = [];
    const ctx = mount({
      fetch: async (url, init) => {
        seen.push({ url, pass: (init!.headers as Record<string, string>)['X-Passphrase']! });
        return url.startsWith('https://draft.example.test')
          ? jsonRes({ error: { code: 'invalid_number', message: 'x' } }, 400)
          : jsonRes(status());
      },
    });
    q('#settings-btn').click();
    q<HTMLInputElement>('#worker-url').value = 'https://draft.example.test';
    q<HTMLInputElement>('#passphrase').value = 'draft-passphrase';
    await click(q('#test-conn'));
    expect(q('#settings-msg').textContent).toMatch(/^Connected/);
    expect(seen).toEqual([{ url: 'https://draft.example.test/track', pass: 'draft-passphrase' }]);
    expect(ctx.settings.getItem(SETTINGS_KEY)).toContain('test-passphrase'); // nothing saved
    // the app itself still uses the OLD settings until Save
    q('#close-settings').click();
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(seen[1]).toEqual({ url: '/track', pass: 'test-passphrase' });
  });

  it('says "not your tracker" for a normal web page and "couldn\'t connect" for a failing address', async () => {
    const answers: (() => Promise<Response>)[] = [
      async () => new Response('<html>site</html>', { status: 200 }),
      async () => {
        throw new TypeError('Failed to fetch');
      },
    ];
    mount({ fetch: () => answers.shift()!() });
    q('#settings-btn').click();
    q<HTMLInputElement>('#passphrase').value = 'x';
    await click(q('#test-conn'));
    expect(q('#settings-msg').textContent).toMatch(/not your tracker/i);
    await click(q('#test-conn'));
    expect(q('#settings-msg').textContent).toMatch(/Couldn.t connect/);
    expect(q('#settings-msg').textContent).not.toMatch(/offline/i);
  });

  it('keeps focus on the Test button while testing (aria-busy / aria-disabled, not disabled)', async () => {
    const d = deferredFetch();
    mount({ fetch: d.fn });
    q('#settings-btn').click();
    q<HTMLInputElement>('#passphrase').value = 'x';
    const btn = q<HTMLButtonElement>('#test-conn');
    btn.focus();
    btn.click();
    await flush();
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(btn);
    btn.click(); // a second tap while busy does nothing
    await flush();
    expect(d.pending).toHaveLength(1);
    d.pending[0]!.resolve(jsonRes({ error: { code: 'invalid_number', message: 'x' } }, 400));
    await flush();
    expect(btn.hasAttribute('aria-busy')).toBe(false);
    expect(document.activeElement).toBe(btn);
  });
});

describe('progress steps are readable without colour (review K)', () => {
  it('adds (done) / (current) / (not yet) text and aria-current', () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status() });
    const texts = qa('.steps .step').map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
    expect(texts).toEqual(['Label created (done)', 'In transit (current)', 'Out for delivery (not yet)', 'Delivered (not yet)']);
    expect(qa('.steps [aria-current="step"]')).toHaveLength(1);
    expect(qa('.steps .step .visually-hidden')).toHaveLength(4);
  });
});

describe('progress bar and status chip', () => {
  const show = (s: Partial<TrackResponse>) => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status(s) });
    return q(`li[data-id="${p.id}"]`);
  };
  const steps = (card: Element) => [...card.querySelectorAll('.step')].map((s) => s.className.replace('step ', ''));

  it('is an ordered list with the four named steps and exactly one aria-current', () => {
    const card = show({ status: 'in_transit' });
    const ol = card.querySelector('ol.steps')!;
    expect(ol.getAttribute('aria-label')).toBe('Delivery progress');
    expect([...ol.querySelectorAll('.step-name')].map((n) => n.textContent)).toEqual([
      'Label created',
      'In transit',
      'Out for delivery',
      'Delivered',
    ]);
    expect(ol.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
  });

  it.each<[Stage, string[], string]>([
    ['label_created', ['current', 'todo', 'todo', 'todo'], 'Label created'],
    ['in_transit', ['done', 'current', 'todo', 'todo'], 'In transit'],
    ['out_for_delivery', ['done', 'done', 'current', 'todo'], 'Out for delivery'],
    ['delivered', ['done', 'done', 'done', 'done'], 'Delivered'],
  ])('%s', (stage, expected, label) => {
    const card = show({ status: stage });
    expect(steps(card)).toEqual(expected);
    expect(card.querySelector('.status-chip')!.textContent).toBe(label);
    expect(card.querySelector('.steps-problem')).toBeNull();
  });

  it('delivered keeps no current-step marker on a todo step and hides the ETA', () => {
    const card = show({ status: 'delivered', eta: '2026-12-09' });
    expect(card.querySelector('.eta')).toBeNull();
  });

  it('exception: red chip, bar stays at the last known step', () => {
    const card = show({ status: 'exception', events: [{ at: '2026-12-06T10:00:00Z', text: 'Delivery problem' }, { at: '2026-12-05T10:00:00Z', text: 'Departed' }] });
    const chip = card.querySelector('.status-chip')!;
    expect(chip.textContent).toBe('Problem with delivery');
    expect(chip.classList.contains('stage-exception')).toBe(true);
    expect(card.querySelector('.steps-problem')).not.toBeNull();
    expect(steps(card)).toEqual(['done', 'current', 'todo', 'todo']);
  });

  it('exception after out-for-delivery stays at that step', () => {
    const card = show({ status: 'exception', events: [{ at: '2026-12-06T10:00:00Z', text: 'Delivery attempted' }, { at: '2026-12-06T07:00:00Z', text: 'Out for delivery' }] });
    expect(steps(card)).toEqual(['done', 'done', 'current', 'todo']);
  });

  it('returned and pickup states get their own chips', () => {
    expect(show({ status: 'returned', events: [{ at: '2026-12-06T10:00:00Z', text: 'Returned to sender' }] }).querySelector('.status-chip')!.textContent).toBe('Returned to sender');
    const pick = show({ status: 'available_for_pickup' });
    expect(pick.querySelector('.status-chip')!.textContent).toBe('Ready for pickup');
    expect(pick.querySelector('.steps-problem')).not.toBeNull();
  });

  it('unknown: no current step, plus the friendly note when there are no events', () => {
    const card = show({ status: 'unknown', events: [], lastEvent: undefined, location: undefined, note: 'No updates from the courier yet.' });
    expect(steps(card)).toEqual(['todo', 'todo', 'todo', 'todo']);
    expect(card.querySelector('[aria-current]')).toBeNull();
    expect(card.querySelector('.status-note')!.textContent).toBe('No updates from the courier yet.');
    expect(card.querySelector('.timeline')).toBeNull();
  });

  it('shows the most recent event even if the saved summary is missing', () => {
    const card = show({ lastEvent: undefined });
    expect(card.querySelector('.last-event')!.textContent).toBe('Last event: Departed facility');
  });

  it('marks a package that was never refreshed without inventing a status', () => {
    const ctx = mount();
    addPkg(ctx.store, 'AAA111');
    expect(q('.updated').textContent).toBe('Not checked yet');
    expect(q('.status-chip')).toBeNull();
    expect(q('ol.steps')).toBeNull();
  });
});

describe('timeline', () => {
  it('is a collapsed <details> with events newest first, local time and location', () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status() });
    const d = q<HTMLDetailsElement>('details.timeline');
    expect(d.open).toBe(false);
    expect(d.querySelector('summary')!.textContent).toBe('Event history (2)');
    const items = [...d.querySelectorAll('li')];
    expect(items.map((li) => li.querySelector('.event-text')!.textContent)).toEqual(['Departed facility', 'Label created']);
    expect(items[0]!.querySelector('.event-loc')!.textContent).toBe('Leeds, GB');
    expect(items[0]!.querySelector('time')!.getAttribute('datetime')).toBe('2026-12-06T10:00:00.000Z');
    expect(items[0]!.querySelector('time')!.textContent).not.toBe('');
  });

  it('stays open across re-renders', async () => {
    const ctx = mount();
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    const d = q<HTMLDetailsElement>('details.timeline');
    d.open = true;
    d.dispatchEvent(new Event('toggle'));
    await click(q('.refresh'));
    expect(q<HTMLDetailsElement>('details.timeline').open).toBe(true);
  });
});

describe('"Needs you" banners', () => {
  const duties: TrackEvent[] = [
    { at: '2026-12-06T10:00:00.000Z', text: 'Import duties and taxes due before delivery' },
    { at: '2026-12-05T10:00:00.000Z', text: 'Arrived at destination country' },
  ];

  it('shows a banner with icon, plain message and a link to the official tracking page', () => {
    const ctx = mount();
    const p = addPkg(ctx.store, '1Z999AA10123456784');
    ctx.store.update(p.id, { status: status({ events: duties }) });
    const b = qa('.action-banner');
    expect(b).toHaveLength(1);
    expect(b[0]!.classList.contains('kind-pay_duties')).toBe(true);
    expect(b[0]!.querySelector('.action-icon')!.getAttribute('aria-hidden')).toBe('true');
    expect(b[0]!.querySelector('.action-icon')!.textContent).not.toBe('');
    expect(b[0]!.querySelector('.action-title')!.textContent).toBe('Needs you');
    expect(b[0]!.querySelector('.action-msg')!.textContent).toMatch(/duties or taxes need to be paid/i);
    const a = b[0]!.querySelector<HTMLAnchorElement>('a.action-link')!;
    expect(a.href).toBe('https://www.ups.com/track?tracknum=1Z999AA10123456784');
    expect(a.rel).toBe('noopener noreferrer');
    expect(a.target).toBe('_blank');
    expect(q('li.pkg').classList.contains('has-actions')).toBe(true);
  });

  it('re-derives from stored events, so old snapshots get the banners (and bad stored actions are ignored)', () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, {
      status: status({
        events: [{ at: '2026-12-06T10:00:00.000Z', text: 'Adult signature required on delivery' }],
        needsAction: [{ kind: 'pay_duties', message: 'stale', detectedAt: '2020-01-01T00:00:00Z' }],
      }),
    });
    const msgs = qa('.action-msg').map((m) => m.textContent);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/sign for this package/i);
  });

  it('no banner once delivered, or when the problem was resolved', () => {
    const ctx = mount();
    const p = addPkg(ctx.store, 'AAA111');
    ctx.store.update(p.id, { status: status({ status: 'delivered', events: [{ at: '2026-12-06T10:00:00Z', text: 'Delivered' }, ...duties] }) });
    expect(qa('.action-banner')).toHaveLength(0);
    ctx.store.update(p.id, { status: status({ events: [{ at: '2026-12-07T10:00:00Z', text: 'Duties paid, thank you for your payment' }, ...duties] }) });
    expect(qa('.action-banner')).toHaveLength(0);
  });

  it('shows one banner per action and no link for carriers without an official page', () => {
    const ctx = mount();
    const p = ctx.store.add({ number: 'ZZ123456789', carrier: 'chinapost', carrierSource: 'manual' });
    if (!p.ok) throw new Error('x');
    ctx.store.update(p.pkg.id, {
      status: status({
        events: [
          { at: '2026-12-06T10:00:00Z', text: 'Delivery attempted, nobody home' },
          { at: '2026-12-05T10:00:00Z', text: 'Customs duties due' },
        ],
      }),
    });
    expect(qa('.action-banner').map((b) => b.className.match(/kind-(\w+)/)![1])).toEqual(['pay_duties', 'delivery_attempted']);
    expect(qa('.action-link')).toHaveLength(0);
  });

  it('summary strip counts packages, pluralizes, and is hidden when nothing needs you', () => {
    const ctx = mount();
    const strip = q('#needs-strip');
    expect(strip.hidden).toBe(true);
    const a = addPkg(ctx.store, 'AAA111');
    addPkg(ctx.store, 'BBB222');
    expect(strip.hidden).toBe(true);
    ctx.store.update(a.id, { status: status({ events: duties }) });
    expect(strip.hidden).toBe(false);
    expect(strip.textContent).toBe('1 package needs you');
    const c = addPkg(ctx.store, 'CCC333');
    ctx.store.update(c.id, { status: status({ events: [{ at: '2026-12-06T10:00:00Z', text: 'Ready for pickup at your local post office' }] }) });
    expect(strip.textContent).toBe('2 packages need you');
  });

  it('tapping the strip highlights and focuses the first package that needs you', () => {
    const ctx = mount();
    addPkg(ctx.store, 'BBB222');
    const a = addPkg(ctx.store, 'AAA111');
    ctx.store.update(a.id, { status: status({ events: duties }) });
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    q('#needs-strip').click();
    const card = q(`li[data-id="${a.id}"]`);
    expect(scroll).toHaveBeenCalled();
    expect(card.classList.contains('highlight')).toBe(true);
    expect(document.activeElement).toBe(card);
  });

  it('appears after a live refresh returns a problem', async () => {
    const ctx = mount({
      fetch: async () => jsonRes(status({ events: [{ at: '2026-12-06T10:00:00Z', text: 'Held at customs' }] })),
    });
    addPkg(ctx.store, 'AAA111');
    expect(qa('.action-banner')).toHaveLength(0);
    await click(q('.refresh'));
    expect(qa('.action-banner')).toHaveLength(1);
    expect(q('#needs-strip').hidden).toBe(false);
  });

  it('never injects HTML from courier text', async () => {
    const ctx = mount({
      fetch: async () => jsonRes(status({ lastEvent: '<img src=x onerror=alert(1)>', events: [{ at: '2026-12-06T10:00:00Z', text: '<b>Held at customs</b><img src=x>' }] })),
    });
    addPkg(ctx.store, 'AAA111');
    await click(q('.refresh'));
    expect(document.querySelector('li.pkg img')).toBeNull();
    expect(document.querySelector('li.pkg b')).toBeNull();
  });
});
