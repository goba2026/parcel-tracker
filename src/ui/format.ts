import type { Stage, TrackEvent } from '../status/types';

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function relativeTime(iso: string, now: Date): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now.getTime() - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** 'YYYY-MM-DD' -> "Arriving Tue, Dec 9". A calendar date, so no time-zone shifting. */
export function etaText(eta: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(eta);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return '';
  return `Arriving ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

/** Local date and time of an event, e.g. "Dec 3, 2:00 PM". */
export function eventTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export const STAGE_LABEL: Record<Stage, string> = {
  unknown: 'No updates yet',
  label_created: 'Label created',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  available_for_pickup: 'Ready for pickup',
  delivered: 'Delivered',
  exception: 'Problem with delivery',
  returned: 'Returned to sender',
};

export const STEPS = ['Label created', 'In transit', 'Out for delivery', 'Delivered'] as const;

const OUT_FOR_DELIVERY = /\bout for delivery\b|\bwith delivery courier\b/i;

/**
 * Which of the 4 steps is current (0-3), or -1 when nothing is known.
 * Exception / returned states keep the bar at the last step we can infer from events.
 */
export function currentStep(stage: Stage, events: readonly TrackEvent[]): number {
  switch (stage) {
    case 'label_created':
      return 0;
    case 'in_transit':
      return 1;
    case 'out_for_delivery':
    case 'available_for_pickup':
      return 2;
    case 'delivered':
      return 3;
    case 'unknown':
      return -1;
    default: {
      if (events.some((e) => OUT_FOR_DELIVERY.test(e.text))) return 2;
      if (events.length >= 2) return 1;
      return events.length === 1 ? 0 : -1;
    }
  }
}
