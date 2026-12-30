// Which text of a source no quote covers. The agent writes the quotes, so code reads the source
// itself: every letter and digit must stand inside a quote. Splitting the text into sentences only
// decides how the leftover text is grouped into lines, never whether there is any.

const PROSE = new Set(['', '.md', '.txt']);
const LONGEST = 200;

const WORD_END = /[\p{L}\p{M}\p{N}]$/u;
const WORD_START = /^[\p{L}\p{M}\p{N}]/u;
const MARK_START = /^\p{M}/u;
const UNSPACED =
  '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}';
const UNSPACED_END = new RegExp(`[${UNSPACED}]$`, 'u');
const UNSPACED_START = new RegExp(`^[${UNSPACED}]`, 'u');

const QUOTED = /^\s*(?:>\s?)+/;
// A language name counts as part of the fence only when it stands alone, so no request hides behind it.
const FENCE = /^\s*(`{3,}(?!.*`)|~{3,})(?:\s*[\w+#.-]{1,20}\s*$)?/;
const RULE = /^\s*(?:=+|(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const HEADING = /^\s{0,3}#{1,6}(?=\s|$)/;
const BULLET = /^\s*[-*+•‣◦]\s+/;
const NUMBER = /^\s*(\p{Nd}{1,3})(?:[.)]\s+|[）．、]\s*(?!\p{Nd}))/u;
const BOX = /^\[[ xX]\]\s+/;
const ROW = /^\s*\|/;

// A full stop ends a sentence before a space, or anywhere in a script written without spaces.
const STOP = /(?:[.!?…؟۔।॥]+["'”’)\]»]*(?=\s|$)|[。！？｡]+["'”’)\]」』）]*)/gu;
const SHORT = /(?:^|[\s("'“‘])(?:e\.g|i\.e|etc|vs|mrs?|ms|dr)\.$/i;

/** Text as quotes are compared: spaces as one, curly quotes straight, any letter case. `at` gives where each character stood. */
export function fold(text) {
  const out = [];
  const at = [];
  let i = 0;
  for (const c of text) {
    let one = /\s/.test(c) ? ' ' : c.toLowerCase();
    if (c === '‘' || c === '’') one = "'";
    if (c === '“' || c === '”') one = '"';
    if (one === 'ς') one = 'σ';
    if (one !== ' ' || (out.length && out.at(-1) !== ' '))
      for (const unit of one.split('')) {
        out.push(unit);
        at.push(i);
      }
    i += c.length;
  }
  if (out.at(-1) === ' ') {
    out.pop();
    at.pop();
  }
  return { text: out.join(''), at };
}

const splitsWord = (left, right) =>
  WORD_END.test(left) &&
  WORD_START.test(right) &&
  (MARK_START.test(right) ||
    !(UNSPACED_END.test(left) || UNSPACED_START.test(right)));

/** Every place, as [from, to) in the source, where the whole words of a quote stand. */
function placesOf(source, quote) {
  const { text, at } = source;
  const wanted = fold(quote).text;
  const places = [];
  if (!wanted) return places;
  for (let i = text.indexOf(wanted); i !== -1;) {
    const end = i + wanted.length;
    const whole =
      !splitsWord(text.slice(Math.max(0, i - 2), i), text.slice(i, i + 2)) &&
      !splitsWord(text.slice(end - 2, end), text.slice(end, end + 2));
    if (whole) places.push([at[i], at[end] ?? source.length]);
    i = text.indexOf(wanted, whole ? end : i + 1);
  }
  return places;
}

/** The source as pieces: each a list of [from, to) stretches, without list numbers and other marks. */
function piecesOf(raw, prose) {
  const pieces = [];
  let block = [];
  let depth = false;
  let fence = null;
  let number = '';
  const flush = (whole) => {
    if (block.length) pieces.push(...(whole ? [block] : sentences(raw, block)));
    block = [];
  };
  let from = 0;
  for (const full of raw.split('\n')) {
    const next = from + full.length + 1;
    let start = from;
    const skip = (pattern) => {
      const found = pattern.exec(raw.slice(start, next - 1));
      if (found) start += found[0].length;
      return found;
    };
    const keep = () => {
      if (raw.slice(start, next - 1).trim()) block.push([start, next - 1]);
    };
    if (!prose) {
      keep();
      flush(true);
      from = next;
      continue;
    }
    const quoted = Boolean(skip(QUOTED));
    if (!fence && quoted !== depth) flush();
    depth = quoted;
    const rest = raw.slice(start, next - 1);
    if (fence) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(rest)?.[1];
      if (close?.startsWith(fence)) {
        flush(true);
        fence = null;
      } else keep();
    } else if (FENCE.test(rest)) {
      flush();
      fence = skip(FENCE)[1];
      // Words after the language name are text like any other.
      keep();
      flush();
    } else if (!rest.trim() || RULE.test(rest)) flush();
    else if (skip(HEADING) || ROW.test(rest)) {
      flush();
      keep();
      flush();
    } else {
      // Inside a paragraph a line can start with a number that is text, such as "over\n100. Then".
      const found = NUMBER.exec(rest)?.[1];
      const follows = found === '1' || Number(found) === Number(number) + 1;
      const numbered = found && (!block.length || follows);
      if (numbered) {
        skip(NUMBER);
        number = found;
      }
      if (numbered || skip(BULLET)) {
        flush();
        skip(BOX);
      }
      keep();
    }
    from = next;
  }
  flush(Boolean(fence));
  return pieces;
}

function sentences(raw, block) {
  const text = block.map(([a, b]) => raw.slice(a, b)).join('\n');
  // Where a place in the joined text stands in the source.
  const part = (from, to) => {
    const out = [];
    let start = 0;
    for (const [a, b] of block) {
      const end = start + b - a;
      if (from < end && to > start)
        out.push([
          a + Math.max(0, from - start),
          a + Math.min(b - a, to - start),
        ]);
      start = end + 1;
    }
    return out;
  };
  const out = [];
  let from = 0;
  for (const found of text.matchAll(STOP)) {
    const end = found.index + found[0].length;
    if (SHORT.test(text.slice(from, end)) && text.slice(end).trim()) continue;
    out.push(part(from, end));
    from = end;
  }
  out.push(part(from, text.length));
  return out;
}

// One line, safe to print, cut when long.
function shown(text) {
  const line = text
    .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const all = [...line];
  return all.length > LONGEST
    ? `${all.slice(0, LONGEST).join('')}... (${all.length - LONGEST} more characters)`
    : line;
}

const trimmed = (text) =>
  text.replace(
    /^[\s,;:.!?…)\]—–、。；：，-]+|[\s,;:.!?…([—–、。；：，-]+$/gu,
    '',
  );

const NEEDED = /[\p{L}\p{N}]/gu;

/**
 * What the quotes leave uncovered in one source: { left: [{ text, line }], total, wide }, where total
 * counts its sentences and wide gives, for each quote in order, the sentences and the places it covers.
 */
export function coverageOf(raw, ending, quotes) {
  const folded = { ...fold(raw), length: raw.length };
  const covered = new Uint8Array(raw.length);
  const places = quotes.map((quote) => placesOf(folded, quote));
  for (const [a, b] of places.flat()) covered.fill(1, a, b);
  const units = piecesOf(raw, PROSE.has(ending))
    .map((spans) => ({
      spans,
      needed: spans.flatMap(([a, b]) =>
        [...raw.slice(a, b).matchAll(NEEDED)].map((m) => a + m.index),
      ),
    }))
    .filter((unit) => unit.needed.length);
  const left = [];
  for (const { spans, needed } of units) {
    const missing = needed.filter((i) => !covered[i]);
    if (!missing.length) continue;
    const line = raw.slice(0, missing[0]).split('\n').length;
    if (missing.length === needed.length) {
      const text = spans.map(([a, b]) => raw.slice(a, b)).join(' ');
      left.push({ text: shown(text), line });
      continue;
    }
    const wanted = new Set(missing);
    const runs = [];
    let run = '';
    let holds = false;
    const end = () => {
      if (holds) runs.push(trimmed(run));
      run = '';
      holds = false;
    };
    for (const [a, b] of spans) {
      for (let i = a; i < b; i++)
        if (covered[i]) end();
        else {
          run += raw[i];
          holds ||= wanted.has(i);
        }
      run += ' ';
    }
    end();
    left.push({ text: shown(runs.join(' ... ')), line });
  }
  // Each needed character in order, with the number of its sentence.
  const order = units.flatMap(({ needed }, i) => needed.map((at) => [at, i]));
  const from = (place) => {
    let low = 0;
    for (let high = order.length; low < high;) {
      const mid = (low + high) >> 1;
      if (order[mid][0] < place) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const wide = places.map((found) => ({
    places: found.length,
    sentences: found.reduce((most, [a, b]) => {
      const [first, end] = [from(a), from(b)];
      return first === end
        ? most
        : Math.max(most, order[end - 1][1] - order[first][1] + 1);
    }, 0),
  }));
  return { left, total: units.length, wide };
}
