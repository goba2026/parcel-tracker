// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { BACKUP_KEY, createStorage, STORAGE_KEY } from '../src/model/storage';
import { createStore } from '../src/model/store';
import { mountApp } from '../src/ui/app';
import { MemoryStorage, ThrowingStorage } from './helpers';

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

function type(value: string) {
  const input = q<HTMLInputElement>('#number');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
const submit = () => q('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  mountApp(q('#app'), createStore(createStorage(new MemoryStorage())));
});

describe('app smoke test', () => {
  it('shows the empty state first', () => {
    expect(q('.empty').hidden).toBe(false);
    expect(document.querySelectorAll('li.pkg')).toHaveLength(0);
  });

  it('detects the carrier as you type', () => {
    type('1z 999 aa1 0123 456 784');
    expect(q('#detected').textContent).toBe('Detected: UPS');
    expect(q<HTMLSelectElement>('#carrier').value).toBe('ups');
  });

  it('adds a package row with the right chip and link, then deletes it (with undo)', () => {
    type('1Z999AA10123456784');
    q<HTMLInputElement>('#nickname').value = 'Headphones';
    submit();

    const rows = document.querySelectorAll('li.pkg');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.querySelector('.pkg-title')!.textContent).toBe('Headphones');
    expect(row.querySelector('.chip')!.textContent).toBe('UPS');
    const a = row.querySelector<HTMLAnchorElement>('a.track-link')!;
    expect(a.href).toBe('https://www.ups.com/track?tracknum=1Z999AA10123456784');
    expect(a.target).toBe('_blank');
    expect(a.rel).toBe('noopener noreferrer');
    expect(a.textContent).toBe('Open official tracking page');
    expect(q('.empty').hidden).toBe(true);
    expect(q<HTMLInputElement>('#number').value).toBe(''); // form cleared

    row.querySelector<HTMLButtonElement>('button.delete')!.click();
    expect(document.querySelectorAll('li.pkg')).toHaveLength(0);
    expect(q('.empty').hidden).toBe(false);
    expect(q('.toast').hidden).toBe(false);

    q<HTMLButtonElement>('.toast button').click(); // Undo
    expect(document.querySelectorAll('li.pkg')).toHaveLength(1);
  });

  it('rejects duplicates with a friendly message', () => {
    type('TBA000000000123');
    submit();
    type('tba-000000000123');
    submit();
    expect(document.querySelectorAll('li.pkg')).toHaveLength(1);
    expect(q('#message').textContent).toContain('already in your list');
  });

  it('asks for a number when the field is empty', () => {
    submit();
    expect(q('#message').textContent).toContain('paste a tracking number');
  });

  it('a manually chosen carrier is kept and labelled honestly', () => {
    type('hello123');
    const select = q<HTMLSelectElement>('#carrier');
    select.value = 'chinapost';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    submit();
    const row = q('li.pkg');
    expect(row.querySelector('.chip')!.textContent).toBe('China Post');
    expect(row.querySelector('a.track-link')!.textContent).toBe('Search Google (shares this number with Google)');
  });

  it('moves focus to Undo after deleting, and to the restored row link after undo', () => {
    type('1Z999AA10123456784');
    submit();
    q<HTMLButtonElement>('button.delete').click();
    expect(document.activeElement).toBe(q('.toast button'));
    q<HTMLButtonElement>('.toast button').click();
    expect(document.activeElement).toBe(q('li.pkg a.track-link'));
  });

  it('asks the user to pick when USPS and FedEx tie, defaulting to the first', () => {
    type('9200000000000000000000');
    const select = q<HTMLSelectElement>('#carrier');
    expect(select.value).toBe('usps');
    expect(select.classList.contains('needs-choice')).toBe(true);
    expect(q('#detected').textContent).toBe('Not sure - pick the carrier');
    expect(q('.hint').hidden).toBe(false);
    expect(q('.hint').textContent).toContain('USPS, FedEx');
    select.value = 'fedex';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(select.classList.contains('needs-choice')).toBe(false);
    expect(q('#detected').textContent).toBe('Chosen: FedEx');
  });

  it('a clear match does not show the "not sure" prompt', () => {
    type('9400000000000000000000');
    expect(q('#carrier').classList.contains('needs-choice')).toBe(false);
    expect(q('#detected').textContent).toBe('Detected: USPS');
  });

  it('shows a mapped S10 national post as likely, not certain', () => {
    type('EE123456785GB');
    expect(q('#detected').textContent).toBe('Detected: Royal Mail (likely)');
  });

  it('strips a 420 + ZIP prefix from what is stored and linked', () => {
    type('420 12345 9400 0000 0000 0000 0000 00');
    submit();
    expect(q('.pkg-title').textContent).toBe('9400000000000000000000');
    expect(q<HTMLAnchorElement>('a.track-link').href).toContain('tLabels=9400000000000000000000');
  });

  it('never injects HTML from nicknames', () => {
    type('AAA111');
    q<HTMLInputElement>('#nickname').value = '<img src=x onerror=alert(1)>';
    submit();
    expect(document.querySelector('li.pkg img')).toBeNull();
  });
});

describe('storage problems and bad saved data', () => {
  const mountWith = (backing: MemoryStorage | ThrowingStorage) => {
    document.body.innerHTML = '<div id="app"></div>';
    mountApp(q('#app'), createStore(createStorage(backing)));
  };

  it('renders the good rows when saved rows are malformed', () => {
    const mem = new MemoryStorage();
    const good = { id: 'g', number: 'AAA111', carrier: 'ups', carrierSource: 'detected', addedAt: '2026-01-01T00:00:00.000Z' };
    mem.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        packages: [
          good,
          { ...good, id: 'c', number: 'BBB222', carrier: 'constructor' },
          { ...good, id: 'x', number: 7 },
          { ...good, id: 'y', number: 'BAD\uD800' },
        ],
      }),
    );
    mountWith(mem);
    const rows = document.querySelectorAll('li.pkg');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('.chip')!.textContent).toBe('UPS');
    expect(rows[1]!.querySelector('.chip')!.textContent).toBe('Unknown / other');
    expect(q('.banner').hidden).toBe(true);
  });

  it('shows a plain-English banner when the list cannot be saved', () => {
    mountWith(new ThrowingStorage());
    expect(q('.banner').hidden).toBe(true);
    type('AAA111');
    submit();
    expect(q('.banner').hidden).toBe(false);
    expect(q('.banner').textContent).toContain('can\'t be saved on this device right now - it will be lost when you close the page');
    expect(document.querySelectorAll('li.pkg')).toHaveLength(1); // still usable
  });

  it('shows a banner for unreadable data, keeps the original, and resets only on request', () => {
    const mem = new MemoryStorage();
    mem.setItem(STORAGE_KEY, JSON.stringify({ version: 99, packages: [] }));
    const original = mem.getItem(STORAGE_KEY);
    mountWith(mem);
    expect(q('.banner').hidden).toBe(false);
    expect(q('.banner').textContent).toContain('Saved data could not be read; the original is kept');
    type('AAA111');
    submit();
    expect(mem.getItem(STORAGE_KEY)).toBe(original);
    q<HTMLButtonElement>('.banner button').click(); // explicit reset
    expect(q('.banner').hidden).toBe(true);
    expect(mem.getItem(BACKUP_KEY)).toBe(original);
    expect(JSON.parse(mem.getItem(STORAGE_KEY)!).packages).toHaveLength(1);
  });

  it('re-renders when another tab changes the list (storage event)', () => {
    const mem = new MemoryStorage();
    mountWith(mem);
    const other = createStore(createStorage(mem), { newId: () => 'other-1', watchExternal: () => () => {} });
    other.add({ number: 'ZZZ999', carrier: 'ups', carrierSource: 'detected' });
    expect(document.querySelectorAll('li.pkg')).toHaveLength(0);
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));
    expect(document.querySelectorAll('li.pkg')).toHaveLength(1);
  });
});
