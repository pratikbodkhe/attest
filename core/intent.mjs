import { readFileSync, statSync } from 'fs';
import { extname } from 'path';
import { coverageOf, fold } from './coverage.mjs';
import { inside, note, problem } from './util.mjs';

// Intent is whatever the person gave: a brief, a ticket, a chat, a design doc. The agent saves it
// under intent/<feature>/ and quotes it in the spec. Code then checks that every quote is really
// in its source, every sentence of the source is quoted, every quote is answered by the spec or
// marked out of scope, and every rule, fact and write says which quote asked for it. A model writes
// the links; code checks them.

const TEXT = new Set([
  '',
  '.md',
  '.txt',
  '.json',
  '.html',
  '.eml',
  '.csv',
  '.yaml',
  '.yml',
  '.xml',
]);

const loose = (text) => fold(text).text;

/** Every spec element that should come from intent, with its case id style and the quotes it cites. */
export const elementsOf = (spec) => [
  ...(spec.rules ?? []).map((e) => ({ id: `R:${e.id}`, from: e.from })),
  ...(spec.facts ?? []).map((e) => ({ id: `F:${e.id}`, from: e.from })),
  ...(spec.writes ?? []).map((e) => ({ id: `W:${e.id}`, from: e.from })),
];

const citedBy = (spec) => {
  const by = new Map();
  const add = (quote, id) => by.set(quote, [...(by.get(quote) ?? []), id]);
  for (const { id, from } of elementsOf(spec))
    for (const q of from ?? []) add(q, id);
  for (const [id, entry] of Object.entries(spec.cases ?? {}))
    for (const q of entry?.from ?? []) add(q, id);
  return by;
};

/**
 * How far the quotes of a spec cover its sources: the text left over, the number of sentences and of
 * covered ones, the sources that are not text, and what to say after a quote that covers a lot.
 */
export function requestOf(root, spec) {
  const { sources = [], quotes = [] } = spec.intent ?? {};
  const out = {
    left: [],
    total: 0,
    unread: [],
    missing: [],
    texts: new Map(),
    wide: new Map(),
  };
  for (const source of new Set(sources)) {
    const full = inside(root, source);
    if (!full || !statSync(full, { throwIfNoEntry: false })) {
      out.missing.push(source);
      continue;
    }
    const ending = extname(source).toLowerCase();
    if (!TEXT.has(ending)) {
      out.unread.push(source);
      continue;
    }
    const raw = readFileSync(full, 'utf8');
    out.texts.set(source, loose(raw));
    const mine = quotes.filter((q) => q.source === source);
    const found = coverageOf(
      raw,
      ending,
      mine.map((q) => q.text),
    );
    out.total += found.total;
    out.left.push(...found.left.map((l) => ({ ...l, source })));
    mine.forEach(({ id }, i) => {
      const { sentences, places } = found.wide[i];
      const parts = [
        ...(sentences > 1 ? [`${sentences} sentences`] : []),
        ...(places > 1 ? [`in ${places} places`] : []),
      ];
      if (parts.length) out.wide.set(id, ` (${parts.join(', ')})`);
    });
  }
  return { ...out, quoted: out.total - out.left.length };
}

/** A note for each source attest cannot check, so silence never reads as full coverage. */
export const uncheckedNotes = (root, spec) =>
  requestOf(root, spec).unread.map((source) =>
    note(
      `NOT CHECKED ${spec.feature}: attest cannot read ${source}; compare it with the spec yourself`,
    ),
  );

/** Problems with how the spec traces back to its intent, in reading order. */
export function intentProblems(root, spec) {
  const { feature, intent } = spec;
  if (!intent) return [];
  const lines = [];
  const say = (code, text, id = null) =>
    lines.push(
      problem(
        code,
        `${code} ${feature}${id ? ` ${id}` : ''}: ${text}`,
        feature,
        id,
      ),
    );
  const { left, missing, texts } = requestOf(root, spec);
  for (const source of missing)
    say(
      'MISSING SOURCE',
      `${source} is not in the repo; save what was asked for there`,
    );
  const cited = citedBy(spec);
  for (const q of intent.quotes ?? []) {
    const text = texts.get(q.source);
    // A text source can always be quoted exactly; only a picture or other non-text source is paraphrased.
    if (text !== undefined && !text.includes(loose(q.text)))
      say(
        'QUOTE NOT FOUND',
        `"${q.text}" is not in ${q.source}; quote it exactly`,
        q.id,
      );
    if (!q.out && !cited.has(q.id))
      say(
        'UNADDRESSED',
        `"${q.text}" has no rule, fact or write; answer it or mark it out of scope`,
        q.id,
      );
  }
  for (const { text, source, line } of left)
    say(
      'UNQUOTED',
      `"${text}" (${source}:${line}) is not quoted; quote it and answer it, or give it an "out" reason`,
    );
  for (const { id, from } of elementsOf(spec))
    if (!from?.length)
      say(
        'UNSOURCED',
        'no quote asks for this; cite one, or ask the person and save the answer as a source',
        id,
      );
  return lines;
}

/** A readable map from each quote to what answers it, for the person and the agent. */
export function traceLines(root, spec) {
  const { intent } = spec;
  if (!intent)
    return [
      note(
        `${spec.feature}: no intent block; save what was asked for under intent/${spec.feature}/ and quote it`,
      ),
    ];
  const cited = citedBy(spec);
  const { wide } = requestOf(root, spec);
  const lines = (intent.quotes ?? []).map((q) => {
    const answer = q.out
      ? `out of scope: ${q.out}`
      : (cited.get(q.id) ?? []).join(', ') || 'NOTHING';
    return note(
      `${q.id} "${q.text}"${q.paraphrase ? ' (paraphrase)' : ''}${wide.get(q.id) ?? ''} -> ${answer}`,
    );
  });
  return [
    ...lines,
    ...uncheckedNotes(root, spec),
    ...intentProblems(root, spec),
  ];
}
