import { detectCarriers, normalizeNumber, parseS10 } from './detect';

const MAX_NUMBERS = 25;
const MAX_GROUPS = 40;
const TYPICAL_LENGTHS = new Set([12, 15, 20, 22, 26]);
const PHONE = /^(?:1[ .-]?)?\d{3}[ .-]\d{3}[ .-]\d{4}$/;
const EXCLUDED_LABEL = /\b(?:order|ord|confirmation|invoice|ref|reference|account|p\.?o|phone|tel(?:ephone)?|mobile|fax|call|text|contact)(?:\s+(?:us|me))?(?:\s+(?:at|on|no|number|id))?[\s:#.=-]*$/i;

type Token = { raw: string; value: string; index: number; end: number };
type TokenAt = (index: number) => Token | undefined;

// Look ahead without consuming a failed candidate or tokenizing the rest of the paste.
function tokenReader(source: string): TokenAt {
  const matches = source.matchAll(/[a-z0-9][a-z0-9\-‐-―−\u00ad\u200b-\u200d\u2060\ufeff]*/gi);
  const tokens: Token[] = [];
  return (position) => {
    while (tokens.length <= position) {
      const next = matches.next();
      if (next.done) return undefined;
      const { 0: raw, index } = next.value;
      tokens.push({ raw, value: normalizeNumber(raw), index, end: index + raw.length });
    }
    return tokens[position];
  };
}

function adjacent(source: string, prev: Token, next: Token, allowDashes = false) {
  const gap = source.slice(prev.end, next.index);
  return allowDashes ? !/[\r\n]/.test(gap) && !normalizeNumber(gap) : /^[^\S\r\n]+$/.test(gap);
}

// Check the whole barcode before 420 + ZIP+4 can be mistaken for a 12-digit ID.
function routedUsps(source: string, tokenAt: TokenAt, start: number) {
  let digits = tokenAt(start)!.value;
  if (!digits.startsWith('420')) return;
  let prefixLengths = [12, 8];
  for (let end = start; digits.length <= 42; end++) {
    // Prefer a ZIP boundary between tokens over splitting a longer tracking number.
    if (digits.length === 8) prefixLengths = [8, 12];
    if (digits.length === 12) prefixLengths = [12, 8];
    for (const length of prefixLengths) {
      const number = digits.slice(length);
      if (/^9[2-5]\d{20}(?:\d{4}){0,2}$/.test(number)) return { number, end };
    }
    const next = tokenAt(end + 1);
    if (!next || !adjacent(source, tokenAt(end)!, next) || !/^\d+$/.test(next.value)) break;
    digits += next.value;
  }
}

function partitionDigits(source: string, parts: Token[]): string[] {
  // Keep the best partition of each suffix. Skips are whole groups, never
  // individual digits, and no match can span a skipped group.
  const best: { leftovers: number; typical: number; numbers: string[] }[] = [];
  best[parts.length] = { leftovers: 0, typical: 0, numbers: [] };
  for (let i = parts.length - 1; i >= 0; i--) {
    const skip = best[i + 1];
    best[i] = { ...skip, leftovers: skip.leftovers + parts[i].value.length };
    let joined = '';
    for (let j = i; j < parts.length && joined.length < 40; j++) {
      joined += parts[j].value;
      if (joined.length < 10 || /^(?:19\d\d|20\d\d){3,}$/.test(joined)) continue;
      const tail = best[j + 1];
      if (tail.leftovers > best[i].leftovers) continue;
      const { normalized, candidates } = detectCarriers(joined);
      if (!candidates.length) continue;
      const raw = source.slice(parts[i].index, parts[j].end);
      if (i === 0 && j === parts.length - 1) return [raw];
      const typical = tail.typical + Number(TYPICAL_LENGTHS.has(normalized.length));
      const prev = best[i];
      if (tail.leftovers < prev.leftovers || typical > prev.typical ||
          (typical === prev.typical && tail.numbers.length + 1 > prev.numbers.length)) {
        best[i] = { leftovers: tail.leftovers, typical, numbers: [raw, ...tail.numbers] };
      }
    }
  }
  const { leftovers, numbers } = best[0];
  // A lone partial match may just be a malformed ID.
  return leftovers && numbers.length === 1 ? [] : numbers;
}

// A standalone numeric ID is a boundary. Only append short digit groups.
function numericRun(source: string, tokenAt: TokenAt, start: number) {
  let prev = tokenAt(start)!;
  const parts = [prev];
  let end = start;
  for (;;) {
    const next = tokenAt(end + 1);
    if (!next || !adjacent(source, prev, next) || !/^\d{1,9}$/.test(next.value)) break;
    if (next.value === '1' && groupedNumber(source, tokenAt, end + 1)) break;
    if (routedUsps(source, tokenAt, end + 1)) break;
    if (parts.length < MAX_GROUPS) parts.push(next);
    prev = next;
    end++;
  }
  // Don't invent a number at an arbitrary cutoff in an oversized run.
  return { numbers: end - start + 1 > MAX_GROUPS ? [] : partitionDigits(source, parts), end };
}

function groupedNumber(source: string, tokenAt: TokenAt, start: number) {
  let joined = tokenAt(start)!.value;
  const ups = joined === '1' || joined.startsWith('1Z');
  let match: { number: string; end: number } | undefined;
  for (let j = start + 1; joined.length < (ups ? 18 : 40); j++) {
    const next = tokenAt(j);
    if (!next || !adjacent(source, tokenAt(j - 1)!, next, ups)) break;
    const part = next.value;
    if (joined === '1' && !part.startsWith('Z')) break;
    // A bare prefix can take its first group (e.g. TBA + 12 digits).
    if (j > start + 1 && detectCarriers(part).candidates.length) break;
    const postalSuffix = /^[A-Z]{2}\d{9}$/.test(joined) && /^[A-Z]{2}$/.test(part);
    if (!ups && !/\d/.test(part) && !postalSuffix) break;
    joined += part;
    if (joined.length < (ups ? 18 : 10)) continue;
    const d = detectCarriers(joined);
    if (d.candidates.length) match = { number: d.normalized, end: j };
  }
  return match;
}

/** Find distinct numbers in reading order. Punctuation and line breaks end a group. */
export function extractTrackingNumbers(text: string): string[] {
  text = text.slice(0, 20_000);
  const found = new Set<string>();
  let loose: string | undefined;
  const tokenAt = tokenReader(text);
  for (let i = 0; found.size < MAX_NUMBERS; i++) {
    const token = tokenAt(i);
    if (!token) break;
    const n = token.value;
    if (!/\d/.test(n) && !/^(?:TB[AMC]|JJD|JVGL|[A-Z]{2}|[CDH])$/.test(n)) continue;
    const before = text.slice(Math.max(0, token.index - 40), token.index);
    const numeric = /^\d+$/.test(n);
    const excluded = EXCLUDED_LABEL.test(before) || (numeric && /\+\d{0,3} *$/.test(before));
    const prefix = token.raw.match(/^[a-z]+/i)?.[0]; // e.g. PO-1234567890
    if ((prefix && EXCLUDED_LABEL.test(prefix)) || (excluded && /^(?:ID|NO)$/.test(n))) continue;

    const routed = numeric && routedUsps(text, tokenAt, i);
    if (routed) {
      if (!excluded) found.add(routed.number);
      i = routed.end;
      continue;
    }
    // The S10 body alone can also look like an OnTrac number.
    if (/^[A-Z]{2}\d{9}$/.test(n)) {
      const suffix = tokenAt(i + 1);
      if (suffix && adjacent(text, token, suffix) && parseS10(n + suffix.value)) {
        if (!excluded) found.add(n + suffix.value);
        i++;
        continue;
      }
    }
    if (/\d/.test(n) && detectCarriers(n).candidates.length) {
      if (!excluded && !PHONE.test(token.raw)) found.add(n);
      continue;
    }
    // A spaced UPS prefix can start with a lone '1'.
    const grouped = !numeric || n === '1' ? groupedNumber(text, tokenAt, i) : undefined;
    if (grouped) {
      i = grouped.end;
      if (!excluded) found.add(grouped.number);
      continue;
    }
    // Consume labelled groups too, so their tails cannot be picked up on the next pass.
    if (numeric) {
      const run = numericRun(text, tokenAt, i);
      i = run.end;
      for (const raw of run.numbers) {
        if (!excluded && !PHONE.test(raw)) found.add(normalizeNumber(raw));
        if (found.size === MAX_NUMBERS) break;
      }
      continue;
    }

    // Only offer an unfamiliar mixed ID for manual review; never auto-add it.
    if (loose || excluded || /^(?:ORDER|ORD\d)/.test(n)) continue;
    if (n.length >= (i === 0 && !tokenAt(1) ? 5 : 10) && n.length <= 40 && /[A-Z]/.test(n)) loose = n;
  }
  return found.size ? [...found] : loose ? [loose] : [];
}

/** Retain the original single-number helper's 2,000-character search window. */
export function extractTrackingNumber(text: string): string | null {
  return extractTrackingNumbers((text ?? '').trim().slice(0, 2000))[0] ?? null;
}
