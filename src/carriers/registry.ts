import { postalCountry } from './detect';
import type { CarrierId } from './types';
import { CARRIER_IDS } from './types';

export type CarrierInfo = {
  id: CarrierId;
  name: string;
  /** false => the link is a plain web search, and is labelled honestly as such. */
  official: boolean;
  trackingUrl: (number: string) => string;
};

const enc = encodeURIComponent;
/** Replace lone surrogates (which make encodeURIComponent throw) with U+FFFD. */
const wellFormed = (n: string) =>
  n.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
const search = (n: string) => `https://www.google.com/search?q=${enc(wellFormed(n))}+tracking`;

export const SEARCH_LINK_TEXT = 'Search Google (shares this number with Google)';

export const CARRIERS: Record<CarrierId, CarrierInfo> = {
  ups: { id: 'ups', name: 'UPS', official: true, trackingUrl: (n) => `https://www.ups.com/track?tracknum=${enc(n)}` },
  fedex: { id: 'fedex', name: 'FedEx', official: true, trackingUrl: (n) => `https://www.fedex.com/fedextrack/?trknbr=${enc(n)}` },
  usps: { id: 'usps', name: 'USPS', official: true, trackingUrl: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${enc(n)}` },
  dhl: {
    id: 'dhl',
    name: 'DHL',
    official: true,
    trackingUrl: (n) => `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${enc(n)}`,
  },
  amazon: { id: 'amazon', name: 'Amazon Logistics', official: true, trackingUrl: (n) => `https://track.amazon.com/tracking/${enc(n)}` },
  ontrac: { id: 'ontrac', name: 'OnTrac', official: true, trackingUrl: (n) => `https://www.ontrac.com/tracking/?number=${enc(n)}` },
  evri: { id: 'evri', name: 'Evri', official: true, trackingUrl: (n) => `https://www.evri.com/track/parcel/${enc(n)}` },
  royalmail: {
    id: 'royalmail',
    name: 'Royal Mail',
    official: true,
    trackingUrl: (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${enc(n)}`,
  },
  canadapost: {
    id: 'canadapost',
    name: 'Canada Post',
    official: true,
    trackingUrl: (n) => `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${enc(n)}`,
  },
  chinapost: { id: 'chinapost', name: 'China Post', official: false, trackingUrl: search },
  postal: { id: 'postal', name: 'Other postal service', official: false, trackingUrl: search },
  unknown: { id: 'unknown', name: 'Unknown / other', official: false, trackingUrl: search },
};

/** Registry lookup that tolerates ids stored by a newer/older version of the app. */
export function getCarrier(id: string): CarrierInfo {
  // hasOwn, so ids like "constructor" or "__proto__" fall back to unknown.
  return typeof id === 'string' && Object.hasOwn(CARRIERS, id) ? CARRIERS[id as CarrierId] : CARRIERS.unknown;
}

/** Options for the carrier <select>, in a friendly order. */
export const CARRIER_OPTIONS: CarrierInfo[] = CARRIER_IDS.map((id) => CARRIERS[id]);

/** Text for the carrier chip, e.g. "UPS" or "Other postal service (DE)". */
export function carrierLabel(id: string, number: string): string {
  const info = getCarrier(id);
  const country = info.id === 'postal' ? postalCountry(number) : undefined;
  return country ? `${info.name} (${country})` : info.name;
}

export function trackingLink(id: string, number: string): { url: string; text: string; official: boolean } {
  const info = getCarrier(id);
  try {
    return {
      url: info.trackingUrl(number),
      text: info.official ? 'Open official tracking page' : SEARCH_LINK_TEXT,
      official: info.official,
    };
  } catch {
    // e.g. a malformed saved number: one bad row must never break the page.
    return { url: search(number), text: SEARCH_LINK_TEXT, official: false };
  }
}
