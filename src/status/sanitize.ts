import { STAGES } from './types';
import type { ActionKind, ActionRequired, Stage, TrackEvent, TrackResponse } from './types';

const ACTION_KINDS = new Set<string>([
  'pay_duties',
  'held_at_customs',
  'delivery_attempted',
  'address_issue',
  'signature_or_id_required',
  'pickup_ready',
  'delivery_exception',
]);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const validDate = (s: string) => !Number.isNaN(new Date(s).getTime());

/**
 * Validate a stored or received status. Anything unusable returns undefined,
 * so an old or damaged row simply shows as "no status yet" instead of crashing.
 */
export function sanitizeStatus(v: unknown): TrackResponse | undefined {
  if (!isRecord(v)) return undefined;
  const fetchedAt = str(v.fetchedAt);
  if (!fetchedAt || !validDate(fetchedAt)) return undefined;
  if (v.source !== 'dhl-api' && v.source !== 'ship24') return undefined;
  const status: Stage = STAGES.includes(v.status as Stage) ? (v.status as Stage) : 'unknown';

  const events: TrackEvent[] = [];
  if (Array.isArray(v.events)) {
    for (const e of v.events.slice(0, 50)) {
      if (!isRecord(e)) continue;
      const at = str(e.at);
      const text = str(e.text);
      if (!at || !text || !validDate(at)) continue;
      const location = str(e.location);
      events.push({ at, text, ...(location ? { location } : {}) });
    }
  }
  const needsAction: ActionRequired[] = [];
  if (Array.isArray(v.needsAction)) {
    for (const a of v.needsAction) {
      if (!isRecord(a) || typeof a.kind !== 'string' || typeof a.message !== 'string') continue;
      needsAction.push(a as unknown as ActionRequired);
    }
  }
  const out: TrackResponse = {
    number: str(v.number) ?? '',
    carrier: str(v.carrier) ?? 'unknown',
    source: v.source,
    fetchedAt,
    status,
    events,
    needsAction,
  };
  if (Array.isArray(v.actionHints)) {
    const hints = v.actionHints.filter((h): h is ActionKind => typeof h === 'string' && ACTION_KINDS.has(h));
    if (hints.length) out.actionHints = hints;
  }
  for (const k of ['cachedAt', 'lastEvent', 'location', 'eta', 'note'] as const) {
    const s = str(v[k]);
    if (s) out[k] = s;
  }
  return out;
}
