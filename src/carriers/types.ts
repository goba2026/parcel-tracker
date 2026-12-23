export const CARRIER_IDS = [
  'ups',
  'fedex',
  'usps',
  'dhl',
  'amazon',
  'ontrac',
  'evri',
  'royalmail',
  'canadapost',
  'chinapost',
  'postal', // any other national post (origin country comes from the S10 number)
  'unknown',
] as const;

export type CarrierId = (typeof CARRIER_IDS)[number];

export type Confidence = 'high' | 'medium' | 'low';

export type Candidate = {
  carrier: CarrierId;
  confidence: Confidence;
  /** Plain-English explanation, safe to show to the user. */
  reason: string;
  /** Two-letter origin country, only for S10 postal numbers. */
  country?: string;
};

export type Detection = {
  /** The number after trimming, stripping separators and uppercasing. */
  normalized: string;
  /** Best guess first. Empty when nothing matches. */
  candidates: Candidate[];
};
