import { describe, expect, it } from 'vitest';
import { CARRIERS, carrierLabel, getCarrier, trackingLink } from '../src/carriers/registry';
import { CARRIER_IDS } from '../src/carriers/types';

const N = 'ABC123'; // synthetic

describe('tracking URLs', () => {
  it.each([
    ['ups', `https://www.ups.com/track?tracknum=${N}`],
    ['fedex', `https://www.fedex.com/fedextrack/?trknbr=${N}`],
    ['usps', `https://tools.usps.com/go/TrackConfirmAction?tLabels=${N}`],
    ['dhl', `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${N}`],
    ['amazon', `https://track.amazon.com/tracking/${N}`],
    ['ontrac', `https://www.ontrac.com/tracking/?number=${N}`],
    ['evri', `https://www.evri.com/track/parcel/${N}`],
    ['royalmail', `https://www.royalmail.com/track-your-item#/tracking-results/${N}`],
    ['canadapost', `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${N}`],
  ] as const)('%s', (id, url) => {
    expect(CARRIERS[id].trackingUrl(N)).toBe(url);
    expect(trackingLink(id, N)).toEqual({ url, text: 'Open official tracking page', official: true });
  });

  it('web-search fallback is honestly labelled', () => {
    for (const id of ['chinapost', 'postal', 'unknown']) {
      expect(trackingLink(id, N)).toEqual({
        url: `https://www.google.com/search?q=${N}+tracking`,
        text: 'Search Google (shares this number with Google)',
        official: false,
      });
    }
  });

  it('never throws on a malformed number: falls back to the search link', () => {
    const bad = 'AB\uD800CD'; // lone surrogate: encodeURIComponent would throw
    for (const id of ['ups', 'dhl', 'unknown']) {
      const link = trackingLink(id, bad);
      expect(link.official).toBe(false);
      expect(link.text).toBe('Search Google (shares this number with Google)');
      expect(link.url).toMatch(/^https:\/\/www\.google\.com\/search\?q=AB%EF%BF%BDCD\+tracking$/);
    }
  });

  it('URL-encodes the number', () => {
    const nasty = 'A B&C=D#E/F?G';
    for (const id of CARRIER_IDS) {
      const url = CARRIERS[id].trackingUrl(nasty);
      expect(url).toContain(encodeURIComponent(nasty));
      expect(url).not.toContain(' ');
    }
  });
});

describe('registry helpers', () => {
  it('has an entry for every carrier id', () => {
    for (const id of CARRIER_IDS) expect(CARRIERS[id].id).toBe(id);
  });
  it('unknown ids fall back to unknown', () => {
    expect(getCarrier('martian-post').id).toBe('unknown');
  });
  it('inherited object keys are not carriers', () => {
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(getCarrier(id).id).toBe('unknown');
      expect(carrierLabel(id, 'ABC')).toBe('Unknown / other');
      expect(() => trackingLink(id, 'ABC')).not.toThrow();
    }
  });
  it('labels postal carriers with their origin country', () => {
    expect(carrierLabel('postal', 'EE123456785DE')).toBe('Other postal service (DE)');
    expect(carrierLabel('ups', '1Z999AA10123456784')).toBe('UPS');
  });
});
