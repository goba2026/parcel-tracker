import { describe, expect, it } from 'vitest';
import { extractTrackingNumber, extractTrackingNumbers } from '../src/carriers/extract';

describe('extractTrackingNumbers', () => {
  const ups = '1Z999AA10123456784';
  const usps = '9400100000000000000000';
  const amazon = 'TBA000000000123';
  const fedex = '123456789012';
  const dhl = '1234567890';
  const mixed = [ups, usps, fedex, '123456789012345', amazon, dhl];

  it.each(['\n', ', ', ' '])('finds mixed carriers separated by %j', (separator) => {
    expect(extractTrackingNumbers(mixed.join(separator))).toEqual(mixed);
  });

  it('keeps adjacent numbers even when their concatenation matches another carrier', () => {
    expect(extractTrackingNumbers(`${dhl} ${fedex}`)).toEqual([dhl, fedex]);
    expect(extractTrackingNumbers(`${fedex} 987654321098`)).toEqual([fedex, '987654321098']);
    expect(extractTrackingNumbers('JJD 123456789 987654321012')).toEqual(['JJD123456789', '987654321012']);
  });

  it('prefers three typical 12-digit IDs to a 20-digit and a 16-digit match', () => {
    expect(extractTrackingNumbers('1234 5678 9012 9876 5432 1098 1111 2222 3335'))
      .toEqual([fedex, '987654321098', '111122223335']);
  });

  it('prefers two typical 15-digit IDs to three shorter matches', () => {
    expect(extractTrackingNumbers('12345 67890 12345 98765 43210 98765'))
      .toEqual(['123456789012345', '987654321098765']);
  });

  it('keeps distinct IDs on either side of a leftover group', () => {
    expect(extractTrackingNumbers('1234 5678 9012 7 9876 5432 1098')).toEqual([fedex, '987654321098']);
  });

  it('skips oversized runs without manufacturing a number at the 40-group cutoff', () => {
    expect(extractTrackingNumbers('1234 '.repeat(41) + `, ${ups}`)).toEqual([ups]);
  });

  it('splits adjacent spaced IDs only at group boundaries, using every digit', () => {
    expect(extractTrackingNumbers('1234 5678 9012 9876 5432 1098')).toEqual([fedex, '987654321098']);
    expect(extractTrackingNumbers('123456 789012 987654 321098 111122 223333'))
      .toEqual([fedex, '987654321098', '111122223333']);
    expect(extractTrackingNumbers('1234 5678 9012 3')).toEqual([]);
    expect(extractTrackingNumbers('1 1234 5678 9012')).toEqual([]);
    expect(extractTrackingNumbers('1234 5678 3 9012')).toEqual([]);
  });

  it('prefers a whole spaced ID over a possible split', () => {
    expect(extractTrackingNumbers('9400 1000 0000 0000 0000 00, 1Z 999 AA1 0123 456 784')).toEqual([usps, ups]);
    expect(extractTrackingNumbers('9400 1000 00 0000 0000 0000')).toEqual([usps]);
  });

  it('does not consume a following number when a spaced UPS candidate fails', () => {
    expect(extractTrackingNumbers(`1Z 999 AA ${fedex}`)).toEqual([fedex]);
  });

  it('keeps a split UPS prefix out of the preceding digit run', () => {
    expect(extractTrackingNumbers('1234 5678 9012 1 Z999 AA 101 234 567 84')).toEqual([fedex, ups]);
  });

  it('ignores a carrier-shaped order number before the actual tracking number', () => {
    expect(extractTrackingNumbers('Order #1234567890, tracking: 1Z999AA10123456784')).toEqual([ups]);
  });

  it.each([
    'Order number: 123456789012', 'Order 1234567890', 'Order ID 1234 5678 9012',
    'Order no. 9400 1000 0000 0000 0000 00', 'Confirmation: TBA 000000000123',
    'Invoice #1234567890', 'Ref: 123456789012', 'Reference number: 1234 5678 9012',
    'Phone: 1234 5678 9012', 'Tel. 1234567890', 'Call us at 123456789012',
    'Account #123456789012', 'PO 1234567890', 'PO-123456789012',
  ])('ignores labelled IDs: %s', (text) => expect(extractTrackingNumbers(text)).toEqual([]));

  it('finds numbers in a sentence in reading order, including spaced groups', () => {
    const text = `Track 1z 999 AA1 0123 456 784 and ${amazon}, or use 9400 1000 0000 0000 0000 00.`;
    expect(extractTrackingNumbers(text)).toEqual([ups, amazon, usps]);
    expect(extractTrackingNumber(text)).toBe(ups);
  });

  it.each([
    ['1Z 999 AA 101 234 567 84', ups],
    ['1Z 999 AA1 0123 456 784', ups],
    ['1z-999 a-a 101–234 567-84', ups],
    ['1 - Z 9 9 9 A A 1 0 1 2 3 4 5 6 7 8 4', ups],
    ['1Z 999 AA1 012 345 6784', ups],
    ['9400 1000 0000 0000 0000 00', usps],
    ['TBA 000000000123', amazon],
    ['JJD0099 9999 9999', 'JJD009999999999'],
    ['1234 5678 9012', fedex],
    ['ee123456785gb', 'EE123456785GB'],
    ['EE 123 456 785 GB', 'EE123456785GB'],
    ['LX123456785 CN', 'LX123456785CN'],
    ['RR 123 456 785 CN', 'RR123456785CN'],
  ])('returns one normalized number for %s', (text, number) => {
    expect(extractTrackingNumbers(text)).toEqual([number]);
  });

  it.each([
    ['420 12345 6789', usps],
    ['42012345', usps],
    ['420 12345-6789', usps],
    ['420123456789', `${usps}1234`],
    ['420 12345', `9400${usps}`],
    ['420 12345', `${usps}12345678`],
  ])('drops routing prefix %s before %s', (routing, number) => {
    expect(extractTrackingNumbers(`${routing} ${number}`)).toEqual([number]);
  });

  it('deduplicates after normalization, including routing prefixes', () => {
    expect(extractTrackingNumbers(`420 12345 9400 1000 0000 0000 0000 00, ${ups}, ${usps}, 1z-999aa10123456784`))
      .toEqual([usps, ups]);
  });

  it.each([
    '', 'Your order shipped in 2026', 'Order #12345678', 'ORD-123456789', 'Order ID: ABC123456789',
    'Order ID 123456789 is ready', 'ORDER-ABC123456',
    '1234567', '2024 2025 2026', 'Call me at 555 1234', '+1 (212) 555-0123', '212-555-0123', '212 555 0123', 'Phone: 2125550123',
  ])('ignores junk: %j', (text) => expect(extractTrackingNumbers(text)).toEqual([]));

  it('offers only one loose ID, and only when nothing is recognised', () => {
    expect(extractTrackingNumbers('Track abcd12345678 or XYZ000000123')).toEqual(['ABCD12345678']);
    expect(extractTrackingNumbers(`Track abcd12345678 or ${ups}. Call 212-555-0123`)).toEqual([ups]);
  });

  it('stops at the first 25 distinct numbers', () => {
    const numbers = Array.from({ length: 30 }, (_, i) => `TBA${String(i).padStart(12, '0')}`);
    expect(extractTrackingNumbers([numbers[0], ...numbers].join('\n'))).toEqual(numbers.slice(0, 25));
  });

  it('only searches the first 20,000 characters', () => {
    expect(extractTrackingNumbers(' '.repeat(20_000 - ups.length) + ups + ' ' + fedex)).toEqual([ups]);
  });

  it('handles a 1 MiB paste in under 500 ms and caps the result at 25', () => {
    const numbers = Array.from({ length: 25 }, (_, i) => String(100000000000 + i));
    const paste = numbers.join('\n').padEnd(1024 * 1024, ' 1234');
    const start = performance.now();
    const result = extractTrackingNumbers(paste);
    expect(performance.now() - start).toBeLessThan(500);
    expect(result).toEqual(numbers);
  });
});

describe('extractTrackingNumber', () => {
  it.each([
    ['1Z999AA10123456784', '1Z999AA10123456784'],
    ['  1z 999 aa1 0123 456 784  ', '1Z999AA10123456784'],
    ['9400 1000 0000 0000 0000 00', '9400100000000000000000'],
    ['9400-1000-0000-0000-0000-00', '9400100000000000000000'],
    ['TBA000000000123', 'TBA000000000123'],
    ['EE123456785GB', 'EE123456785GB'],
    ['Your parcel 1Z999AA10123456784 has shipped!', '1Z999AA10123456784'],
    ['Tracking number: TBA000000000123 (Amazon)', 'TBA000000000123'],
    ['Track it here -> 9400100000000000000000.', '9400100000000000000000'],
    ['Order #5512 shipped. Tracking: 9400 1000 0000 0000 0000 00 arriving Tuesday', '9400100000000000000000'],
    ['420 12345 9400 0000 0000 0000 0000 00', '9400000000000000000000'],
    ['https://example.test/track?num=1Z999AA10123456784', '1Z999AA10123456784'],
  ])('%j -> %s', (input, expected) => {
    expect(extractTrackingNumber(input)).toBe(expected);
  });

  it.each([
    [''],
    ['   '],
    ['hello'],
    ['Your order has shipped and is on the way'],
    ['Call me at 555 1234'],
    ['abc'],
    ['x'.repeat(100)],
  ])('%j -> null', (input) => {
    expect(extractTrackingNumber(input)).toBeNull();
  });

  it('does not mistake a few words and numbers for one number', () => {
    expect(extractTrackingNumber('Order 12 now')).toBeNull();
    expect(extractTrackingNumber('Go 1234 to 5678')).toBeNull();
  });

  it('copes with very long text', () => {
    expect(extractTrackingNumber('word '.repeat(5000) + ' 1Z999AA10123456784')).toBeNull(); // beyond the first 2000 chars
    expect(extractTrackingNumber('word '.repeat(50) + ' 1Z999AA10123456784')).toBe('1Z999AA10123456784');
  });
});
