import type { ActionKind, ActionRequired, Stage, TrackEvent } from './types';

/**
 * Works out what, if anything, the person has to DO about a package, by reading
 * the wording of recent tracking events. Pure and shared by the Worker and the
 * PWA (the PWA re-runs it on saved events, so improvements apply to old data).
 *
 * Rules of thumb:
 *  - only the ~10 most recent events are read, oldest first;
 *  - a later event that shows the problem was dealt with (paid, released from
 *    customs, delivered, picked up ...) removes the action again;
 *  - nothing is raised once the package is delivered;
 *  - at most one action per kind, in a fixed order (pay_duties first).
 */

const RECENT_EVENTS = 10;

type Rule = {
  kind: ActionKind;
  message: string;
  /** Any of these matching raises the action. */
  raise: RegExp[];
  /** If any matches, the event does NOT raise the action (e.g. "no signature required"). */
  veto?: RegExp[];
  /** If the event did not raise it and any of these matches, an existing action is cleared. */
  resolve: (RegExp | ((text: string) => boolean))[];
  /** Don't raise when another (more specific) kind was raised by the same event. */
  yieldTo?: ActionKind[];
};

// ---- shared building blocks ------------------------------------------------

const DELIVERED_NEGATED =
  /\b(?:not|never|un|nor)\s*(?:been\s+)?delivered|\b(?:will|to|be|can|could|cannot|unable to|may|should|shall|until)\s+(?:be\s+)?delivered|\bdelivered\s+(?:to|at)\s+(?:the\s+|a\s+|your\s+local\s+)?(?:depot|hub|facility|sorting|customs|post office|delivery (?:depot|office))\b/i;
const DELIVERED = (t: string) => /\bdelivered\b/i.test(t) && !DELIVERED_NEGATED.test(t);

const OUT_FOR_DELIVERY =
  /\bout for delivery\b|\bwith (?:the |a )?(?:delivery )?(?:courier|driver|carrier|postman|postie) for delivery\b|\bon (?:its|the) way to (?:you|deliver)\b|\bloaded (?:on|onto) (?:the |a )?delivery (?:vehicle|van)\b|\bbeing delivered today\b|\bwith delivery courier\b/i;

const RESCHEDULED =
  /\b(?:re-?delivery|delivery) (?:has been |is |was )?(?:re-?scheduled|scheduled|arranged|booked|confirmed)\b|\bre-?scheduled (?:for )?delivery\b|\bnew delivery (?:date|attempt)\b|\bwill (?:re-?attempt|try again)\b|\bdelivery (?:date )?(?:has been )?updated\b/i;

const NEGATED_NEED =
  /\b(?:no|not|without|nothing|never)\b[^.;]{0,20}\b(?:due|required|payable|payment|owed|needed|necessary|charges?|fees?|duties|taxes)\b/i;

const PAID_NEGATED =
  /\b(?:until|before|unless|once|after|when|if|pending)\b[^.;]{0,40}\bpaid\b|\b(?:not|never|un|yet to be|to be|still to be|has yet to be)\s*(?:been\s+)?paid\b|\bunpaid\b/gi;

/** Like [^.;] but lets a decimal point inside a number (14.20) through. */
const SPAN = '(?:[^.;]|(?<=\\d)\\.(?=\\d))';

const CHARGE_WORDS =
  '(?:duties|duty|taxes|tax|vat|gst|customs (?:fees?|charges?|duties|duty|taxes|tax)|import (?:fees?|charges?|duties|duty|taxes|tax|vat)|clearance fees?|brokerage(?: fees?| charges?)?|fees?|charges?)';

// ---- pay duties -------------------------------------------------------------

const PAID_PATTERNS: RegExp[] = [
  new RegExp(`\\b${CHARGE_WORDS}(?: and ${CHARGE_WORDS})?\\b[^.;]{0,25}\\b(?:paid|prepaid|settled|cleared)\\b`, 'i'),
  new RegExp(`\\b(?:paid|prepaid)\\b[^.;]{0,20}\\b${CHARGE_WORDS}\\b`, 'i'),
  /\bpayment (?:was |has been |is |of [^.;]{0,20} )?(?:received|confirmed|completed|processed|successful|made)\b/i,
  /\bthank you for (?:your )?payment\b/i,
  /\bDDP\b|\bdelivered duty paid\b/i,
  /\bpaid by (?:the )?(?:sender|shipper|seller|merchant)\b/i,
];

/** Affirmative clearance wording only: cleared / released / completed. */
const CUSTOMS_CLEARED: RegExp[] = [
  /\b(?:released|release) (?:from|by) customs\b/i,
  /\bcustoms release (?:was |has been |is )?(?:completed?|granted|approved|done|successful)\b/i,
  /\b(?:customs|import|export)?\s*clearance (?:was |has been |is )?(?:completed?|processed|finished|done|successful|approved|cleared)\b/i,
  /\bcleared (?:through |by |at )?customs\b|\bcustoms (?:cleared|clearance completed?|cleared successfully)\b/i,
  /\bcustoms (?:inspection|check) (?:completed?|passed|finished)\b/i,
  /\bcleared for (?:import|delivery)\b/i,
];

/** "before customs release", "pending clearance", "awaiting release from customs": not resolved yet. */
const CLEARANCE_PENDING =
  /\b(?:before|until|awaiting|awaits?|pending|prior to|waiting (?:for|on)|subject to|once|upon|if|unless|to be|not (?:yet )?(?:been )?|yet to be|requires?)\b[^.;]{0,40}\b(?:clear(?:ance|ed)?|releas(?:e|ed))\b|\b(?:clearance|release)(?: from customs)?\s+(?:is |still )?(?:pending|awaited)\b/i;

/** Export-side clearance (country of origin) says nothing about import duties. */
const EXPORT_SIDE = /\b(?:export|origin(?:al)?|exit)\b/i;

const NO_PAYMENT_NEEDED =
  /\bno\s+(?:\w+\s+){0,2}(?:payment|duties|duty|taxes|fees|charges)\s+(?:is |are )?(?:required|due|needed|payable|owed)\b|\b(?:payment|duties|duty|taxes|fees|charges)\s+(?:is |are )?not\s+(?:required|due|needed|payable|owed)\b|\b(?:duties|duty|taxes|fees|charges)\b[^.;]{0,15}\b(?:waived|exempt|cancell?ed)\b|\bnothing (?:left )?to pay\b/i;

const NO_PAYMENT_YET = /\b(?:no|not|never|without)\s+(?:\w+\s+){0,2}payment\b/i;
const isPaid = (t: string) => !NO_PAYMENT_YET.test(t) && PAID_PATTERNS.some((r) => r.test(t.replace(PAID_NEGATED, ' UNPAID ')));
const isCleared = (t: string) => !CLEARANCE_PENDING.test(t) && CUSTOMS_CLEARED.some((r) => r.test(t));
/** Clearance that settles an IMPORT duty: affirmative, and not export-only. */
const isImportCleared = (t: string) => isCleared(t) && !(EXPORT_SIDE.test(t) && !/\bimport\b/i.test(t));
const isNoPaymentNeeded = (t: string) => NO_PAYMENT_NEEDED.test(t);

// ---- the rules -------------------------------------------------------------

const RULES: Rule[] = [
  {
    kind: 'pay_duties',
    message: 'Duties or taxes need to be paid before this package can be delivered.',
    raise: [
      new RegExp(
        `\\b${CHARGE_WORDS}\\b${SPAN}{0,80}?\\b(?:due|owed|outstanding|unpaid|not (?:yet )?(?:been )?paid|payable|to be paid|must be paid|need(?:s)? to be paid|awaiting payment|pending payment|required|to pay|to be settled|to be collected)\\b`,
        'i',
      ),
      new RegExp(`\\b(?:payment|pay)\\b[^.;]{0,40}\\b${CHARGE_WORDS}\\b`, 'i'),
      /\bpayment\b[^.;]{0,40}\b(?:required|due|needed|outstanding|pending|overdue)\b/i,
      /\bpay now\b[^.;]{0,60}\b(?:release|parcel|package|shipment|customs|duties|fees?|charges?|clearance|delivery|import)\b/i,
      /\bpay (?:online )?to (?:release|receive|clear|get)\b/i,
      /\bawaiting (?:customer )?payment\b/i,
      /\bclearance fee\b|\bbrokerage\b[^.;]{0,40}\b(?:due|required|pending|unpaid|payable)\b/i,
    ],
    veto: [NEGATED_NEED, /\bDDP\b|\bdelivered duty paid\b|\bprepaid\b/i],
    resolve: [],
  },
  {
    kind: 'held_at_customs',
    message: 'This package is held up at customs. The carrier may need documents or more information.',
    raise: [
      /\bcustoms\b[^.;]{0,60}\b(?:held|hold|delay(?:ed)?|detain(?:ed)?|inspection|inspect(?:ed)?|investigat\w*|seiz\w+|backlog|issue|problem|documents? (?:required|needed)|additional (?:information|documents?)|more information)\b/i,
      /\b(?:held|hold|delay(?:ed)?|detained|under inspection|inspection)\b[^.;]{0,40}\bcustoms\b/i,
      /\bclearance (?:delay|hold|issue|problem)\b|\bdelay(?:ed)? (?:in|at|due to) (?:clearance|customs)\b|\bcustoms delay\b/i,
    ],
    veto: [NEGATED_NEED, /\b(?:no|without)\b[^.;]{0,15}\b(?:delays?|issues?|problems?|hold|inspection)\b/i],
    resolve: [isCleared],
    yieldTo: ['pay_duties'],
  },
  {
    kind: 'address_issue',
    message: 'The carrier says there is a problem with the delivery address. Contact them to correct it.',
    raise: [
      /\b(?:address|addr)\b[^.;]{0,40}\b(?:incorrect|incomplete|invalid|wrong|missing|insufficient|inaccurate|unreadable|illegible|not found|unknown|cannot be located|can't be located|problem|issue|error|unclear|needs? (?:to be )?(?:corrected|updated|verified|confirmed|clarified))\b/i,
      /\b(?:incorrect|incomplete|invalid|wrong|insufficient|missing|bad|unclear|unknown|inaccurate)\b[^.;]{0,15}\baddress\b/i,
      /\bundeliverable as addressed\b|\bneeds? (?:a )?better address\b|\binsufficient address\b|\bunder-?addressed\b/i,
      /\baddress (?:correction|change|clarification|update) (?:is )?(?:required|needed)\b/i,
      /\bunable to locate (?:the )?(?:delivery )?address\b|\bno such (?:address|number)\b|\bunknown addressee\b|\baddressee unknown\b/i,
      /\bplease (?:update|confirm|correct|verify|provide)\b[^.;]{0,30}\baddress\b/i,
    ],
    veto: [
      /\b(?:no|without)\b[^.;]{0,15}\b(?:issues?|problems?|errors?)\b/i,
      /\baddress (?:was |has been )?(?:corrected|updated|confirmed|verified|validated)\b/i,
    ],
    resolve: [
      /\baddress (?:was |has been )?(?:corrected|updated|confirmed|verified|validated|resolved|changed)\b|\bcorrected address\b|\bnew address\b/i,
      OUT_FOR_DELIVERY,
      RESCHEDULED,
    ],
  },
  {
    kind: 'delivery_attempted',
    message: "A delivery was attempted but didn't go through. Check for a notice, or arrange a redelivery.",
    raise: [
      /\bdelivery (?:was |has been )?(?:attempt(?:ed)?|failed|unsuccessful|unsuccessfully)\b|\battempted delivery\b|\bdelivery attempt (?:was )?(?:made|unsuccessful|failed)\b|\bfailed delivery\b|\bfailed attempt\b/i,
      /\b(?:(?:unable|not able|were unable) to|could not|couldn't|cannot|can't|can not) (?:be )?deliver(?:ed)?\b/i,
      /\bmissed (?:the )?(?:delivery|you)\b|\bwe missed you\b|\bsorry we missed\b/i,
      /\b(?:nobody|no one|no-one)\b[^.;]{0,15}\b(?:home|available|there|present|answered|to (?:receive|accept))\b/i,
      /\b(?:recipient|receiver|customer|addressee|consignee)\b[^.;]{0,12}\b(?:not (?:at )?home|not available|unavailable|absent|not present)\b/i,
      /\b(?:notice|card|note|calling card|slip)\b[^.;]{0,10}\bleft\b|\bleft (?:a )?(?:notice|card|note|calling card|slip)\b/i,
      /\bbusiness (?:was )?closed\b/i,
    ],
    veto: [/\b(?:no|not|without)\b[^.;]{0,12}\b(?:attempt(?:s|ed)?)\b/i],
    resolve: [OUT_FOR_DELIVERY, RESCHEDULED, /\bre-?delivery\b/i],
  },
  {
    kind: 'signature_or_id_required',
    message: 'Someone will need to sign for this package, or show ID, when it arrives.',
    raise: [
      /\b(?:adult |direct |indirect |recipient )?signature\b[^.;]{0,25}\b(?:required|needed|necessary|mandatory|must)\b/i,
      /\b(?:requires?|required|needs?|need) (?:an? |the )?(?:adult |recipient |direct )?signature\b/i,
      /\badult(?:'s)? signature\b/i,
      /\b(?:ID|identification|photo ?id|id card|passport|proof of (?:id|identity|age))\b[^.;]{0,30}\b(?:required|needed|must|necessary|verification|check)\b/i,
      /\b(?:must|will need to|need to|have to|should|please) (?:present|show|provide|bring|have)\b[^.;]{0,25}\b(?:ID|identification|passport|photo ?id)\b/i,
      /\brecipient must (?:be present|sign|show)\b|\bsomeone (?:must|needs to) be (?:present|home|available) to (?:sign|receive)\b/i,
      /\bidentity (?:check|verification) (?:is )?(?:required|needed)\b/i,
    ],
    veto: [
      /\b(?:no|not|without|waived)\b[^.;]{0,25}\bsignature\b/i,
      /\bsignature\b[^.;]{0,20}\b(?:not required|not needed|waived|release|isn't required|is not required)\b/i,
      /\b(?:no|not|without)\b[^.;]{0,20}\b(?:ID|identification)\b/i,
    ],
    resolve: [
      /\bsignature (?:was |has been )?(?:obtained|received|provided|captured|collected)\b|\b(?:ID|identity) (?:was |has been )?(?:verified|checked|confirmed)\b/i,
    ],
  },
  {
    kind: 'pickup_ready',
    message: 'Your package is ready to pick up. Collect it before the pickup deadline.',
    raise: [
      /\b(?:ready|available|awaiting|waiting) (?:for|to be) (?:customer |recipient )?(?:pick-?\s?up|collect(?:ion|ed)?)\b/i,
      /\bready to (?:be )?(?:pick(?:ed)? up|collect(?:ed)?)\b/i,
      /\bheld (?:at|for)\b[^.;]{0,30}\b(?:location|post office|pick-?\s?up|collection|store|depot|branch|counter|service point)\b/i,
      /\bhold (?:at|for) (?:location|post office|pick-?\s?up|collection)\b|\bhold at (?:the )?(?:post office|location|branch|depot)\b/i,
      /\bawaiting collection\b|\bcollect (?:your |the )?(?:parcel|package|item)\b|\bavailable for collection\b/i,
      /\b(?:in|at|to) (?:a |the |your )?(?:parcel locker|pick-?\s?up point|service point|collection point|parcel ?shop|packstation|pickup location)\b[^.;]{0,40}\b(?:ready|available|waiting|awaiting|collect|pick)/i,
      /\b(?:ready|available|waiting|awaiting|collect|pick)[^.;]{0,40}\b(?:parcel locker|pick-?\s?up point|service point|collection point|parcel ?shop|packstation)\b/i,
    ],
    veto: [
      /\b(?:find|choose|select|change|locate|browse|set up|setup)\b[^.;]{0,30}\b(?:pick-?\s?up|service point|locker|collection point|parcel ?shop)/i,
      /\b(?:no|not)\b[^.;]{0,10}\b(?:ready|available)\b/i,
    ],
    resolve: [/\b(?:picked up|collected|retrieved)\b/i, /\breturn(?:ed|ing)? to (?:sender|shipper)\b/i],
  },
];

const DELIVERY_EXCEPTION_MESSAGES: [RegExp, string][] = [
  [/\bdamag/i, 'The carrier reports this package as damaged. Contact the sender or the carrier.'],
  [/\brefus|\breject/i, 'Delivery of this package was refused. It may be sent back to the sender.'],
  [/\breturn(?:ed|ing)? to sender\b|\bbeing returned\b|\breturn to sender\b/i, 'This package is being sent back to the sender.'],
  [/\bweather|\bdisrupt|\bdelay/i, 'This package is delayed. The carrier may update the delivery date soon.'],
  [/\blost\b|\bmissing\b/i, 'The carrier cannot find this package. Contact them or the sender.'],
];
const EXCEPTION_RAISE =
  /\bexception\b|\bdamag\w*|\brefus\w*|\brejected\b|\breturn(?:ed|ing)? to sender\b|\breturn to sender\b|\bbeing returned\b|\bweather\b|\bdelay(?:ed)?\b|\blost\b|\bmissing\b|\bdisrupt\w*|\bundeliverable\b|\bunable to (?:deliver|complete)\b|\bdelivery (?:failed|cancel\w*)\b|\bproblem\b|\bissue\b/i;

// ---- main ------------------------------------------------------------------

const order: ActionKind[] = [
  'pay_duties',
  'held_at_customs',
  'address_issue',
  'delivery_attempted',
  'signature_or_id_required',
  'pickup_ready',
  'delivery_exception',
];

export function detectActions(
  events: readonly TrackEvent[],
  stage: Stage,
  opts: { url?: string; hints?: readonly ActionKind[] } = {},
): ActionRequired[] {
  if (stage === 'delivered') return [];

  // Newest first in -> last ~10 -> process oldest first so later events win.
  const recent = events
    .filter((e) => e && typeof e.text === 'string')
    .slice(0, RECENT_EVENTS)
    .reverse();

  const active = new Map<ActionKind, ActionRequired>();
  const make = (kind: ActionKind, message: string, at: string): ActionRequired => ({
    kind,
    message,
    ...(opts.url ? { url: opts.url } : {}),
    detectedAt: at,
  });

  for (const ev of recent) {
    const text = ev.text;
    if (DELIVERED(text)) {
      active.clear(); // delivered mid-list: everything before it is moot
      continue;
    }
    const raisedHere = new Set<ActionKind>();
    for (const rule of RULES) {
      const vetoed = rule.veto?.some((r) => r.test(text)) ?? false;
      const clearsIt =
        rule.kind === 'pay_duties' ? isPaid(text) || isImportCleared(text) || isNoPaymentNeeded(text) : false;
      const yields = rule.yieldTo?.some((k) => raisedHere.has(k)) ?? false;
      const raises = !vetoed && !clearsIt && !yields && rule.raise.some((r) => r.test(text));
      if (raises) {
        raisedHere.add(rule.kind);
        active.set(rule.kind, make(rule.kind, rule.message, ev.at));
      } else if (clearsIt || rule.resolve.some((r) => (typeof r === 'function' ? r(text) : r.test(text)))) {
        active.delete(rule.kind);
      }
    }
  }

  // Generic exception: only when the whole package is in an exception state and nothing more specific was found.
  if ((stage === 'exception' || stage === 'returned') && active.size === 0) {
    for (const ev of recent.slice().reverse()) {
      if (OUT_FOR_DELIVERY.test(ev.text) || DELIVERED(ev.text)) break;
      if (EXCEPTION_RAISE.test(ev.text) && !NEGATED_NEED.test(ev.text)) {
        const message =
          DELIVERY_EXCEPTION_MESSAGES.find(([r]) => r.test(ev.text))?.[1] ??
          "There's a problem with this delivery. Check the carrier's page for details.";
        active.set('delivery_exception', make('delivery_exception', message, ev.at));
        break;
      }
    }
  }

  // The package says "available for pickup" even if no event wording matched.
  if (stage === 'available_for_pickup' && !active.has('pickup_ready')) {
    const rule = RULES.find((r) => r.kind === 'pickup_ready')!;
    active.set('pickup_ready', make('pickup_ready', rule.message, events[0]?.at ?? new Date(0).toISOString()));
  }

  // Structured signals from the courier (status codes, any language) raise what the wording missed.
  for (const kind of opts.hints ?? []) {
    if (active.has(kind)) continue;
    const message =
      RULES.find((r) => r.kind === kind)?.message ??
      (stage === 'returned'
        ? 'This package is being sent back to the sender.'
        : "There's a problem with this delivery. Check the carrier's page for details.");
    active.set(kind, make(kind, message, events[0]?.at ?? new Date(0).toISOString()));
  }

  return order.flatMap((k) => (active.has(k) ? [active.get(k)!] : []));
}
