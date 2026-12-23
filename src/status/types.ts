/**
 * Types shared by the Cloudflare Worker and the PWA. Pure types only: no DOM,
 * no Worker APIs, so both TypeScript projects can import this file.
 */

export type Stage =
  | 'unknown'
  | 'label_created'
  | 'in_transit'
  | 'out_for_delivery'
  | 'available_for_pickup'
  | 'delivered'
  | 'exception'
  | 'returned';

export const STAGES: readonly Stage[] = [
  'unknown',
  'label_created',
  'in_transit',
  'out_for_delivery',
  'available_for_pickup',
  'delivered',
  'exception',
  'returned',
];

export type ActionKind =
  | 'pay_duties'
  | 'held_at_customs'
  | 'delivery_attempted'
  | 'address_issue'
  | 'signature_or_id_required'
  | 'pickup_ready'
  | 'delivery_exception';

export type ActionRequired = {
  kind: ActionKind;
  /** Plain English, safe to show to the user. */
  message: string;
  /** Where to go to deal with it (usually the carrier's official tracking page). */
  url?: string;
  /** ISO timestamp of the event that raised it. */
  detectedAt: string;
};

export type TrackEvent = { at: string; text: string; location?: string };

export type TrackResponse = {
  number: string;
  carrier: string;
  source: 'dhl-api' | 'ship24';
  /** When the courier data was fetched (ISO). */
  fetchedAt: string;
  /** Set when this answer came out of the Worker's cache. */
  cachedAt?: string;
  /** True when served from cache. */
  cached?: boolean;
  /** True when the caller asked to force a refresh but the cache was too fresh (< 10 min). */
  refreshTooSoon?: boolean;
  status: Stage;
  lastEvent?: string;
  location?: string;
  /** Estimated delivery date, 'YYYY-MM-DD' (the courier's local calendar date). */
  eta?: string;
  /** Friendly extra info, e.g. "No updates from the courier yet". */
  note?: string;
  /** Newest first, capped at 50. */
  events: TrackEvent[];
  /** Structured signals from the courier (not wording), e.g. a failed attempt. Feed action detection. */
  actionHints?: ActionKind[];
  needsAction: ActionRequired[];
};

export type ApiErrorBody = { error: { code: string; message: string } };
