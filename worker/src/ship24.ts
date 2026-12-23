import type { ActionKind, Stage, TrackEvent, TrackResponse } from '../../src/status/types';
import { HttpError, fetchWithTimeout } from './env';
import type { Env } from './env';
import { RETURNED_TEXT, buildResponse, clean, toDateOnly, toIso } from './common';

const BASE = 'https://api.ship24.com/public/v1';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});

const MILESTONES: Record<string, Stage> = {
  pending: 'unknown',
  info_received: 'label_created',
  in_transit: 'in_transit',
  out_for_delivery: 'out_for_delivery',
  failed_attempt: 'exception',
  available_for_pickup: 'available_for_pickup',
  delivered: 'delivered',
  exception: 'exception',
};

type Signal = { stage: Stage; hints: ActionKind[]; /** only a generic milestone: wording may still refine it */ weak: boolean };

/**
 * Read an event's own status codes (statusCode, statusCategory, statusMilestone).
 * These do not depend on the language of the event text.
 */
function signalFrom(e: Rec): Signal | undefined {
  const sig = [e.statusCode, e.statusCategory, e.statusMilestone]
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.toLowerCase())
    .join(' ');
  if (!sig) return undefined;
  if (/(?:^|[^a-z])return/.test(sig)) return { stage: 'returned', hints: ['delivery_exception'], weak: false };
  if (/failed_?attempt|delivery_failed|attempt_failed|undelivered/.test(sig)) {
    return { stage: 'exception', hints: ['delivery_attempted'], weak: false };
  }
  if (/(?:available|ready|awaiting)_for_pick_?up|pick_?up_available/.test(sig)) {
    return { stage: 'available_for_pickup', hints: ['pickup_ready'], weak: false };
  }
  if (/out_for_delivery/.test(sig)) return { stage: 'out_for_delivery', hints: [], weak: false };
  if (/(?:^|[\s_])delivered(?:$|[\s_])/.test(sig)) return { stage: 'delivered', hints: [], weak: false };
  if (/exception/.test(sig)) return { stage: 'exception', hints: ['delivery_exception'], weak: true };
  if (/in_transit|(?:^|[\s_])transit(?:$|[\s_])/.test(sig)) return { stage: 'in_transit', hints: [], weak: true };
  if (/info_received|(?:^|[\s_])info(?:$|[\s_])/.test(sig)) return { stage: 'label_created', hints: [], weak: true };
  return undefined;
}

export const NO_DATA_NOTE =
  "The courier hasn't shared any tracking updates yet. That's normal for a new label. Check again later.";

/** True when Ship24 answered but has nothing (no events, nothing known about the shipment). */
function isNoData(tracking: Rec | undefined): boolean {
  if (!tracking) return true;
  const events = Array.isArray(tracking.events) ? tracking.events : [];
  if (events.length > 0) return false;
  const shipment = rec(tracking.shipment);
  const delivery = rec(shipment.delivery);
  const milestone = shipment.statusMilestone;
  const informative = (milestone && milestone !== 'pending') || delivery.estimatedDeliveryDate || delivery.courierEstimatedDeliveryDate;
  return !informative;
}

/** Map Ship24's `data.trackings[0]` to our shape. Exported for tests. */
export function normalizeShip24(body: unknown, number: string, carrier: string, now: Date): TrackResponse {
  const trackings = rec(rec(body).data).trackings;
  const tracking = Array.isArray(trackings) ? rec(trackings[0]) : undefined;
  const fetchedAt = now.toISOString();

  if (!tracking || isNoData(tracking)) {
    return {
      ...buildResponse({ number, carrier, source: 'ship24', fetchedAt, stage: 'unknown', events: [], note: NO_DATA_NOTE }),
    };
  }

  const shipment = rec(tracking.shipment);
  const delivery = rec(shipment.delivery);
  const events: TrackEvent[] = [];
  let latest: { at: string; signal: Signal } | undefined;
  for (const raw of Array.isArray(tracking.events) ? tracking.events : []) {
    const e = rec(raw);
    const at = toIso(e.occurrenceDatetime) ?? toIso(e.datetime) ?? toIso(e.utcOccurrenceDatetime);
    const text = clean(e.status) ?? clean(e.description);
    if (!at || !text) continue;
    const location = clean(e.location, 120);
    events.push({ at, text, ...(location ? { location } : {}) });
    const signal = signalFrom(e);
    if (signal && (!latest || at >= latest.at)) latest = { at, signal };
  }

  // Structured codes first (they are the same in every language); English wording is only a fallback.
  const fromEvent = latest?.signal;
  const shipmentStage = typeof shipment.statusMilestone === 'string' ? MILESTONES[shipment.statusMilestone] : undefined;
  let stage: Stage;
  let hints: ActionKind[] = [];
  if (shipmentStage === 'delivered' || fromEvent?.stage === 'delivered') {
    stage = 'delivered';
  } else if (fromEvent) {
    stage = fromEvent.stage === 'in_transit' || fromEvent.stage === 'label_created' ? (shipmentStage ?? fromEvent.stage) : fromEvent.stage;
    hints = fromEvent.hints;
  } else {
    stage = shipmentStage ?? 'unknown';
  }
  if (!fromEvent || fromEvent.weak) {
    const newest = [...events].sort((a, b) => b.at.localeCompare(a.at))[0];
    if (stage !== 'delivered' && newest && RETURNED_TEXT.test(newest.text)) stage = 'returned';
  }

  const eta = toDateOnly(delivery.estimatedDeliveryDate) ?? toDateOnly(delivery.courierEstimatedDeliveryDate);
  return buildResponse({ number, carrier, source: 'ship24', fetchedAt, stage, events, eta, hints });
}

export async function fetchShip24(number: string, carrier: string, env: Env, now: Date): Promise<TrackResponse> {
  const key = env.SHIP24_API_KEY;
  if (!key) throw new HttpError(500, 'misconfigured', 'The server is not set up correctly.');
  const path = env.SHIP24_ENDPOINT === 'track' ? '/trackers/track' : '/tracking/search';

  const res = await fetchWithTimeout(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ trackingNumber: number }),
  });

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(
      502,
      'ship24_key_invalid',
      "Ship24 didn't accept the server's API key, or the plan has run out. Check the key in your Ship24 account.",
    );
  }
  if (res.status === 404) {
    throw new HttpError(404, 'not_found', "The courier network doesn't know this tracking number (yet). Check the number, or try again later.");
  }
  if (res.status === 429) {
    throw new HttpError(503, 'courier_busy', 'Ship24 says too many requests were made. Please try again in a few minutes.');
  }
  if (res.status === 400 || res.status === 422) {
    throw new HttpError(422, 'number_rejected', "The tracking service didn't accept this tracking number. Check it for typos.");
  }
  if (!res.ok) {
    throw new HttpError(502, 'upstream_error', "The tracking service had a problem. Please try again later.");
  }
  let body: unknown;
  try {
    body = JSON.parse(res.text);
  } catch {
    throw new HttpError(502, 'upstream_error', "The tracking service sent an answer we couldn't read.");
  }
  return normalizeShip24(body, number, carrier, now);
}
