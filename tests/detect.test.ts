import { describe, expect, it } from 'vitest';
import {
  bestCarrier,
  detectCarriers,
  fedexCheckDigit,
  ISO_COUNTRIES,
  isAmbiguous,
  normalizeNumber,
  parseS10,
  postalCountry,
  s10CheckDigit,
  upsCheckDigit,
} from '../src/carriers/detect';

// All numbers below are synthetic.
const UPS_OK = '1Z999AA10123456784';
const UPS_BAD = '1Z999AA10123456785';
const FEDEX_OK = '123456789012';
const FEDEX_BAD = '123456789013';
const S10 = (country: string) => `EE123456785${country}`;

const top = (input: string) => detectCarriers(input).candidates[0];
const ids = (input: string) => detectCarriers(input).candidates.map((c) => c.carrier);

describe('normalizeNumber', () => {
  it('trims, strips spaces/dashes/zero-width chars and uppercases', () => {
    expect(normalizeNumber('  1z 999-aa1​0123 456–784﻿ ')).toBe(UPS_OK);
  });
  it('is idempotent', () => {
    expect(normalizeNumber(normalizeNumber(' ab-12 '))).toBe('AB12');
  });
});

describe('check digit helpers', () => {
  it('ups', () => expect(upsCheckDigit('999AA1012345678')).toBe(4));
  it('fedex', () => expect(fedexCheckDigit('12345678901')).toBe(2));
  it('s10, including the 0 and 5 special cases', () => {
    expect(s10CheckDigit('12345678')).toBe(5);
    expect(s10CheckDigit('00000008')).toBe(0); // 11 - 1 = 10 -> 0
    expect(s10CheckDigit('00000000')).toBe(5); // 11 - 0 = 11 -> 5
  });
});

describe('UPS', () => {
  it('valid checksum => high', () => {
    expect(top(UPS_OK)).toMatchObject({ carrier: 'ups', confidence: 'high' });
  });
  it('invalid checksum => low', () => {
    expect(top(UPS_BAD)).toMatchObject({ carrier: 'ups', confidence: 'low' });
  });
  it('is detected through messy input', () => {
    expect(top('1z 999 aa1 0123 456 784')).toMatchObject({ carrier: 'ups', confidence: 'high' });
  });
  it('wrong length is not UPS', () => {
    expect(ids('1Z999AA1012345678')).not.toContain('ups');
  });
});

describe('FedEx', () => {
  it('12 digits with valid check digit => high, with DHL as a weaker alternative', () => {
    const d = detectCarriers(FEDEX_OK);
    expect(d.candidates[0]).toMatchObject({ carrier: 'fedex', confidence: 'high' });
    expect(d.candidates.map((c) => c.carrier)).toContain('dhl');
  });
  it('12 digits with bad check digit => medium', () => {
    expect(top(FEDEX_BAD)).toMatchObject({ carrier: 'fedex', confidence: 'medium' });
  });
  it('15 digits => medium', () => {
    expect(top('123456789012345')).toMatchObject({ carrier: 'fedex', confidence: 'medium' });
  });
  it('bare 20 digits => low, unless a documented prefix (96) matches', () => {
    expect(top('12345678901234567890')).toMatchObject({ carrier: 'fedex', confidence: 'low' });
    expect(top('96345678901234567890')).toMatchObject({ carrier: 'fedex', confidence: 'medium' });
  });
  it('22 digits starting 96 is FedEx Ground', () => {
    expect(top('9612345678901234567890')).toMatchObject({ carrier: 'fedex' });
  });
});

describe('USPS', () => {
  it('22 digits starting 94 => usps high, fedex only as a weak alternative', () => {
    const d = detectCarriers('9400000000000000000000');
    expect(d.candidates[0]).toMatchObject({ carrier: 'usps', confidence: 'high' });
    expect(d.candidates.find((c) => c.carrier === 'fedex')?.confidence).toBe('low');
  });
  it('22 digits starting 92 is ambiguous: USPS and FedEx both offered', () => {
    expect(ids('9200000000000000000000').sort()).toEqual(['fedex', 'usps']);
  });
  it('20 digits starting 93 => usps medium (and fedex)', () => {
    const d = detectCarriers('93000000000000000000');
    expect(d.candidates[0]).toMatchObject({ carrier: 'usps', confidence: 'medium' });
    expect(ids('93000000000000000000')).toContain('fedex');
  });
  it('420 + ZIP prefix, with 5 and 9 digit ZIPs, is stripped to the tracking part', () => {
    const tracking = '9400000000000000000000';
    for (const zip of ['12345', '123456789']) {
      const d = detectCarriers('420' + zip + tracking);
      expect(d.normalized).toBe(tracking);
      expect(d.candidates[0]).toMatchObject({ carrier: 'usps', confidence: 'high' });
    }
    expect(detectCarriers('420 12345 ' + '9400 0000 0000 0000 0000 00').normalized).toBe(tracking);
    expect(normalizeNumber('42012345' + '93000000000000000000')).toBe('93000000000000000000'); // 20-digit tail
  });
  it('does not strip a 420 that is not a routing prefix', () => {
    expect(normalizeNumber('4201234500')).toBe('4201234500');
    expect(normalizeNumber('420' + '12345' + '8800000000000000000000')).toContain('420');
  });
  it('20 / 22 digit numbers where USPS and FedEx tie are flagged as ambiguous', () => {
    expect(isAmbiguous(detectCarriers('9200000000000000000000'))).toBe(true);
    expect(ids('9200000000000000000000')).toEqual(['usps', 'fedex']); // both kept, none dropped
    expect(isAmbiguous(detectCarriers('9400000000000000000000'))).toBe(false);
    expect(isAmbiguous(detectCarriers('93000000000000000000'))).toBe(false); // fedex is only low now
    expect(isAmbiguous(detectCarriers('nope'))).toBe(false);
  });
  it('S10 ending US => usps high', () => {
    expect(top(S10('US'))).toMatchObject({ carrier: 'usps', confidence: 'high', country: 'US' });
  });
});

describe('DHL', () => {
  it('10 digit Express => medium; bare 11 digits => low', () => {
    expect(top('1234567890')).toMatchObject({ carrier: 'dhl', confidence: 'medium' });
    expect(top('12345678901')).toMatchObject({ carrier: 'dhl', confidence: 'low' });
  });
  it('14-digit all-numeric UK eCommerce form => low', () => {
    expect(top('12345678901234')).toMatchObject({ carrier: 'dhl', confidence: 'low' });
  });
  it('JJD, JVGL => high; GM => medium', () => {
    expect(top('JJD000000000012')).toMatchObject({ carrier: 'dhl', confidence: 'high' });
    expect(top('JVGL0000000000000000')).toMatchObject({ carrier: 'dhl', confidence: 'high' });
    expect(top('GM0000000000000000')).toMatchObject({ carrier: 'dhl', confidence: 'medium' });
  });
});

describe('Amazon', () => {
  it.each(['TBA', 'TBC', 'TBM'])('%s + 12 digits => high', (p) => {
    expect(top(`${p}000000000123`)).toMatchObject({ carrier: 'amazon', confidence: 'high' });
  });
  it('lowercase input works', () => {
    expect(top('tba000000000123')).toMatchObject({ carrier: 'amazon' });
  });
  it('TBX is not Amazon', () => {
    expect(ids('TBX000000000123')).toEqual([]);
  });
});

describe('OnTrac', () => {
  it('C/D + 14 digits => high', () => {
    expect(top('C00000000000001')).toMatchObject({ carrier: 'ontrac', confidence: 'high' });
    expect(top('D00000000000001')).toMatchObject({ carrier: 'ontrac', confidence: 'high' });
  });
  it('1LS legacy LaserShip => medium', () => {
    expect(top('1LS000000000123')).toMatchObject({ carrier: 'ontrac', confidence: 'medium' });
  });
  it.each(['LS00000123', 'LX00000123', 'BN00000123'])('%s => medium', (n) => {
    expect(top(n)).toMatchObject({ carrier: 'ontrac', confidence: 'medium' });
  });
  it('LS with too few digits is not OnTrac', () => {
    expect(ids('LS1234')).toEqual([]);
  });
});

describe('Evri', () => {
  it('H + 15 digits is a weak match', () => {
    expect(top('H000000000000001')).toMatchObject({ carrier: 'evri', confidence: 'low' });
  });
  it('H + mixed alphanumerics is medium', () => {
    expect(top('H01AB00123456789')).toMatchObject({ carrier: 'evri', confidence: 'medium' });
  });
  it('bare 16 digits is a weak match', () => {
    expect(top('1234567890123456')).toMatchObject({ carrier: 'evri', confidence: 'low' });
  });
  it('wrong length is not Evri', () => {
    expect(ids('H0000000000000')).toEqual([]);
  });
});

describe('S10 postal numbers', () => {
  it.each([
    ['US', 'usps'],
    ['GB', 'royalmail'],
    ['CA', 'canadapost'],
    ['CN', 'chinapost'],
    ['DE', 'postal'],
    ['JP', 'postal'],
  ])('country %s => %s', (country, carrier) => {
    expect(top(S10(country))).toMatchObject({ carrier, confidence: 'high', country });
  });
  it('invalid check digit => low but still mapped by country', () => {
    expect(top('EE123456786GB')).toMatchObject({ carrier: 'royalmail', confidence: 'low' });
  });
  it('accepts check digit 0 and 5 special cases', () => {
    expect(top('EE000000080US')).toMatchObject({ confidence: 'high' });
    expect(top('EE000000005US')).toMatchObject({ confidence: 'high' });
  });
  it('a suffix that is not an ISO country code is not S10', () => {
    expect(ids('EE123456785ZZ')).toEqual([]);
    expect(ids('EE123456785XX')).toEqual([]);
    expect(postalCountry('EE123456785ZZ')).toBeUndefined();
    expect(parseS10('EE123456785ZZ')).toBeNull();
  });
  it('knows all 249 ISO country codes', () => {
    expect(ISO_COUNTRIES.size).toBe(249);
  });
  it('rejects reserved service-indicator first letters (set is injectable)', () => {
    expect(parseS10('QE123456785DE', new Set(['Q']))).toBeNull();
    expect(parseS10('QE123456785DE')).not.toBeNull();
  });
  it('the mapped national post is described as a likely match', () => {
    expect(top(S10('GB'))!.reason).toMatch(/likely/);
  });
  it('postalCountry reads the last two letters', () => {
    expect(postalCountry('ee123456785de')).toBe('DE');
    expect(postalCountry('123456789012')).toBeUndefined();
  });
});

describe('general behaviour', () => {
  it('returns normalized number and no candidates for junk', () => {
    expect(detectCarriers(' hello-world ')).toEqual({ normalized: 'HELLOWORLD', candidates: [] });
    expect(detectCarriers('')).toEqual({ normalized: '', candidates: [] });
    expect(bestCarrier(detectCarriers('nope'))).toBe('unknown');
  });
  it('candidates are sorted best first and unique per carrier', () => {
    const rank = { high: 0, medium: 1, low: 2 } as const;
    for (const n of [FEDEX_OK, '9200000000000000000000', '93000000000000000000', UPS_BAD]) {
      const c = detectCarriers(n).candidates;
      expect(c.map((x) => rank[x.confidence])).toEqual([...c.map((x) => rank[x.confidence])].sort());
      expect(new Set(c.map((x) => x.carrier)).size).toBe(c.length);
    }
  });
  it('every candidate carries a human-readable reason', () => {
    for (const c of detectCarriers(FEDEX_OK).candidates) expect(c.reason.length).toBeGreaterThan(5);
  });
});
