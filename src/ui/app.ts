import { createClient, STOP_ALL_CODES } from '../api/client';
import type { Client, FetchLike } from '../api/client';
import { defaultSettingsBacking, loadSettings, saveSettings, validateWorkerUrl } from '../api/settings';
import type { Settings } from '../api/settings';
import { bestCarrier, detectCarriers, isAmbiguous } from '../carriers/detect';
import { extractTrackingNumbers } from '../carriers/extract';
import { CARRIER_OPTIONS, carrierLabel, getCarrier, trackingLink } from '../carriers/registry';
import type { CarrierId } from '../carriers/types';
import type { StorageLike } from '../model/storage';
import type { PackageStore } from '../model/store';
import type { Package } from '../model/types';
import { detectActions } from '../status/needsAction';
import type { ActionKind, ActionRequired, Stage } from '../status/types';
import { STAGE_LABEL, STEPS, currentStep, etaText, eventTime, relativeTime } from './format';
import { icon, type IconName } from './icons';

type Attrs = Record<string, string>;

/** Tiny DOM helper. Text is always set via textContent, never innerHTML. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

const UNDO_MS = 8000;
/** Refresh all skips recent checks to conserve the monthly quota. */
export const FRESH_MS = 30 * 60_000;
const SINGLE_FRESH_MS = 10 * 60_000; // The Worker won't honour force sooner.
const TOO_SOON = 'Already up to date - checked in the last 10 minutes.';

const STAGE_ICON: Record<Stage, IconName> = {
  unknown: 'clock',
  label_created: 'tag',
  in_transit: 'truck',
  out_for_delivery: 'arrow',
  available_for_pickup: 'parcel',
  delivered: 'delivered',
  exception: 'alert',
  returned: 'returned',
};

const ACTION_ICON: Record<ActionKind, string> = {
  pay_duties: '💳',
  held_at_customs: '🛃',
  delivery_attempted: '🚪',
  address_issue: '📍',
  signature_or_id_required: '✍️',
  pickup_ready: '📦',
  delivery_exception: '⚠️',
};

export type AppDeps = {
  fetch?: FetchLike;
  /** Where the Worker address and passphrase are kept. Defaults to localStorage. */
  settingsStorage?: StorageLike | null;
  now?: () => Date;
  /** Defaults to navigator.clipboard. */
  clipboard?: { readText?: () => Promise<string> } | null;
};

export function mountApp(root: HTMLElement, store: PackageStore, deps: AppDeps = {}): void {
  const now = deps.now ?? (() => new Date());
  const settingsBacking = deps.settingsStorage === undefined ? defaultSettingsBacking() : deps.settingsStorage;
  let settings: Settings = loadSettings(settingsBacking);
  const doFetch: FetchLike = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const client: Client = createClient({ fetch: doFetch, getSettings: () => settings });

  // ---- static structure (built once so typing never loses focus) ----
  const number = el('input', {
    id: 'number',
    type: 'text',
    inputmode: 'text',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'done',
    placeholder: 'Type a tracking number',
    'aria-describedby': 'message paste-note',
  });
  const pasteBtn = el('button', { type: 'button', id: 'paste-btn', class: 'primary paste-btn' }, icon('paste'), 'Paste tracking number(s)');
  const pasteNote = el('p', { class: 'paste-note', id: 'paste-note', role: 'status', hidden: '' });
  const nickname = el('input', {
    id: 'nickname',
    type: 'text',
    maxlength: '60',
    autocomplete: 'off',
    placeholder: 'Nickname (optional)',
  });
  const chip = el('span', { class: 'chip', id: 'detected', hidden: '' });
  const select = el('select', { id: 'carrier', 'aria-describedby': 'detected carrier-hint' });
  select.append(el('option', { disabled: '', value: '' }, 'Auto-detect'));
  for (const c of CARRIER_OPTIONS) select.append(el('option', { value: c.id }, c.name));
  select.value = '';
  const hint = el('p', { class: 'hint', id: 'carrier-hint', hidden: '' });
  const message = el('p', { class: 'message', id: 'message', role: 'status' });
  const addButton = el('button', { type: 'submit', class: 'add-package' }, icon('plus'), 'Add package');

  const form = el(
    'form',
    { novalidate: '', 'aria-label': 'Add a package' },
    el('label', { for: 'number', class: 'entry-row' }, icon('number'), el('span', { class: 'visually-hidden' }, 'Tracking number'), number),
    pasteNote,
    el('label', { for: 'nickname', class: 'entry-row' }, icon('tag'), el('span', { class: 'visually-hidden' }, 'Nickname (optional)'), nickname),
    el('label', { for: 'carrier', class: 'entry-row carrier-row' }, icon('truck'), 'Carrier', select, icon('down')),
    chip,
    hint,
    addButton,
  );

  // Keep list semantics in VoiceOver when CSS removes the native markers.
  const list = el('ul', { class: 'packages', role: 'list' });
  const empty = el(
    'div',
    { class: 'empty' },
    el('h2', {}, 'No packages yet'),
    el('p', {}, 'Copy a number or an email, then tap Paste.'),
  );
  const toast = el('div', { class: 'toast', role: 'status', hidden: '' });
  const banner = el('div', { class: 'banner', role: 'alert', hidden: '' });

  const settingsBtn = el(
    'button',
    { type: 'button', id: 'settings-btn', class: 'icon-btn', 'aria-label': 'Settings', 'aria-haspopup': 'dialog' },
    icon('settings'),
  );
  const needsCount = el('span');
  const needsStrip = el('button', { type: 'button', id: 'needs-strip', class: 'needs-strip', hidden: '' }, icon('alert'), needsCount, icon('down'));
  const refreshAllBtn = el('button', { type: 'button', id: 'refresh-all', class: 'refresh-all' }, icon('refresh'), 'Refresh all');
  const count = el('span', { class: 'package-count' });
  const listHead = el('div', { class: 'list-head' }, el('h2', { id: 'list-title' }, 'Your packages', count), refreshAllBtn);
  const delivered = el('p', { class: 'all-delivered', hidden: '' }, icon('delivered'), 'All packages delivered');
  const refreshNote = el('p', { class: 'refresh-note', id: 'refresh-note', role: 'status' });

  const foundText = el('span', { class: 'found-text', id: 'found-text' });
  const foundAdd = el('button', { type: 'button', id: 'add-found', class: 'primary', 'aria-describedby': 'found-text' }, 'Add');
  const foundBar = el(
    'div',
    { class: 'found-bar', id: 'found', role: 'group', 'aria-label': 'Tracking number found on your clipboard', hidden: '' },
    foundText,
    foundAdd,
  );
  const bottomActions = el('div', { class: 'bottom-actions' }, toast, foundBar);

  // settings sheet
  const urlInput = el('input', {
    id: 'worker-url',
    type: 'text',
    inputmode: 'url',
    autocomplete: 'off',
    autocapitalize: 'none',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: 'https://',
    'aria-describedby': 'url-help',
  });
  const passInput = el('input', {
    id: 'passphrase',
    type: 'password',
    autocomplete: 'off',
    autocapitalize: 'none',
    autocorrect: 'off',
    spellcheck: 'false',
    'aria-describedby': 'pass-help',
  });
  const showPass = el('button', { type: 'button', class: 'show-pass', 'aria-controls': 'passphrase' });
  const revealPass = (show: boolean) => {
    passInput.type = show ? 'text' : 'password';
    showPass.textContent = show ? 'Hide' : 'Show';
    showPass.setAttribute('aria-label', `${showPass.textContent} passphrase`);
  };
  showPass.addEventListener('click', () => revealPass(passInput.type === 'password'));
  const settingsMsg = el('p', { class: 'message', id: 'settings-msg', role: 'status' });
  const testBtn = el('button', { type: 'button', id: 'test-conn' }, 'Test connection');
  const saveBtn = el('button', { type: 'button', id: 'save-settings', class: 'primary' }, 'Save');
  const closeBtn = el('button', { type: 'button', id: 'close-settings' }, 'Close');
  // A native <dialog> opened with showModal(): focus trapping, Escape and the backdrop come from the browser.
  const sheet = el(
    'dialog',
    { class: 'sheet', id: 'settings-sheet', 'aria-labelledby': 'settings-title' },
    el(
      'div',
      { class: 'sheet-panel' },
      el('h2', { id: 'settings-title' }, 'Settings'),
      el('p', { class: 'sheet-intro' }, 'Enter your passphrase to get live updates.'),
      el('div', { class: 'field' },
        el('label', { for: 'worker-url' }, 'Status service address ', el('span', {}, '(optional)')),
        urlInput,
        el('p', { class: 'note', id: 'url-help' }, 'Leave blank to use this website.'),
      ),
      el('div', { class: 'field' },
        el('label', { for: 'passphrase' }, 'Passphrase'),
        el('div', { class: 'pass-field' }, passInput, showPass),
        el('p', { class: 'note', id: 'pass-help' }, 'Saved here and sent only to your status service.'),
      ),
      settingsMsg,
      el('div', { class: 'sheet-actions' }, testBtn, saveBtn),
      closeBtn,
    ),
  );

  root.replaceChildren(
    el(
      'header',
      { class: 'app-header' },
      el('h1', { class: 'title-block' }, icon('parcel'), 'Parcel Tracker'),
      settingsBtn,
    ),
    el(
      'main',
      {},
      pasteBtn,
      banner,
      form,
      message,
      el(
        'section',
        { 'aria-labelledby': 'list-title' },
        listHead,
        refreshNote,
        needsStrip,
        delivered,
        empty,
        list,
      ),
    ),
    el(
      'footer',
      {},
      el('strong', {}, icon('lock'), 'Private and ad-free'),
      el(
        'p',
        { class: 'note' },
        'Your list and carrier detection stay on this device. Refresh sends the number to your status service. ' +
          'Opening a tracking page shares it with the carrier.',
      ),
    ),
    bottomActions,
    sheet,
  );
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(([entry]) => {
      if (entry) document.documentElement.style.setProperty('--bottom-actions-height', `${entry.contentRect.height}px`);
    }).observe(bottomActions);
  }

  // ---- form behaviour ----
  let manualCarrier: CarrierId | null = null; // set once the user touches the select

  const refreshDetection = () => {
    const d = detectCarriers(number.value);
    if (!d.normalized) {
      chip.hidden = true;
      chip.textContent = '';
      hint.hidden = true;
      hint.textContent = '';
      select.classList.remove('needs-choice');
      if (!manualCarrier) select.value = '';
      return;
    }
    // Tied candidates (e.g. USPS vs FedEx): default to the first, but make the doubt visible.
    const ambiguous = manualCarrier === null && isAmbiguous(d);
    select.classList.toggle('needs-choice', ambiguous);
    if (!manualCarrier) select.value = bestCarrier(d);
    const current = select.value as CarrierId;
    const top = d.candidates[0];
    // S10 numbers map to a national post from the country code alone: likely, not certain.
    const likely = !!top?.country && top.carrier !== 'postal' && top.carrier === current ? ' (likely)' : '';
    chip.hidden = false;
    chip.textContent = manualCarrier
      ? `Chosen: ${carrierLabel(current, d.normalized)}`
      : ambiguous
        ? 'Not sure - pick the carrier'
        : d.candidates.length
          ? `Detected: ${carrierLabel(current, d.normalized)}${likely}`
          : 'Carrier not recognised';
    if (ambiguous) {
      hint.hidden = false;
      hint.textContent = `Could be: ${d.candidates.map((c) => getCarrier(c.carrier).name).join(', ')}.`;
      return;
    }
    const others = d.candidates
      .filter((c) => c.carrier !== current)
      .map((c) => getCarrier(c.carrier).name);
    hint.hidden = manualCarrier !== null || others.length === 0;
    hint.textContent = hint.hidden ? '' : `Could also be: ${others.join(', ')}. Change the carrier if the link doesn’t work.`;
  };

  const hideFound = () => {
    foundBar.hidden = true;
  };

  const describeFound = () => {
    const carrier = carrierLabel(select.value, number.value);
    foundText.replaceChildren(el('span', {}, `Found · ${carrier}`), el('strong', {}, number.value));
  };

  number.addEventListener('input', () => {
    pasteNote.hidden = true;
    say('');
    hideFound();
    refreshDetection();
  });
  select.addEventListener('change', () => {
    manualCarrier = select.value as CarrierId;
    refreshDetection();
    if (!foundBar.hidden) describeFound();
  });

  const say = (text: string, isError = false) => {
    message.textContent = text;
    message.classList.toggle('error', isError);
    if (text && !isError && !refreshingAll) refreshNote.textContent = '';
  };

  const resetForm = () => {
    number.value = '';
    nickname.value = '';
    manualCarrier = null;
    pasteNote.hidden = true;
    hideFound();
    refreshDetection();
  };

  /** Add whatever is in the form. Returns true when a package was added. */
  const addFromForm = (): boolean => {
    const d = detectCarriers(number.value);
    const result = store.add({
      number: d.normalized,
      carrier: manualCarrier ?? bestCarrier(d),
      carrierSource: manualCarrier ? 'manual' : 'detected',
      label: nickname.value,
    });
    if (!result.ok) {
      if (result.reason === 'empty') say('Please paste a tracking number first.', true);
      else {
        const name = result.existing.label ?? result.existing.number;
        say(`That number is already in your list (${name}).`, true);
      }
      hideFound();
      number.focus();
      return false;
    }
    resetForm();
    say('Added.');
    number.focus();
    return true;
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    addFromForm();
  });

  // ---- paste button (clipboard read needs this tap as its user gesture) ----
  const pasteFallback = (text: string) => {
    hideFound();
    say('');
    pasteNote.textContent = `${text} Long-press the box and choose Paste.`;
    pasteNote.hidden = false;
    number.focus();
  };

  /** Shared by the Paste button and the native paste event. */
  const applyPastedText = (text: string) => {
    const numbers = extractTrackingNumbers(text);
    if (!numbers.length) {
      pasteFallback(text.trim()
        ? 'That doesn’t look like a tracking number. Copy the number itself.'
        : 'The clipboard is empty. Copy a tracking number first.');
      return;
    }
    if (numbers.length > 1) {
      const results = store.addMany(numbers.map((n) => ({
        number: n, carrier: bestCarrier(detectCarriers(n)), carrierSource: 'detected',
      })));
      const added = results.filter((r) => r.ok).length;
      const skipped = numbers.length - added;
      const duplicates = skipped ? ` (${skipped} ${skipped === 1 ? 'was' : 'were'} already in your list)` : '';
      resetForm();
      say(`Added ${added} package${added === 1 ? '' : 's'}${duplicates}.`);
      return;
    }
    say('');
    pasteNote.hidden = true;
    const found = numbers[0];
    number.value = found;
    refreshDetection();
    describeFound();
    foundBar.hidden = false;
    foundAdd.focus();
  };

  pasteBtn.addEventListener('click', async () => {
    let text: string;
    try {
      const clip = deps.clipboard === undefined ? globalThis.navigator?.clipboard : deps.clipboard;
      if (typeof clip?.readText !== 'function') {
        pasteFallback('Clipboard reading isn’t available here.');
        return;
      }
      text = await clip.readText();
    } catch {
      pasteFallback('Couldn’t read the clipboard.');
      return;
    }
    applyPastedText(text);
  });

  // iOS: long-press > Paste in the box fires a native paste event; handle it the same way as the button.
  number.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') || e.clipboardData?.getData('text') || '';
    if (!text.trim()) return; // nothing readable: let the browser do its normal paste
    e.preventDefault();
    applyPastedText(text);
  });
  foundAdd.addEventListener('click', () => {
    addFromForm();
  });

  // ---- undo toast ----
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const showUndo = (pkg: Package) => {
    clearTimeout(toastTimer);
    const undo = el('button', { type: 'button', class: 'link-button' }, 'Undo');
    undo.addEventListener('click', () => {
      clearTimeout(toastTimer);
      store.restore(pkg);
      toast.hidden = true;
      // Keyboard / screen-reader users land on the row that came back.
      const restored = [...list.children].find((li) => (li as HTMLElement).dataset.id === pkg.id);
      const target = restored?.querySelector<HTMLElement>('a.track-link') ?? number;
      target.focus();
    });
    toast.replaceChildren(el('span', {}, `Deleted “${pkg.label ?? pkg.number}”. `), undo);
    toast.hidden = false;
    undo.focus(); // the Delete button just vanished; don't drop focus on the page body
    toastTimer = setTimeout(() => (toast.hidden = true), UNDO_MS);
  };

  // ---- storage warning banner ----
  let shownProblem = 'none';
  const renderBanner = () => {
    const problem = store.problem();
    if (problem === shownProblem) return; // don't re-announce on every render
    shownProblem = problem;
    banner.hidden = problem === 'none';
    if (problem === 'none') return;
    if (problem === 'not-saved') {
      banner.replaceChildren(
        el('span', {}, 'Your list can\'t be saved on this device right now - it will be lost when you close the page'),
      );
      return;
    }
    const reset = el('button', { type: 'button', class: 'link-button' }, 'Start a new list');
    reset.addEventListener('click', () => store.resetStorage());
    banner.replaceChildren(
      el(
        'span',
        {},
        'Saved data could not be read; the original is kept. Anything you add now will be lost when you close the page. ',
      ),
      reset,
    );
  };

  // ---- refreshing status ----
  type CardState = { busy: boolean; error?: string; errorCode?: string; info?: string };
  const cardState = new Map<string, CardState>();
  const openTimelines = new Set<string>();
  let refreshingAll = false;

  const focusRefresh = (id: string) =>
    [...list.querySelectorAll<HTMLElement>('[data-refresh]')].find((b) => b.dataset.refresh === id)?.focus();

  /** One in-flight refresh per package id, shared by the card button and "Refresh all". */
  const inflight = new Map<string, Promise<string | null>>();

  const timeOf = (iso: string | undefined) => {
    const t = iso ? new Date(iso).getTime() : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  const isFresh = (p: Package, windowMs: number) => now().getTime() - timeOf(p.status?.fetchedAt) < windowMs;

  /** Returns the error code if it failed (so "Refresh all" can stop early). */
  const refreshOne = (id: string, force: boolean): Promise<string | null> => {
    const running = inflight.get(id);
    if (running) return running;
    const job = runRefresh(id, force).finally(() => inflight.delete(id));
    inflight.set(id, job);
    return job;
  };

  const runRefresh = async (id: string, force: boolean): Promise<string | null> => {
    const p = store.list().find((x) => x.id === id); // always the CURRENT state, never a stale copy
    if (!p) return null;
    if (force && isFresh(p, SINGLE_FRESH_MS)) {
      cardState.set(id, { busy: false, info: TOO_SOON });
      render();
      return null;
    }
    const refocus = (document.activeElement as HTMLElement | null)?.dataset?.refresh === id;
    cardState.set(id, { busy: true });
    render();
    const result = await client.track(p.number, p.carrier, force);
    if (result.ok) {
      // Apply only an answer newer than what is stored (another refresh or tab may have won the race).
      const current = store.list().find((x) => x.id === id);
      if (current && timeOf(result.data.fetchedAt) > timeOf(current.status?.fetchedAt)) {
        store.update(id, { status: result.data });
      }
      cardState.set(id, {
        busy: false,
        ...(result.tooSoon ? { info: TOO_SOON } : {}),
      });
      render();
      if (refocus) focusRefresh(id);
      return null;
    }
    // Keep the last good snapshot; just explain what happened.
    const error = result.code === 'offline' && !p.status ? 'You’re offline. Reconnect and try again.' : result.message;
    cardState.set(id, { busy: false, error, errorCode: result.code });
    render();
    if (refocus) focusRefresh(id);
    return result.code;
  };

  const refreshAll = async () => {
    if (refreshingAll) return;
    if (!message.classList.contains('error')) say('');
    refreshingAll = true;
    refreshNote.textContent = '';
    refreshNote.classList.remove('error');
    refreshAllBtn.disabled = true;
    refreshAllBtn.setAttribute('aria-busy', 'true');
    const needsRefresh = (p: Package) => p.status?.status !== 'delivered' && !isFresh(p, FRESH_MS);
    const packages = store.list();
    const ids = packages.filter(needsRefresh).map((p) => p.id);
    let done = 0;
    let failed = 0;
    let turn = 0;
    let stopped: string | null = null;
    try {
      for (const id of ids) {
        // Re-read this package right before its turn: it may have been deleted, delivered or refreshed meanwhile.
        const current = store.list().find((p) => p.id === id);
        if (!current || !needsRefresh(current)) continue;
        turn++;
        refreshNote.textContent = `Refreshing ${turn} of ${ids.length}…`;
        const err = await refreshOne(id, false);
        if (!err) done++;
        else if (STOP_ALL_CODES.has(err)) {
          // A wrong or missing passphrase fails every package the same way: stop here.
          stopped = cardState.get(id)?.error ?? null;
          break;
        } else failed++; // a per-package problem (quota, courier error ...): carry on with the rest
      }
    } finally {
      refreshingAll = false;
      refreshAllBtn.disabled = false;
      refreshAllBtn.removeAttribute('aria-busy');
    }
    const summary = turn ? `Updated ${done} of ${turn} package${turn === 1 ? '' : 's'}.` : '';
    const errors = failed ? `${failed} could not be checked - see the cards.` : '';
    const skipped = turn < packages.length ? 'Skipped delivered packages and those checked in the last 30 minutes.' : '';
    refreshNote.classList.toggle('error', !!stopped || failed > 0);
    refreshNote.textContent = stopped ?? [summary, errors, skipped].filter(Boolean).join(' ');
  };
  refreshAllBtn.addEventListener('click', () => void refreshAll());

  // ---- list rendering ----
  const fmtDate = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  };

  /** Actions are re-derived from the saved events, so improved wording rules apply to old data too. */
  const actionsFor = (p: Package): ActionRequired[] => {
    if (!p.status) return [];
    const link = trackingLink(p.carrier, p.number);
    return detectActions(p.status.events, p.status.status, {
      ...(link.official ? { url: link.url } : {}),
      ...(p.status.actionHints ? { hints: p.status.actionHints } : {}),
    });
  };

  const progressBar = (p: Package) => {
    const s = p.status!;
    const step = currentStep(s.status, s.events);
    const problem = s.status === 'exception' || s.status === 'returned' || s.status === 'available_for_pickup';
    const ol = el('ol', { class: `steps${problem ? ' steps-problem' : ''}`, role: 'list', 'aria-label': 'Delivery progress' });
    STEPS.forEach((name, i) => {
      const state = i < step || (s.status === 'delivered' && i <= step) ? 'done' : i === step ? 'current' : 'todo';
      // State as text too (not only colour), for screen readers.
      const stateText = state === 'done' ? '(done)' : state === 'current' ? '(current)' : '(not yet)';
      const li = el(
        'li',
        { class: `step ${state}` },
        el('span', { class: 'step-dot', 'aria-hidden': 'true' }),
        el('span', { class: 'step-name' }, name),
        el('span', { class: 'visually-hidden' }, ` ${stateText}`),
      );
      if (state === 'current') li.setAttribute('aria-current', 'step');
      ol.append(li);
    });
    return ol;
  };

  const actionBanner = (a: ActionRequired, p: Package) => {
    const link = trackingLink(p.carrier, p.number);
    const children: (Node | string)[] = [
      el('span', { class: 'action-icon', 'aria-hidden': 'true' }, ACTION_ICON[a.kind] ?? '❗'),
      el('div', { class: 'action-body' }, el('strong', { class: 'action-title' }, 'Needs you'), el('span', { class: 'action-msg' }, a.message)),
    ];
    if (link.official && a.url) {
      children.push(
        el('a', { class: 'action-link', href: a.url, target: '_blank', rel: 'noopener noreferrer' }, `Open ${getCarrier(p.carrier).name} page`, icon('external')),
      );
    }
    return el('div', { class: `action-banner kind-${a.kind}`, role: 'group', 'aria-label': 'This package needs you' }, ...children);
  };

  const statusBlock = (p: Package, actions: ActionRequired[]) => {
    const s = p.status;
    if (!s) return [el('span', { class: 'updated' }, icon('clock'), 'Not checked yet')];
    const parts: Node[] = [];
    parts.push(
      el(
        'div',
        { class: 'status-row' },
        el('span', { class: `status-chip stage-${s.status}` }, icon(STAGE_ICON[s.status]), STAGE_LABEL[s.status] ?? STAGE_LABEL.unknown),
        el('span', { class: 'updated', 'data-fetched': s.fetchedAt }, `Updated ${relativeTime(s.fetchedAt, now())}`),
      ),
    );
    parts.push(progressBar(p), ...actions.map((act) => actionBanner(act, p)));
    if (s.eta && s.status !== 'delivered') {
      const t = etaText(s.eta);
      if (t) parts.push(el('p', { class: 'eta' }, icon('calendar'), t));
    }
    const latest = s.lastEvent ?? s.events[0]?.text;
    if (latest) parts.push(el('p', { class: 'last-event' }, icon('parcel'), el('span', { class: 'visually-hidden' }, 'Last event: '), latest));
    if (s.location) parts.push(el('p', { class: 'location' }, icon('pin'), el('span', { class: 'visually-hidden' }, 'Location: '), s.location));
    if (s.note && s.events.length === 0) parts.push(el('p', { class: 'status-note' }, s.note));
    return parts;
  };

  const timeline = (p: Package) => {
    const events = p.status?.events ?? [];
    if (events.length === 0) return null;
    const details = el('details', { class: 'timeline' }, el('summary', {}, icon('history'), `Event history (${events.length})`, icon('down')));
    if (openTimelines.has(p.id)) details.open = true;
    details.addEventListener('toggle', () => {
      if (details.open) openTimelines.add(p.id);
      else openTimelines.delete(p.id);
    });
    details.append(
      el(
        'ol',
        { class: 'events', role: 'list' },
        ...events.map((e) =>
          el(
            'li',
            {},
            el('time', { datetime: e.at }, eventTime(e.at)),
            el('span', { class: 'event-text' }, e.text),
            ...(e.location ? [el('span', { class: 'event-loc' }, e.location)] : []),
          ),
        ),
      ),
    );
    return details;
  };

  // Reuse the editor so a status update can't discard a nickname being typed.
  let editingId: string | null = null;
  const renameInput = el('input', {
    type: 'text', class: 'rename-input', maxlength: '60', autocomplete: 'off', enterkeyhint: 'done',
    'aria-label': 'Nickname', placeholder: 'Nickname (optional)',
  });
  const saveRename = el('button', { type: 'button', class: 'primary save-rename' }, 'Save');
  const cancelRename = el('button', { type: 'button', class: 'cancel-rename' }, 'Cancel');
  const editor = el('div', { class: 'rename-editor' }, renameInput, saveRename, cancelRename);
  const finishRename = (save: boolean) => {
    const id = editingId;
    if (id === null) return;
    editingId = null;
    if (save) store.update(id, { label: renameInput.value });
    else render();
    [...list.querySelectorAll<HTMLElement>('[data-rename]')].find((b) => b.dataset.rename === id)?.focus();
  };
  saveRename.addEventListener('click', () => finishRename(true));
  cancelRename.addEventListener('click', () => finishRename(false));
  renameInput.addEventListener('keydown', (e) => {
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    finishRename(e.key === 'Enter');
  });

  const row = (p: Package) => {
    const link = trackingLink(p.carrier, p.number);
    const state = cardState.get(p.id);
    const a = el('a', { class: 'track-link', href: link.url, target: '_blank', rel: 'noopener noreferrer' }, link.text, icon('external'));
    const rename = el('button', {
      type: 'button', class: 'rename', 'data-rename': p.id, 'aria-label': `Rename ${p.label ?? p.number}`,
    }, 'Rename');
    rename.addEventListener('click', () => {
      editingId = p.id;
      renameInput.value = p.label ?? '';
      render();
      renameInput.focus();
      renameInput.select();
    });
    const del = el('button', { type: 'button', class: 'delete', 'aria-label': `Delete ${p.label ?? p.number}` }, 'Delete');
    del.addEventListener('click', () => {
      const removed = store.remove(p.id);
      if (removed) {
        say('');
        cardState.delete(p.id);
        openTimelines.delete(p.id);
        showUndo(removed);
      }
    });
    const needsSettings = state?.errorCode && (STOP_ALL_CODES.has(state.errorCode) || state.errorCode === 'no_server');
    const retry = state?.error && !needsSettings && state.errorCode !== 'quota_guard';
    const refresh = el(
      'button',
      { type: 'button', class: 'refresh', 'data-refresh': p.id, 'aria-label': `${retry ? 'Retry: ' : ''}Refresh status for ${p.label ?? p.number}` },
      icon('refresh'),
      state?.busy ? 'Refreshing…' : retry ? 'Retry' : 'Refresh',
    );
    if (!state?.busy && !retry) refresh.append(el('span', { class: 'visually-hidden' }, ' status'));
    if (state?.busy) {
      refresh.disabled = true;
      refresh.setAttribute('aria-busy', 'true');
    }
    refresh.addEventListener('click', () => {
      if (!refreshingAll && refreshNote.classList.contains('error')) refreshNote.textContent = '';
      void refreshOne(p.id, true);
    });

    const feedback: Node[] = [];
    if (state?.error) {
      const problem = el('div', { class: 'refresh-problem' }, icon('alert'), el('p', { class: 'refresh-error', role: 'alert' }, state.error));
      if (needsSettings) {
        const fix = el('button', { type: 'button', 'aria-haspopup': 'dialog' }, 'Open Settings');
        fix.addEventListener('click', openSheet);
        problem.append(fix);
      }
      feedback.push(problem);
    }
    if (state?.info) feedback.push(el('p', { class: 'refresh-info', role: 'status' }, state.info));
    const actions = actionsFor(p);
    const tl = timeline(p);
    const li = el(
      'li',
      { class: `pkg${actions.length ? ' has-actions' : ''}`, 'data-id': p.id, tabindex: '-1' },
      el('div', { class: 'pkg-head' },
        el('h3', { class: 'pkg-title' }, p.label ?? p.number),
        el('span', { class: 'chip' }, carrierLabel(p.carrier, p.number)),
        ...(p.label ? [el('div', { class: 'pkg-number' }, p.number)] : []),
      ),
      ...statusBlock(p, actions),
      ...feedback,
      el('div', { class: 'pkg-actions' }, refresh, a),
      ...(tl ? [tl] : []),
      el('div', { class: 'pkg-date' }, el('span', {}, `Added ${fmtDate(p.addedAt)}`), ...(editingId === p.id ? [] : [rename]), del),
      ...(editingId === p.id ? [editor] : []),
    );
    if (state?.busy) li.setAttribute('aria-busy', 'true');
    return li;
  };

  const renderStrip = (packages: Package[]) => {
    const n = packages.filter((p) => actionsFor(p).length > 0).length;
    needsStrip.hidden = n === 0;
    needsCount.textContent = n === 1 ? '1 package needs you' : `${n} packages need you`;
    delivered.hidden = !packages.length || !packages.every((p) => p.status?.status === 'delivered' && !cardState.get(p.id)?.error);
  };

  const render = () => {
    const packages = store.list();
    const active = document.activeElement as HTMLElement | null;
    const focusedRefresh = active?.dataset?.refresh;
    if (editingId !== null && !packages.some((p) => p.id === editingId)) editingId = null;
    list.replaceChildren(...packages.map(row));
    if (editingId !== null && active && editor.contains(active)) active.focus({ preventScroll: true });
    empty.hidden = packages.length > 0;
    listHead.hidden = packages.length === 0;
    count.textContent = ` ${packages.length}`;
    refreshAllBtn.hidden = packages.length === 0;
    if (!packages.length) refreshNote.textContent = '';
    renderStrip(packages);
    renderBanner();
    if (focusedRefresh && document.activeElement !== active) {
      [...list.querySelectorAll<HTMLElement>('[data-refresh]')].find((b) => b.dataset.refresh === focusedRefresh)?.focus();
    }
  };

  needsStrip.addEventListener('click', () => {
    const target = store
      .list()
      .map((p) => ({ p, n: actionsFor(p).length }))
      .find((x) => x.n > 0);
    if (!target) return;
    const li = [...list.children].find((c) => (c as HTMLElement).dataset.id === target.p.id) as HTMLElement | undefined;
    if (!li) return;
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // An open history can be several screens long. Keep the action, not the middle event, in view.
    const block = li.offsetHeight > window.innerHeight ? 'start' : 'center';
    if (typeof li.scrollIntoView === 'function') li.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block });
    li.classList.add('highlight');
    li.focus({ preventScroll: true });
    setTimeout(() => li.classList.remove('highlight'), 2500);
  });

  // keep "Updated 5 min ago" honest without re-rendering the whole list
  setInterval(() => {
    for (const u of list.querySelectorAll<HTMLElement>('.updated[data-fetched]')) {
      u.textContent = `Updated ${relativeTime(u.dataset.fetched ?? '', now())}`;
    }
  }, 60_000);

  // ---- settings sheet ----
  let lastFocus: HTMLElement | null = null;
  const nativeDialog = typeof sheet.showModal === 'function' && typeof sheet.close === 'function';
  const openSheet = (event: Event) => {
    // Touch Safari doesn't always focus a tapped button. Return to the actual opener.
    lastFocus = event.currentTarget as HTMLElement;
    urlInput.value = settings.workerUrl;
    revealPass(false);
    passInput.value = settings.passphrase;
    settingsMsg.textContent = '';
    settingsMsg.classList.remove('error');
    if (sheet.hasAttribute('open')) return;
    document.body.classList.add('sheet-open');
    // Native modal dialog where available; a bare `open` attribute elsewhere (e.g. jsdom has no showModal).
    if (nativeDialog) sheet.showModal();
    else sheet.setAttribute('open', '');
    urlInput.focus();
  };
  /** Runs once the dialog is closed (by us, by Escape, or by the browser): hand focus back to the opener. */
  const onSheetClosed = () => {
    revealPass(false);
    document.body.classList.remove('sheet-open');
    (lastFocus && lastFocus.isConnected ? lastFocus : settingsBtn).focus();
  };
  const closeSheet = () => {
    if (!sheet.hasAttribute('open')) return;
    if (nativeDialog) sheet.close(); // fires 'close' -> onSheetClosed
    else {
      sheet.removeAttribute('open');
      onSheetClosed();
    }
  };
  sheet.addEventListener('close', onSheetClosed);
  const sheetSay = (text: string, isError = false) => {
    settingsMsg.textContent = text;
    settingsMsg.classList.toggle('error', isError);
  };
  // A test result describes only the draft that was checked.
  sheet.addEventListener('input', () => sheetSay(''));
  /** What is typed in the fields right now (a draft); null, with a message, if the address is not usable. */
  const readDraft = (): Settings | null => {
    const check = validateWorkerUrl(urlInput.value);
    if (!check.ok) {
      sheetSay(check.message, true);
      urlInput.focus();
      return null;
    }
    return { workerUrl: check.value, passphrase: passInput.value };
  };
  /** Make the draft the active settings (Save only). */
  const applySettings = (): boolean => {
    const draft = readDraft();
    if (!draft) return false;
    settings = draft;
    return true;
  };
  settingsBtn.addEventListener('click', openSheet);
  closeBtn.addEventListener('click', closeSheet);
  saveBtn.addEventListener('click', () => {
    if (!applySettings()) return;
    const saved = saveSettings(settingsBacking, settings);
    urlInput.value = settings.workerUrl;
    sheetSay(saved ? 'Saved on this device.' : 'Couldn’t save on this device, so this only lasts until you close the page.', !saved);
  });
  testBtn.addEventListener('click', async () => {
    if (testBtn.getAttribute('aria-busy') === 'true') return; // aria-disabled, not disabled: focus stays put
    const draft = readDraft();
    if (!draft) return;
    const testing = 'Testing…';
    const idleLabel = testBtn.textContent;
    testBtn.textContent = testing;
    sheetSay(testing);
    testBtn.setAttribute('aria-busy', 'true');
    testBtn.setAttribute('aria-disabled', 'true');
    // The DRAFT is tested with its own client; the active settings only change on Save.
    const probe = createClient({ fetch: doFetch, getSettings: () => draft });
    const r = await probe.ping();
    testBtn.textContent = idleLabel;
    testBtn.removeAttribute('aria-busy');
    testBtn.removeAttribute('aria-disabled');
    if (settingsMsg.textContent !== testing) return;
    if (r.ok) sheetSay('Connected. Tap Save to use these settings.');
    else sheetSay(r.message, true);
  });
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSheet();
      return;
    }
    if (e.key !== 'Tab') return;
    const f = [...sheet.querySelectorAll<HTMLElement>('input, button')].filter((x) => !x.hasAttribute('disabled'));
    const first = f[0];
    const last = f[f.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) closeSheet(); // tap on the dimmed backdrop
  });

  store.subscribe(render);
  render();
}
