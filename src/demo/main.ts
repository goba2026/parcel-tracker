import '../style.css';
import './demo.css';
import { SETTINGS_KEY } from '../api/settings';
import { STORAGE_KEY, createStorage, defaultBacking } from '../model/storage';
import type { StorageLike } from '../model/storage';
import { createStore } from '../model/store';
import { mountApp } from '../ui/app';
import { demoFetch, samplePackages } from './tracking';

/**
 * Entry point of the public demo (`npm run build:demo`). It mounts the real app
 * with sample packages and a pretend status service, so there is nothing to set up.
 */

/** Keeps the demo's list apart from a real list saved on the same website. */
function demoBacking(real: StorageLike | null): StorageLike | null {
  if (!real) return null;
  const key = (k: string) => `demo:${k}`;
  return {
    getItem: (k) => real.getItem(key(k)),
    setItem: (k, v) => real.setItem(key(k), v),
    removeItem: (k) => real.removeItem(key(k)),
  };
}

const backing = demoBacking(defaultBacking());
const storage = createStorage(backing);

function isFirstVisit(): boolean {
  try {
    return !backing || backing.getItem(STORAGE_KEY) === null;
  } catch {
    return true;
  }
}
if (isFirstVisit()) storage.save(samplePackages(new Date()));

const root = document.getElementById('app');
if (root) {
  // The app only asks for a status once it has a passphrase. This one unlocks nothing.
  const settings = JSON.stringify({ workerUrl: '', passphrase: 'demo' });
  mountApp(root, createStore(storage, { watchExternal: () => () => {} }), {
    fetch: demoFetch(),
    settingsStorage: { getItem: (k) => (k === SETTINGS_KEY ? settings : null), setItem: () => {}, removeItem: () => {} },
  });

  document.getElementById('settings-btn')?.remove(); // nothing to configure here
  const footerNote = root.querySelector('footer .note');
  if (footerNote) footerNote.textContent = 'This demo keeps its list on this device. Opening a tracking page shares that number with the carrier.';

  const reset = document.getElementById('demo-reset');
  reset?.addEventListener('click', () => {
    try {
      backing?.removeItem(STORAGE_KEY);
    } catch {
      /* the list was only in memory; reloading clears it */
    }
    location.reload();
  });
}
