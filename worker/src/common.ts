import { getCarrier } from '../../src/carriers/registry';
import { detectActions } from '../../src/status/needsAction';
import type { ActionKind, Stage, TrackEvent, TrackResponse } from '../../src/status/types';

export const MAX_EVENTS = 50;

export const OUT_FOR_DELIVERY_TEXT =
  /\bout for delivery\b|\bwith (?:the |a )?(?:delivery )?(?:courier|driver|carrier) for delivery\b|\bon (?:its|the) way to (?:you|deliver)\b|\bloaded (?:on|onto) (?:the |a )?delivery (?:vehicle|van)\b|\bwith delivery courier\b|\bbeing delivered today\b/i;
const PLACE = '(?:service point|parcel ?shop|parcel locker|locker|packstation|pick-?\\s?up point|collection point)';
/** Affirmative wording: the parcel is waiting for the recipient. */
const PICKUP_STRONG = new RegExp(
  [
    '\\b(?:ready|available|awaiting|waiting) (?:for|to be) (?:customer |recipient )?(?:pick-?\\s?up|collect(?:ion|ed)?)\\b',
    '\\bready to (?:be )?(?:pick(?:ed)? up|collect(?:ed)?)\\b',
    `\\bheld (?:at|for)\\b[^.;]{0,30}\\b(?:location|post office|pick-?\\s?up|collection|${PLACE})\\b`,
    '\\bcollect (?:your |the )?(?:parcel|package|item|shipment)\\b',
  ].join('|'),
  'i',
);
/** A place name next to "ready"-type wording ("parcel locker: ready"). */
const PICKUP_PLACE_READY = new RegExp(
  `\\b${PLACE}\\b[^.;]{0,40}\\b(?:ready|available|waiting|awaiting)\\b|\\b(?:ready|available|waiting|awaiting)\\b[^.;]{0,40}\\b${PLACE}\\b`,
  'i',
);
/** "Departed from / arrived at / processed at the service point" is transit, not a pickup. */
const PICKUP_TRANSIT = new RegExp(
  `\\b(?:departed|departure|left|leaving|arrived|arrives?|arriving|processed|sorted|forwarded|dispatched|en route|in transit|transferred|handed over|collected from)\\b[^.;]{0,40}\\b${PLACE}\\b`,
  'i',
);
export const isPickupText = (text: string): boolean =>
  PICKUP_STRONG.test(text) || (PICKUP_PLACE_READY.test(text) && !PICKUP_TRANSIT.test(text));
export const RETURNED_TEXT = /\breturn(?:ed|ing)? to (?:sender|shipper)\b|\bbeing returned\b|\breturn to sender\b/i;

/** Parse a date string from a courier; strings without a zone are read as UTC. */
export function toIso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Courier's calendar date as 'YYYY-MM-DD' (we show it as a date, not a moment). */
export function toDateOnly(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  if (!m) return undefined;
  return Number.isNaN(new Date(m[1]!).getTime()) ? undefined : m[1];
}

/** Newest first, no exact duplicates, capped. */
export function sortEvents(events: TrackEvent[]): TrackEvent[] {
  const sorted = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => b.e.at.localeCompare(a.e.at) || a.i - b.i)
    .map((x) => x.e);
  const seen = new Set<string>();
  const out: TrackEvent[] = [];
  for (const e of sorted) {
    const key = `${e.at}|${e.text}|${e.location ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= MAX_EVENTS) break;
  }
  return out;
}

export function clean(s: unknown, max = 300): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : undefined;
}

export function buildResponse(args: {
  number: string;
  carrier: string;
  source: TrackResponse['source'];
  fetchedAt: string;
  stage: Stage;
  events: TrackEvent[];
  eta?: string | undefined;
  note?: string | undefined;
  locationFallback?: string | undefined;
  /** Structured courier signals (not wording) that should raise an action. */
  hints?: ActionKind[] | undefined;
}): TrackResponse {
  const events = sortEvents(args.events);
  const latest = events[0];
  const location = latest?.location ?? args.locationFallback;
  return withCarrier(
    {
      number: args.number,
      carrier: args.carrier,
      source: args.source,
      fetchedAt: args.fetchedAt,
      status: args.stage,
      ...(latest ? { lastEvent: latest.text } : {}),
      ...(location ? { location } : {}),
      ...(args.eta ? { eta: args.eta } : {}),
      ...(args.note ? { note: args.note } : {}),
      events,
      ...(args.hints?.length ? { actionHints: args.hints } : {}),
      needsAction: [],
    },
    args.carrier,
  );
}

/**
 * Attach a carrier and derive the action links for THAT carrier. Used for live
 * answers and for cache hits alike, because the cache holds only
 * carrier-independent status.
 */
export function withCarrier(r: TrackResponse, carrier: string): TrackResponse {
  const info = getCarrier(carrier);
  const url = info.official ? info.trackingUrl(r.number) : undefined;
  return {
    ...r,
    carrier,
    needsAction: detectActions(r.events, r.status, {
      ...(url ? { url } : {}),
      ...(r.actionHints ? { hints: r.actionHints } : {}),
    }),
  };
}
