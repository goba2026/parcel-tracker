import type { Candidate, CarrierId, Confidence, Detection } from './types';

/**
 * Trim, drop spaces / dashes / invisible characters, uppercase, and remove a
 * USPS "420 + ZIP" routing prefix. Covers regular and non-breaking spaces,
 * hyphens, en/em dashes, zero-width spaces/joiners, word joiner, BOM and soft hyphen.
 */
export function normalizeNumber(input: string): string {
  const n = input.replace(/[\s\-‐-―−­​-‍⁠﻿]/g, '').toUpperCase();
  return stripUspsRouting(n);
}

/**
 * A USPS barcode can carry a "420" + ZIP (5 or 9 digits) routing prefix in front
 * of the 20-22 digit tracking number. Only the short tracking part is stored,
 * compared and linked.
 */
export function stripUspsRouting(n: string): string {
  const m = /^420(?:\d{5}|\d{9})(9[2-5]\d{18,20})$/.exec(n);
  return m ? m[1]! : n;
}

/** UPS check digit for the 15 characters after "1Z". Letters map A=2 … I=0, J=1 … */
export function upsCheckDigit(data: string): number {
  let sum = 0;
  [...data].forEach((ch, i) => {
    const v = /\d/.test(ch) ? Number(ch) : (ch.charCodeAt(0) - 63) % 10;
    sum += i % 2 === 0 ? v : v * 2; // even positions (2nd, 4th …) count double
  });
  const r = sum % 10;
  return r === 0 ? 0 : 10 - r;
}

/** FedEx Express 12-digit check digit (weights 3,1,7 repeating; mod 11 then mod 10). */
export function fedexCheckDigit(first11: string): number {
  const weights = [3, 1, 7, 3, 1, 7, 3, 1, 7, 3, 1];
  const sum = [...first11].reduce((acc, d, i) => acc + Number(d) * weights[i]!, 0);
  return (sum % 11) % 10;
}

/** S10 (international postal) check digit for the 8 serial digits. */
export function s10CheckDigit(serial8: string): number {
  const weights = [8, 6, 4, 2, 3, 5, 9, 7];
  const sum = [...serial8].reduce((acc, d, i) => acc + Number(d) * weights[i]!, 0);
  const c = 11 - (sum % 11);
  return c === 10 ? 0 : c === 11 ? 5 : c;
}

const S10_COUNTRY_CARRIER: Record<string, CarrierId> = {
  US: 'usps',
  GB: 'royalmail',
  CA: 'canadapost',
  CN: 'chinapost',
};

/** All ISO 3166-1 alpha-2 country codes. */
export const ISO_COUNTRIES: ReadonlySet<string> = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ ' +
    'BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
    'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
    'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY ' +
    'HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
    'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY ' +
    'MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
    'NA NC NE NF NG NI NL NO NP NR NU NZ OM ' +
    'PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
    'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' +
    'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
    'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
  ).split(' '),
);

/**
 * First letters of the S10 service indicator that must not be treated as S10.
 * Left empty on purpose: the UPU list could not be verified while writing this,
 * and guessing would reject real numbers. Fill in from the UPU S10 specification.
 */
export const S10_RESERVED_FIRST: ReadonlySet<string> = new Set<string>();

/** Parse a normalized S10 number. Null if the shape, country code or indicator is not valid. */
export function parseS10(
  n: string,
  reserved: ReadonlySet<string> = S10_RESERVED_FIRST,
): { serial: string; check: string; country: string } | null {
  const m = /^([A-Z])[A-Z](\d{8})(\d)([A-Z]{2})$/.exec(n);
  if (!m || reserved.has(m[1]!) || !ISO_COUNTRIES.has(m[4]!)) return null;
  return { serial: m[2]!, check: m[3]!, country: m[4]! };
}

const cand = (
  carrier: CarrierId,
  confidence: Confidence,
  reason: string,
  country?: string,
): Candidate => (country ? { carrier, confidence, reason, country } : { carrier, confidence, reason });

type Rule = (n: string) => Candidate[];

// Rules run in this order; ties in confidence keep this order.
const rules: Rule[] = [
  // UPS: 1Z + 16 alphanumerics, the last being a check digit.
  (n) => {
    if (!/^1Z[0-9A-Z]{16}$/.test(n)) return [];
    const ok = String(upsCheckDigit(n.slice(2, 17))) === n[17];
    return [
      ok
        ? cand('ups', 'high', 'UPS 1Z number with a valid check digit')
        : cand('ups', 'low', 'Looks like a UPS 1Z number, but the check digit is wrong (typo?)'),
    ];
  },

  // S10 international postal: 2 letters + 8 digits + check digit + ISO country code.
  // The national post is inferred from the country only, so it is "likely", never certain.
  (n) => {
    const p = parseS10(n);
    if (!p) return [];
    const carrier = S10_COUNTRY_CARRIER[p.country] ?? 'postal';
    const ok = String(s10CheckDigit(p.serial)) === p.check;
    return [
      ok
        ? cand(carrier, 'high', `International postal (S10) number from ${p.country}, check digit OK; the carrier is a likely match, not certain`, p.country)
        : cand(carrier, 'low', `Looks like a postal (S10) number from ${p.country}, but the check digit is wrong; the carrier is only a likely match`, p.country),
    ];
  },

  // USPS (any 420 + ZIP routing prefix was already removed by normalizeNumber)
  (n) => {
    if (!/^9[2-5]\d{18,20}$/.test(n)) return [];
    // 93/94/95 are USPS. 92 is shared with FedEx SmartPost, so less certain.
    const sure = n.length === 22 && !n.startsWith('92');
    return [cand('usps', sure ? 'high' : 'medium', `${n.length}-digit number starting ${n.slice(0, 2)}, typical of USPS`)];
  },

  // FedEx
  (n) => {
    if (/^\d{12}$/.test(n)) {
      const ok = String(fedexCheckDigit(n.slice(0, 11))) === n[11];
      return [
        ok
          ? cand('fedex', 'high', 'FedEx 12-digit number with a valid check digit')
          : cand('fedex', 'medium', 'FedEx-style 12-digit number (check digit did not match)'),
      ];
    }
    if (/^\d{15}$/.test(n)) return [cand('fedex', 'medium', '15-digit number, typical of FedEx Ground')];
    if (/^\d{20}$/.test(n)) {
      if (n.startsWith('96')) return [cand('fedex', 'medium', '20-digit number starting 96, a FedEx Ground prefix')];
      return [cand('fedex', 'low', '20-digit number; FedEx sometimes uses these, but it is a weak match')];
    }
    if (/^\d{22}$/.test(n)) {
      if (n.startsWith('96')) return [cand('fedex', 'medium', '22-digit number starting 96, typical of FedEx Ground')];
      if (n.startsWith('92')) return [cand('fedex', 'medium', '22-digit number starting 92, also used by FedEx SmartPost')];
      if (/^9[345]/.test(n)) return [cand('fedex', 'low', '22-digit number; FedEx SmartPost sometimes uses these')];
      return [cand('fedex', 'low', '22-digit number; could be FedEx Ground')];
    }
    return [];
  },

  // DHL
  (n) => {
    const out: Candidate[] = [];
    if (/^\d{10}$/.test(n)) out.push(cand('dhl', 'medium', '10-digit number, typical of DHL Express'));
    else if (/^\d{11}$/.test(n)) out.push(cand('dhl', 'low', '11 digits is sometimes DHL, but this is a weak match'));
    else if (/^\d{12}$/.test(n)) out.push(cand('dhl', 'low', '12 digits is also seen on some DHL shipments'));
    else if (/^\d{14}$/.test(n)) out.push(cand('dhl', 'low', '14 digits is the format of some DHL eCommerce UK parcels, a weak match'));
    if (/^JJD\d{9,24}$/.test(n)) out.push(cand('dhl', 'high', 'Starts with JJD, used by DHL'));
    if (/^JVGL\d{10,20}$/.test(n)) out.push(cand('dhl', 'high', 'Starts with JVGL, used by DHL eCommerce'));
    if (/^GM\d{12,22}$/.test(n)) out.push(cand('dhl', 'medium', 'Starts with GM, used by DHL eCommerce'));
    return out;
  },

  // Amazon Logistics
  (n) =>
    /^TB[CMA]\d{12}$/.test(n) ? [cand('amazon', 'high', 'Amazon Logistics number (TBA / TBC / TBM)')] : [],

  // OnTrac (and LaserShip, now part of OnTrac)
  (n) => {
    if (/^[CD]\d{14}$/.test(n)) return [cand('ontrac', 'high', `OnTrac number (${n[0]} + 14 digits)`)];
    if (/^1LS\d{8,15}$/.test(n)) return [cand('ontrac', 'medium', 'Starts with 1LS, an older LaserShip format (now OnTrac)')];
    if (/^(?:LS|LX|BN)\d{8,12}$/.test(n)) return [cand('ontrac', 'medium', `Starts with ${n.slice(0, 2)}, a LaserShip / OnTrac format`)];
    return [];
  },

  // Evri (formerly Hermes UK): 16 characters starting with H, or 16 digits. Ambiguous on its own.
  (n) => {
    if (/^\d{16}$/.test(n)) return [cand('evri', 'low', '16 digits; some Evri parcels look like this, but it is a weak match')];
    if (!/^H[0-9A-Z]{15}$/.test(n)) return [];
    const mixed = /[A-Z]/.test(n.slice(1)) && /\d/.test(n.slice(1));
    return [
      mixed
        ? cand('evri', 'medium', '16 characters starting with H, a common Evri format')
        : cand('evri', 'low', '16 characters starting with H; could be Evri but this is a weak match'),
    ];
  },
];

const RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };

export function detectCarriers(input: string): Detection {
  const normalized = normalizeNumber(input);
  const best = new Map<string, Candidate>();
  for (const rule of rules) {
    for (const c of rule(normalized)) {
      const prev = best.get(c.carrier);
      if (!prev || RANK[c.confidence] < RANK[prev.confidence]) best.set(c.carrier, c);
    }
  }
  // Array.prototype.sort is stable, so equal confidences keep rule order.
  const candidates = [...best.values()].sort((a, b) => RANK[a.confidence] - RANK[b.confidence]);
  return { normalized, candidates };
}

/** Best guess, or 'unknown' when nothing matched. */
export function bestCarrier(d: Detection): CarrierId {
  return d.candidates[0]?.carrier ?? 'unknown';
}

/**
 * True when the two best candidates are different carriers with the same
 * confidence, so the app should ask the user to pick instead of guessing.
 */
export function isAmbiguous(d: Detection): boolean {
  const [a, b] = d.candidates;
  return !!a && !!b && RANK[a.confidence] === RANK[b.confidence];
}

/** Origin country of an S10 number (last two letters), if it is a valid one. */
export function postalCountry(number: string): string | undefined {
  return parseS10(normalizeNumber(number))?.country;
}
