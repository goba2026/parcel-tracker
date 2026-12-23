import type { FetchLike } from '../api/client';
import type { CarrierId, Package, Stage, TrackResponse } from '../model/types';
import type { ActionKind, TrackEvent } from '../status/types';
import { detectActions } from '../status/needsAction';

/**
 * Made-up packages and a pretend status service for the public demo.
 * Nothing here contacts a courier: every update is invented on the device.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Scenario = {
  status: Stage;
  /** Days from now until the estimated delivery. */
  etaDays?: number;
  /** Newest first: hours ago, wording, place. */
  events: [hoursAgo: number, text: string, location?: string][];
  hints?: ActionKind[];
};

const OUT_FOR_DELIVERY: Scenario = {
  status: 'out_for_delivery',
  etaDays: 0,
  events: [
    [3, 'Out for delivery', 'Springfield, US'],
    [14, 'Arrived at local facility', 'Springfield, US'],
    [38, 'Departed sorting facility', 'Riverton, US'],
    [60, 'Label created'],
  ],
};
const CUSTOMS: Scenario = {
  status: 'in_transit',
  events: [
    [5, 'Import duties are due. Payment required before delivery', 'Springfield, US'],
    [29, 'Arrived in destination country', 'Springfield, US'],
    [76, 'Departed origin country', 'Lakeside, GB'],
  ],
  hints: ['pay_duties'],
};
const IN_TRANSIT: Scenario = {
  status: 'in_transit',
  etaDays: 2,
  events: [
    [8, 'Departed sorting facility', 'Riverton, US'],
    [27, 'Picked up by the courier', 'Fairview, US'],
    [33, 'Label created'],
  ],
};
const DELIVERED: Scenario = {
  status: 'delivered',
  events: [
    [26, 'Delivered, left at front door', 'Springfield, US'],
    [31, 'Out for delivery', 'Springfield, US'],
    [55, 'Departed sorting facility', 'Riverton, US'],
  ],
};

type Sample = { number: string; carrier: CarrierId; label: string; addedDaysAgo: number; checkedMinutesAgo: number; scenario: Scenario };

export const SAMPLES: readonly Sample[] = [
  { number: '1Z999AA10123456784', carrier: 'ups', label: 'Headphones', addedDaysAgo: 2, checkedMinutesAgo: 45, scenario: OUT_FOR_DELIVERY },
  { number: 'EE123456785GB', carrier: 'royalmail', label: 'Birthday gift', addedDaysAgo: 4, checkedMinutesAgo: 50, scenario: CUSTOMS },
  { number: '123456789012', carrier: 'fedex', label: 'Running shoes', addedDaysAgo: 5, checkedMinutesAgo: 65, scenario: IN_TRANSIT },
  { number: '9400100000000000000000', carrier: 'usps', label: 'Coffee beans', addedDaysAgo: 6, checkedMinutesAgo: 80, scenario: DELIVERED },
];

/** A local calendar date, so "arriving today" is right in the visitor's time zone. */
function localDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Numbers a visitor adds always get the same invented story. */
function scenarioFor(number: string): Scenario {
  const sample = SAMPLES.find((s) => s.number === number);
  if (sample) return sample.scenario;
  const sum = [...number].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  return [IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED][sum % 3]!;
}

export function demoStatus(number: string, carrier: string, now: Date, scenario = scenarioFor(number)): TrackResponse {
  const events: TrackEvent[] = scenario.events.map(([hoursAgo, text, location]) => ({
    at: new Date(now.getTime() - hoursAgo * HOUR).toISOString(),
    text,
    ...(location ? { location } : {}),
  }));
  const latest = events[0]!;
  return {
    number,
    carrier,
    source: 'ship24',
    fetchedAt: now.toISOString(),
    status: scenario.status,
    lastEvent: latest.text,
    ...(latest.location ? { location: latest.location } : {}),
    ...(scenario.etaDays === undefined ? {} : { eta: localDate(new Date(now.getTime() + scenario.etaDays * DAY)) }),
    events,
    ...(scenario.hints ? { actionHints: scenario.hints } : {}),
    needsAction: detectActions(events, scenario.status, { hints: scenario.hints }),
  };
}

export function samplePackages(now: Date): Package[] {
  return SAMPLES.map((s, i) => ({
    id: `demo-${i + 1}`,
    number: s.number,
    carrier: s.carrier,
    carrierSource: 'detected',
    label: s.label,
    addedAt: new Date(now.getTime() - s.addedDaysAgo * DAY).toISOString(),
    status: demoStatus(s.number, s.carrier, new Date(now.getTime() - s.checkedMinutesAgo * MINUTE), s.scenario),
  }));
}

/** Stands in for the network: answers like the real status service, with invented updates. */
export function demoFetch(now: () => Date = () => new Date(), delayMs = 500): FetchLike {
  return async (_url, init) => {
    const { number, carrier } = JSON.parse(String(init?.body)) as { number: string; carrier: string };
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return new Response(JSON.stringify(demoStatus(number, carrier, now())), {
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
