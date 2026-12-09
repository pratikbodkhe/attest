import { readFileSync, statSync } from 'fs';
import { extname } from 'path';
import { inside, problem } from './util.mjs';

// Intent is whatever the person gave: a brief, a ticket, a chat, a design doc. The agent saves it
// under intent/<feature>/ and quotes it in the spec. Code then checks that every quote is really
// in its source, every quote is answered by the spec or marked out of scope, and every rule, fact
// and write says which quote asked for it. A model writes the links; code checks them.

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

const loose = (text) =>
  text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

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
  const texts = new Map();
  for (const source of intent.sources) {
    const full = inside(root, source);
    if (!full || !statSync(full, { throwIfNoEntry: false })) {
      say(
        'MISSING SOURCE',
        `${source} is not in the repo; save what was asked for there`,
      );
      continue;
    }
    if (TEXT.has(extname(source).toLowerCase()))
      texts.set(source, loose(readFileSync(full, 'utf8')));
  }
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
      `${spec.feature}: no intent block; save what was asked for under intent/${spec.feature}/ and quote it`,
    ];
  const cited = citedBy(spec);
  const lines = [];
  for (const q of intent.quotes ?? []) {
    const answer = q.out
      ? `out of scope: ${q.out}`
      : (cited.get(q.id) ?? []).join(', ') || 'NOTHING';
    lines.push(
      `${q.id} "${q.text}"${q.paraphrase ? ' (paraphrase)' : ''} -> ${answer}`,
    );
  }
  return [...lines, ...intentProblems(root, spec).map((p) => p.line)];
}
