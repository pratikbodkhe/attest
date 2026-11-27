// The contract the bill splitter is built to. Both test files import it, so the implementer has
// one place to read. Written before any code: follow it exactly. Only the words in SPEC_TEXT come
// from the approved spec; CHOSEN_TEXT are words the spec left open, chosen here.

/*
 * ── Money logic: src/split.js ────────────────────────────────────────────────────────────────
 * One file, no dependencies. In node it is CommonJS (`module.exports = { ... }`). index.html
 * loads the same file with a plain <script src="src/split.js"></script> (opened from file://, no
 * build), where `module` does not exist: there it sets `globalThis.SplitBill` to the same object.
 * Every amount is a whole number of cents. All functions are pure.
 *
 * parseAmount(text) -> { ok: true, cents } | { ok: false, why: 'empty' | 'not-a-number' }
 *   Surrounding spaces are ignored; whitespace only is 'empty'. Grammar: optional '-', optional
 *   '$', digits, optional decimal part of at most 2 digits.
 *   - With both ',' and '.', commas are thousands separators in groups of 3 and '.' is the point.
 *   - With commas only: one comma followed by 1 or 2 digits at the end is the decimal point
 *     ("12,50" is 1250, "12,5" is 1250); otherwise commas are thousands separators in groups of 3
 *     ("1,234" is 123400, "1,000,000" is 100000000).
 *   - A trailing point or comma is allowed ("12." and "12," are 1200).
 *   - Anything else is 'not-a-number': "-", ".", "$", "abc", "12abc", "1e5", "Infinity", "NaN",
 *     "1/2", "12.345", "1.2.3", "--5", "1,23,4". Negative numbers parse ("-5" is -500); refusing
 *     them is splitBill's job.
 *
 * formatMoney(cents) -> '$1,234.50': a dollar sign, whole dollars with a comma every 3 digits,
 *   a point and exactly 2 decimals ('$0.07', '$12.30', '$1,000,000.00').
 *
 * splitBill({ billCents, taxCents, tipPercent, people, fixed }) -> SHOWN | REFUSED
 *   billCents: the receipt total including tax. taxCents: the tax inside it. tipPercent: a number
 *   from 0 to 100 with at most 2 decimals. people: a whole number. fixed: optional object from
 *   person number (1-based, as in "Person 1") to the cents that person pays; people not in it
 *   split the rest.
 *   Money:
 *     beforeTaxCents = billCents - taxCents
 *     tipCents       = beforeTaxCents * tipPercent / 100, rounded to the nearest cent, halves up
 *     totalCents     = billCents + tipCents                       (the amount to pay)
 *     rest           = totalCents - sum of fixed cents
 *     each other     = rest / (people - number fixed), rounded UP to the next cent
 *     shares         = array of cents, index 0 is person 1; a fixed person's share is exactly
 *                      their fixed cents, everyone else's is `each other`
 *     spareCents     = sum(shares) - totalCents                   (what the payer keeps)
 *     note           = 'The payer keeps ' + formatMoney(spareCents), also when it is $0.00
 *   SHOWN   = { state: 'shown', beforeTaxCents, tipCents, totalCents, shares, spareCents, note }
 *   REFUSED = { state: 'refused', message }   (no shares, no total, no note)
 *   The first problem in this order is the message (texts below):
 *     bill < 0 negativeBill; bill > 100000000 billTooBig; tax < 0 negativeTax;
 *     tax > bill taxOverBill; tip not a number from 0 to 100 tipNotValid;
 *     people not a whole number peopleNotWhole; people < 1 tooFewPeople; people > 50
 *     tooManyPeople; a fixed amount < 0 negativeFixed(n); every person fixed everyoneFixed;
 *     fixed amounts summing over totalCents fixedOverTotal.
 *   Edges that are allowed: a $0.00 bill, tax equal to the bill, exactly $1,000,000.00, 1 and
 *   50 people, a 0% and a 100% tip, fixed amounts summing to exactly the amount to pay.
 *
 * readForm({ bill, tax, tip, people, fixed }) -> EMPTY | SHOWN | REFUSED
 *   What the page calls on every input, with the fields' raw text. tip is the percent as text
 *   (the picked button's '10', '15' or '20', or the own tip field's text). fixed is an object
 *   from person number to the text of that person's fixed amount field; empty text means not
 *   fixed, and person numbers above the people count are ignored.
 *   EMPTY   = { state: 'empty', message: 'Type the bill to see each share' } when the bill is
 *             empty or whitespace.
 *   Empty tax counts as $0.00. Empty people counts as 0 people (tooFewPeople). Empty tip text
 *   is tipNotValid. The tip and
 *   people text are read like parseAmount's numbers, comma decimals included.
 *   Unreadable text is refused before splitBill's checks, in field order: bill billNotNumber,
 *   tax taxNotNumber, tip tipNotValid, people peopleNotWhole ("2.5", "abc"), a fixed amount
 *   fixedNotNumber(n). Then splitBill's checks apply, in its order.
 */
const API = ['parseAmount', 'formatMoney', 'splitBill', 'readForm'];

/** Words the person sees that the approved spec gives exactly. */
const SPEC_TEXT = {
  empty: 'Type the bill to see each share',
  tooFewPeople: 'Split between at least 1 person',
  tooManyPeople: 'Split between at most 50 people',
  negativeBill: "The bill can't be negative",
  taxOverBill: "The tax can't be more than the bill",
  billTooBig: "The bill can't be over $1,000,000",
  noHistory: 'No saved splits yet',
  storageFull: "Couldn't save this split on this device",
  spare: (money) => `The payer keeps ${money}`,
};

/** Words the spec describes but does not give; chosen here, follow them exactly. */
const CHOSEN_TEXT = {
  storageBlocked: 'History is off because this browser blocks storage',
  billNotNumber: 'The bill must be a number, like 12.34',
  taxNotNumber: 'The tax must be a number, like 1.50',
  negativeTax: "The tax can't be negative",
  tipNotValid: 'The tip must be a number from 0 to 100',
  peopleNotWhole: 'Split between a whole number of people',
  fixedNotNumber: (n) => `Person ${n}'s fixed amount must be a number`,
  negativeFixed: (n) => `Person ${n}'s fixed amount can't be negative`,
  everyoneFixed: 'Leave at least 1 person to split the rest',
  fixedOverTotal: "The fixed amounts can't be more than the amount to pay",
  person: (n) => `Person ${n}`,
};

const TEXT = { ...SPEC_TEXT, ...CHOSEN_TEXT };

/*
 * ── The page: index.html ─────────────────────────────────────────────────────────────────────
 * Opened from file://, no build. Loads src/split.js and uses SplitBill.readForm for every number
 * it shows. Updates on every `input` event (typing or pasting), within the same animation frame.
 * Every field is <input type="text"> (inputmode decimal/numeric is fine) so whatever is typed or
 * pasted reaches the page as is. Tests find controls by these accessible names (exact match):
 *
 *   Bill total            text field, starts empty
 *   Tax                   text field, starts empty
 *   10%  15%  20%         radio buttons (role radio, real <input type="radio">), 15% checked
 *                         at first; picking one clears "Own tip %"
 *   Own tip %             text field, starts empty; while it has text it is the tip and no
 *                         radio is checked
 *   People                text field, starts at "2"
 *   Name of person N      text field per person (N = 1..people, while people is 1..50); empty
 *                         means the person is shown as "Person N"
 *   Fixed amount for person N
 *                         text field per person; empty means they split the rest
 *   New split             button: clears the fields back to how they start; the next split is
 *                         a new history row
 *
 * The person sees (data-testid, exact):
 *   shares          the shares area (<section aria-label="Shares">). It holds exactly one of:
 *     shares-message  the empty text or the refusal message (role alert when refused), or
 *     share           one per person, in person order, each holding
 *                     share-who (the name, else "Person N") and share-amount ('$32.00')
 *   total           the amount to pay, '$128.00', only while shares show
 *   spare-note      'The payer keeps $0.02', only while shares show
 *   history         the saved splits area (<section aria-label="Saved splits">), holding
 *     history-empty   'No saved splits yet' while no split is saved
 *     saved-split     one row per saved split, newest first, at most 5, each holding
 *                     saved-date (a <time> whose datetime attribute is the ISO time it was
 *                     saved, with readable text), saved-total ('$128.00') and one saved-share
 *                     per person holding saved-who and saved-amount
 *     storage-note    role status: the storageFull text when saving threw, the storageBlocked
 *                     text when localStorage cannot be used at all
 *
 * History: whenever shares show, the split is written to localStorage at once (no delay, so
 * closing the page right after keeps it). While the person keeps editing, that same row is
 * updated in place; opening the page or pressing "New split" starts a new row. A row keeps the
 * last shares shown for it. Only the newest 5 are kept. When saving fails, the shares still show,
 * the storage-note says why, and no row is listed for the split that was not saved.
 *
 * Phone: at 360 px wide nothing scrolls sideways; every field, button, share and saved split is
 * inside the screen, not covered by anything, not cut off; fields and buttons use at least 16px
 * text and other text at least 14px; the viewport meta keeps width=device-width.
 */
const LABEL = {
  bill: 'Bill total',
  tax: 'Tax',
  tip: (percent) => `${percent}%`,
  ownTip: 'Own tip %',
  people: 'People',
  name: (n) => `Name of person ${n}`,
  fixed: (n) => `Fixed amount for person ${n}`,
  newSplit: 'New split',
};

const TESTID = {
  shares: 'shares',
  sharesMessage: 'shares-message',
  share: 'share',
  shareWho: 'share-who',
  shareAmount: 'share-amount',
  total: 'total',
  spareNote: 'spare-note',
  history: 'history',
  historyEmpty: 'history-empty',
  savedSplit: 'saved-split',
  savedDate: 'saved-date',
  savedTotal: 'saved-total',
  savedShare: 'saved-share',
  savedWho: 'saved-who',
  savedAmount: 'saved-amount',
  storageNote: 'storage-note',
};

/** How every amount must read. */
const MONEY = /^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)\.\d{2}$/;

module.exports = { API, CHOSEN_TEXT, LABEL, MONEY, SPEC_TEXT, TESTID, TEXT };
