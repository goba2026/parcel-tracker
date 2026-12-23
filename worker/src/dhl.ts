import type { Stage, TrackEvent, TrackResponse } from '../../src/status/types';
import { HttpError, fetchWithTimeout } from './env';
import type { Env } from './env';
import {
  OUT_FOR_DELIVERY_TEXT,
  RETURNED_TEXT,
  isPickupText,
  buildResponse,
  clean,
  toDateOnly,
  toIso,
} from './common';

const DHL_URL = 'https://api-eu.dhl.com/track/shipments';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});

function locationText(loc: unknown): string | undefined {
  const address = rec(rec(loc).address);
  const parts = [clean(address.addressLocality, 80), clean(address.countryCode, 3)].filter(Boolean);
  return parts.length ? parts.join(', ') : undefined;
}

function eventText(e: Rec): string | undefined {
  const main = clean(e.description) ?? clean(e.status);
  const remark = clean(e.remark);
  if (main && remark && !main.includes(remark)) return `${main}. ${remark}`;
  return main ?? remark;
}

function stageFrom(statusCode: unknown, latestText: string): Stage {
  if (RETURNED_TEXT.test(latestText)) return 'returned';
  let base: Stage;
  switch (typeof statusCode === 'string' ? statusCode.toLowerCase() : '') {
    case 'pre-transit':
      base = 'label_created';
      break;
    case 'transit':
      base = 'in_transit';
      break;
    case 'delivered':
      return 'delivered';
    case 'failure':
      // A failed delivery often ends with "taken to the service point, ready for pickup".
      return isPickupText(latestText) ? 'available_for_pickup' : 'exception';
    default:
      base = 'unknown';
  }
  if (OUT_FOR_DELIVERY_TEXT.test(latestText)) return 'out_for_delivery';
  if (isPickupText(latestText)) return 'available_for_pickup';
  return base;
}

/** Map a DHL Unified Tracking JSON body to our shape. Exported for tests. */
export function normalizeDhl(body: unknown, number: string, carrier: string, now: Date): TrackResponse {
  const shipment = rec(Array.isArray(rec(body).shipments) ? (rec(body).shipments as unknown[])[0] : undefined);
  if (Object.keys(shipment).length === 0) {
    throw new HttpError(404, 'not_found', "DHL doesn't know this tracking number (yet). Check the number, or try again later.");
  }
  const status = rec(shipment.status);
  const events: TrackEvent[] = [];
  const add = (e: Rec) => {
    const at = toIso(e.timestamp);
    const text = eventText(e);
    if (!at || !text) return;
    const location = locationText(e.location);
    events.push({ at, text, ...(location ? { location } : {}) });
  };
  if (Array.isArray(shipment.events)) shipment.events.forEach((e) => add(rec(e)));
  // The top-level status is usually also the newest event; make sure it is there.
  add(status);

  events.sort((a, b) => b.at.localeCompare(a.at));
  const latestText = events[0]?.text ?? eventText(status) ?? '';
  const stage = stageFrom(status.statusCode, latestText);

  const note = clean(rec(status).nextSteps) ?? undefined;
  return buildResponse({
    number,
    carrier,
    source: 'dhl-api',
    fetchedAt: now.toISOString(),
    stage,
    events,
    eta: toDateOnly(shipment.estimatedTimeOfDelivery),
    note,
    locationFallback: locationText(status.location),
  });
}

export async function fetchDhl(number: string, carrier: string, env: Env, now: Date): Promise<TrackResponse> {
  const key = env.DHL_API_KEY;
  if (!key) throw new HttpError(500, 'misconfigured', 'The server is not set up correctly.');

  const res = await fetchWithTimeout(`${DHL_URL}?trackingNumber=${encodeURIComponent(number)}`, {
    method: 'GET',
    headers: { 'DHL-API-Key': key, Accept: 'application/json' },
  });

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(
      502,
      'dhl_key_not_active',
      "DHL didn't accept the server's API key. It may still be waiting for DHL to activate it. Try again later.",
    );
  }
  if (res.status === 404) {
    throw new HttpError(404, 'not_found', "DHL doesn't know this tracking number (yet). Check the number, or try again later.");
  }
  if (res.status === 429) {
    throw new HttpError(503, 'courier_busy', 'DHL says too many requests were made. Please try again in a few minutes.');
  }
  if (!res.ok) {
    throw new HttpError(502, 'upstream_error', "DHL's tracking service had a problem. Please try again later.");
  }
  let body: unknown;
  try {
    body = JSON.parse(res.text);
  } catch {
    throw new HttpError(502, 'upstream_error', "DHL's tracking service sent an answer we couldn't read.");
  }
  return normalizeDhl(body, number, carrier, now);
}
