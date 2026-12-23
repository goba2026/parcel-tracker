import { describe, expect, it } from 'vitest';
import { detectActions } from '../src/status/needsAction';
import type { ActionKind, Stage, TrackEvent } from '../src/status/types';

/** Build a newest-first event list from texts given NEWEST FIRST. */
function evs(...texts: string[]): TrackEvent[] {
  return texts.map((text, i) => ({
    text,
    at: new Date(Date.UTC(2026, 10, 20, 12, 0, 0) - i * 3600_000).toISOString(),
  }));
}
const kinds = (events: TrackEvent[], stage: Stage = 'in_transit') => detectActions(events, stage).map((a) => a.kind);

// All strings below are synthetic wordings, not copied from any carrier.
const positives: [string, ActionKind][] = [
  // pay_duties
  ['Import duties and taxes due before delivery can proceed', 'pay_duties'],
  ['Customs duties of EUR 14.20 are payable by the recipient', 'pay_duties'],
  ['Payment required to release your shipment from customs', 'pay_duties'],
  ['Clearance fee outstanding - shipment on hold', 'pay_duties'],
  ['Pay now to release your parcel', 'pay_duties'],
  ['Awaiting payment of import VAT', 'pay_duties'],
  ['Brokerage fees due from consignee', 'pay_duties'],
  ['Please pay the import charges online to receive your package', 'pay_duties'],
  ['Customs fees unpaid', 'pay_duties'],
  ['Duties/taxes to be paid by receiver', 'pay_duties'],
  ['Payment of duties is needed to continue clearance', 'pay_duties'],
  ['Shipment held: customs payment pending', 'pay_duties'],
  ['Duties not paid - delivery cannot continue', 'pay_duties'],
  ['Your parcel has import fees outstanding', 'pay_duties'],
  // held_at_customs
  ['Shipment held at customs', 'held_at_customs'],
  ['Clearance delay at destination', 'held_at_customs'],
  ['Package under inspection by customs', 'held_at_customs'],
  ['Delayed - customs inspection in progress', 'held_at_customs'],
  ['Held by customs authorities for review', 'held_at_customs'],
  ['Customs delay: additional documents required', 'held_at_customs'],
  ['Item detained by customs', 'held_at_customs'],
  ['Customs issue - more information needed from the recipient', 'held_at_customs'],
  ['Shipment delayed in customs', 'held_at_customs'],
  // delivery_attempted
  ['Delivery attempted - recipient not available', 'delivery_attempted'],
  ['Unable to deliver: nobody home', 'delivery_attempted'],
  ['We missed you! A card was left at your door', 'delivery_attempted'],
  ['Delivery failed, business closed', 'delivery_attempted'],
  ['Attempted delivery, notice left', 'delivery_attempted'],
  ['The courier could not deliver your parcel today', 'delivery_attempted'],
  ['Sorry we missed you - no one was home', 'delivery_attempted'],
  ['Failed delivery attempt', 'delivery_attempted'],
  ['Delivery unsuccessful', 'delivery_attempted'],
  ['Customer not home, calling card left', 'delivery_attempted'],
  // address_issue
  ['Address incorrect - delivery on hold', 'address_issue'],
  ['Undeliverable as addressed', 'address_issue'],
  ['Incomplete address, contact sender', 'address_issue'],
  ['The delivery address is invalid', 'address_issue'],
  ['Recipient needs a better address for delivery', 'address_issue'],
  ['Address not found', 'address_issue'],
  ['Please confirm your address to continue delivery', 'address_issue'],
  ['Unable to locate the delivery address', 'address_issue'],
  // signature_or_id_required
  ['Adult signature required on delivery', 'signature_or_id_required'],
  ['Signature required', 'signature_or_id_required'],
  ['A signature is required at delivery', 'signature_or_id_required'],
  ['Recipient must present identification at delivery', 'signature_or_id_required'],
  ['ID required for delivery', 'signature_or_id_required'],
  ['Delivery requires a signature from the recipient', 'signature_or_id_required'],
  ['Please show photo ID when the courier arrives', 'signature_or_id_required'],
  ['Direct signature needed', 'signature_or_id_required'],
  // pickup_ready
  ['Ready for pickup at your local post office', 'pickup_ready'],
  ['Available for pickup', 'pickup_ready'],
  ['Held at location for pickup', 'pickup_ready'],
  ['Hold at post office - collect within 15 days', 'pickup_ready'],
  ['Your parcel is waiting in the parcel locker at Main St', 'pickup_ready'],
  ['Parcel ready to be collected from the pickup point', 'pickup_ready'],
  ['Available for collection at the service point', 'pickup_ready'],
  ['Awaiting collection', 'pickup_ready'],
  ['Item held at the Elm Street branch counter for customer pickup', 'pickup_ready'],
];

describe('detectActions: positives', () => {
  it('has at least 40 positive samples', () => expect(positives.length).toBeGreaterThanOrEqual(40));

  it.each(positives)('%s -> %s', (text, kind) => {
    const found = kinds(evs(text));
    expect(found).toContain(kind);
  });

  it('raises the generic exception only when the stage is exception', () => {
    expect(kinds(evs('Shipment damaged in handling'), 'in_transit')).toEqual([]);
    expect(kinds(evs('Shipment damaged in handling'), 'exception')).toEqual(['delivery_exception']);
    expect(kinds(evs('Delayed because of severe weather'), 'in_transit')).toEqual([]);
    expect(kinds(evs('Delayed because of severe weather'), 'exception')).toEqual(['delivery_exception']);
    expect(kinds(evs('Returned to sender'), 'returned')).toEqual(['delivery_exception']);
    expect(kinds(evs('Recipient refused the parcel'), 'exception')).toEqual(['delivery_exception']);
  });

  it('tailors the exception message', () => {
    const [a] = detectActions(evs('Package damaged'), 'exception');
    expect(a!.message).toMatch(/damaged/);
    const [b] = detectActions(evs('Returned to sender'), 'returned');
    expect(b!.message).toMatch(/sent back/);
  });

  it('does not add a generic exception on top of a specific action', () => {
    expect(kinds(evs('Exception: held at customs'), 'exception')).toEqual(['held_at_customs']);
  });

  it('raises pickup_ready from the stage alone', () => {
    expect(kinds(evs('Arrived at a branch'), 'available_for_pickup')).toEqual(['pickup_ready']);
  });

  it('carries plain-English messages, the url and the event time', () => {
    const events = evs('Import duties due');
    const [a] = detectActions(events, 'in_transit', { url: 'https://example.test/t' });
    expect(a!.message).toMatch(/duties or taxes/i);
    expect(a!.url).toBe('https://example.test/t');
    expect(a!.detectedAt).toBe(events[0]!.at);
  });

  it('puts pay_duties first and dedupes per kind', () => {
    const found = detectActions(
      evs('Signature required', 'Delivery attempted', 'Duties due', 'Duties payable by recipient'),
      'exception',
    ).map((a) => a.kind);
    expect(found).toEqual(['pay_duties', 'delivery_attempted', 'signature_or_id_required']);
    expect(new Set(found).size).toBe(found.length);
  });

  it('does not raise held_at_customs on top of a payment request in the same event', () => {
    expect(kinds(evs('Held at customs until duties are paid - payment required'))).toEqual(['pay_duties']);
  });
});

describe('detectActions: resolution by later events', () => {
  it('duties paid later removes pay_duties', () => {
    expect(kinds(evs('Duties paid, thank you for your payment', 'Duties due before delivery'))).toEqual([]);
  });
  it('released from customs removes held_at_customs and pay_duties', () => {
    expect(kinds(evs('Released from customs', 'Held at customs', 'Customs duties payable'))).toEqual([]);
  });
  it('clearance completed removes held_at_customs', () => {
    expect(kinds(evs('Customs clearance completed', 'Delayed - customs inspection'))).toEqual([]);
  });
  it('out for delivery clears an earlier failed attempt', () => {
    expect(kinds(evs('Out for delivery', 'Delivery attempted - nobody home'))).toEqual([]);
  });
  it('a rescheduled delivery clears an attempt', () => {
    expect(kinds(evs('Delivery rescheduled for Friday', 'Unable to deliver'))).toEqual([]);
  });
  it('picked up clears pickup_ready', () => {
    expect(kinds(evs('Collected by recipient', 'Ready for pickup'))).toEqual([]);
  });
  it('a corrected address clears address_issue', () => {
    expect(kinds(evs('Address corrected', 'Address incorrect'))).toEqual([]);
  });
  it('an action raised AFTER an earlier resolution still shows', () => {
    expect(kinds(evs('Held at customs', 'Released from customs'))).toEqual(['held_at_customs']);
  });
  it('a delivered event clears everything before it', () => {
    expect(kinds(evs('Delivered', 'Duties due', 'Signature required'))).toEqual([]);
  });
  it('a stale event older than the 10 most recent is ignored', () => {
    const texts = ['Departed facility', ...Array.from({ length: 9 }, (_, i) => `Scan ${i}`), 'Duties payable'];
    expect(texts).toHaveLength(11);
    expect(kinds(evs(...texts))).toEqual([]);
    expect(kinds(evs(...texts.slice(0, 10), 'Duties payable').slice(0, 10))).toEqual([]);
    expect(kinds(evs('Duties payable', ...Array.from({ length: 9 }, (_, i) => `Scan ${i}`)))).toEqual(['pay_duties']);
  });
  it('never raises anything once the package is delivered', () => {
    expect(kinds(evs('Signature required', 'Duties due'), 'delivered')).toEqual([]);
    expect(kinds(evs('Delivery attempted'), 'delivered')).toEqual([]);
  });
});

const negatives: string[] = [
  'Customs clearance completed',
  'Duties paid by sender (DDP)',
  'Delivered, signed by J. SMITH',
  'Delivered to front door',
  'Signature not required',
  'No signature required for this delivery',
  'Delivered without signature',
  'Shipment released from customs',
  'Cleared customs and sent for delivery',
  'Import duties and taxes prepaid by the sender',
  'Delivered duty paid (DDP) shipment',
  'Payment received - thank you',
  'Departed from sorting facility',
  'Arrived at local delivery depot',
  'Shipment picked up from sender',
  'Out for delivery',
  'Label created, awaiting package from shipper',
  'Processed at origin facility, no delays reported',
  'Sign up for delivery alerts and never miss a parcel',
  'Download our app to track all your parcels in one place',
  'Get free delivery on your next order, pay later with our card',
  'Find a pickup point near you for your next order',
  'Your address was verified and confirmed',
  'There were no issues with the address',
  'Tax invoice generated for the shipment',
  'Customs documents transmitted electronically',
  'Customs status updated',
  'Shipment arrived at customs facility',
  'Package left the facility on a delivery truck headed for your city',
  'Delivery is expected to be delivered by 8 PM',
  'The parcel will be delivered tomorrow',
  'Customer service is available 24 hours a day',
  'Hold your phone ready - we will text you when we are close',
  'Shipping fees were included in your order total',
];

describe('detectActions: negatives and false-positive guards', () => {
  it('has at least 20 negative samples', () => expect(negatives.length).toBeGreaterThanOrEqual(20));

  it.each(negatives)('%s -> nothing', (text) => {
    expect(kinds(evs(text))).toEqual([]);
  });

  it('handles empty and odd input safely', () => {
    expect(detectActions([], 'unknown')).toEqual([]);
    expect(detectActions([{ at: '2026-01-01T00:00:00Z', text: '' }], 'in_transit')).toEqual([]);
    expect(detectActions(evs('x'.repeat(5000)), 'in_transit')).toEqual([]);
  });

  it('does not treat a weather delay as an action when in transit', () => {
    expect(kinds(evs('Delayed due to weather'), 'in_transit')).toEqual([]);
  });
});

describe('detectActions: customs release vs payment (review G)', () => {
  it.each([
    'Awaiting payment before customs release',
    'Payment required before customs release',
    'Duties due - pending clearance',
    'Awaiting payment; release from customs pending',
  ])('keeps pay_duties raised: %s', (t) => {
    expect(kinds(evs(t))).toContain('pay_duties');
  });

  it('a pending-clearance event after the payment request does not erase it', () => {
    expect(kinds(evs('Pending customs clearance', 'Awaiting payment before customs release'))).toContain('pay_duties');
  });

  it('affirmative import clearance still resolves it', () => {
    expect(kinds(evs('Customs clearance completed', 'Awaiting payment before customs release'))).toEqual([]);
    expect(kinds(evs('Released from customs', 'Duties due before delivery'))).toEqual([]);
  });

  it.each(['Export clearance completed', 'Cleared customs at origin', 'Customs clearance completed in country of origin'])(
    'export-side clearance does not resolve an import duty: %s',
    (t) => {
      expect(kinds(evs(t, 'Import duties due before delivery'))).toContain('pay_duties');
    },
  );

  it('explicit import clearance resolves even if another country is mentioned', () => {
    expect(kinds(evs('Import clearance completed (shipped from origin hub)', 'Import duties due before delivery'))).toEqual([]);
  });

  it.each(['No payment required', 'Payment not required', 'Duties waived', 'No duties due', 'Nothing to pay'])(
    'explicit "%s" cancels an existing pay_duties',
    (t) => {
      expect(kinds(evs(t, 'Customs duties payable by the recipient'))).toEqual([]);
    },
  );

  it('"no payment received" does NOT cancel it', () => {
    expect(kinds(evs('No payment received yet', 'Customs duties payable by the recipient'))).toContain('pay_duties');
  });
});

describe('detectActions: structured hints', () => {
  it('raises hinted kinds the wording missed, with the carrier link', () => {
    const a = detectActions(evs('Zustellversuch erfolglos'), 'exception', { url: 'https://x.test/t', hints: ['delivery_attempted'] });
    expect(a.map((x) => x.kind)).toEqual(['delivery_attempted']);
    expect(a[0]!.url).toBe('https://x.test/t');
  });
});
