import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { loadAxes } from './config.mjs';
import { generateIds } from './spec.mjs';
import { filled, inside, invalid, problem } from './util.mjs';

// The judge answers one question per case: does its test check what the spec says the person
// sees? A model answers it, as the test-judge subagent in the project's own Claude Code session;
// attest never calls a model itself. Code decides which cases need a verdict, hands the judge
// everything it needs, records each verdict with a hash of what was judged, and treats a verdict
// as stale the moment the case, its quotes or its test change.

export const VERDICTS = ['match', 'partial', 'mismatch'];
const MAX_LINES = 120;

export const judgementPath = (feature) => `spec/judgements/${feature}.json`;

const sha1 = (text) => createHash('sha1').update(text).digest('hex');

/**
 * A test's source without its layout: whitespace, comments and trailing commas outside strings do
 * not count, so a formatter re-wrapping a file keeps every verdict,
 * while any change to what a test does or checks makes it stale.
 */
export function layoutFree(source) {
  if (source === null || source === undefined) return source;
  let out = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== c)
        j += source[j] === '\\' ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j;
    } else if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (c === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2);
      if (i === -1) break;
      i++;
    } else if (/\s/.test(c)) {
      // A space between two word characters is kept, so `return x` never becomes `returnx`.
      const prev = out.at(-1);
      let j = i;
      while (j + 1 < source.length && /\s/.test(source[j + 1])) j++;
      if (/\w/.test(prev ?? '') && /\w/.test(source[j + 1] ?? '')) out += ' ';
      i = j;
    } else out += c;
  }
  return out.replace(/,([)\]}])/g, '$1');
}

// The end of a call that opens at text[open] === '(', skipping strings and comments.
function callEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++)
        if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? text.length : close + 1;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

/** A test file with every test call taken out: its helpers, constants and setup. */
function withoutTests(text) {
  const starts = /\b(?:it|test)(?:\.(?!each\b)\w+)*(\.each\s*)?\(/g;
  let out = '';
  let from = 0;
  for (let m; (m = starts.exec(text)); ) {
    if (m.index < from) continue;
    let end = callEnd(text, m.index + m[0].length - 1);
    // test.each(table)(title, fn): the second call is part of the test too.
    if (m[1]) {
      const next = /^\s*\(/.exec(text.slice(end));
      if (next) end = callEnd(text, end + next[0].length - 1);
    }
    out += text.slice(from, m.index);
    from = end;
    starts.lastIndex = end;
  }
  return out + text.slice(from);
}

const sharedCache = new Map();

/**
 * What every test in a file relies on besides its own body: the file's helpers, constants and
 * setup, and the local files it requires or imports, layout aside. A change there makes each
 * verdict on that file's tests stale, since the tests may now check something else.
 */
export function sharedCode(root, file) {
  const path = inside(root, file);
  if (!path || !existsSync(path)) return null;
  const key = path;
  if (sharedCache.has(key)) return sharedCache.get(key);
  const text = readFileSync(path, 'utf8');
  const parts = [layoutFree(withoutTests(text))];
  const local = /(?:require\(\s*|from\s+|import\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;
  for (let m; (m = local.exec(text)); ) {
    for (const candidate of [
      m[2],
      `${m[2]}.js`,
      `${m[2]}.mjs`,
      `${m[2]}.cjs`,
      `${m[2]}.ts`,
    ]) {
      const dep = join(dirname(path), candidate);
      if (
        inside(root, relativeTo(root, dep)) &&
        existsSync(dep) &&
        !dep.endsWith('/')
      ) {
        try {
          parts.push(`${candidate}\n${layoutFree(readFileSync(dep, 'utf8'))}`);
          break;
        } catch {}
      }
    }
  }
  const digest = sha1(parts.join('\n'));
  sharedCache.set(key, digest);
  return digest;
}

const relativeTo = (root, full) => full.slice(root.length + 1);

/** Specs the judge looks at: those with intent, and those requireJudge names by tier or feature. */
export const judged = (config, spec) =>
  Boolean(spec.intent) ||
  config.requireJudge.has(spec.tier) ||
  config.requireJudge.has(spec.feature);

const literal = (title, quote) =>
  `${quote}${title.replace(/\\/g, '\\\\').split(quote).join(`\\${quote}`)}${quote}`;

/** The source of the test a ref names: from its line to the brace that closes its body. */
export function testSource(root, ref) {
  const [file, ...names] = ref.split(' > ');
  const path = inside(root, file);
  if (!path || !existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  const title = names.at(-1) ?? '';
  let at = -1;
  for (const quote of ["'", '"', '`']) {
    const found = text.search(
      new RegExp(
        `\\b(?:it|test)(?:\\.\\w+)*\\(\\s*${literal(title, quote).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
      ),
    );
    if (found !== -1) {
      at = found;
      break;
    }
  }
  let start = text.lastIndexOf('\n', at) + 1;
  // A table test prints its title with the row filled in: match it against each template, and
  // show the table too, since its rows are part of what the test checks.
  let fallback;
  if (at === -1) {
    const tables = /\b(?:it|test)(?:\.\w+)*\.each\s*\(/g;
    for (let m; (m = tables.exec(text)); ) {
      const rest = text.slice(m.index);
      const tpl = /\)\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(rest);
      if (!tpl) continue;
      const template = tpl[2].replace(/\\(.)/g, '$1');
      const pattern = new RegExp(
        `^${template
          .split(/%[sdifjop#]|\$\w+/)
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('(.+?)')}$`,
      );
      const filled = pattern.exec(title);
      if (!filled) continue;
      // Several tables can share a template; the right one holds the row the title was filled from.
      const rows = rest.slice(0, tpl.index);
      const holds = filled.slice(1).every((value) => rows.includes(value));
      if (holds || fallback === undefined)
        fallback = {
          start: text.lastIndexOf('\n', m.index) + 1,
          at: m.index + tpl.index + tpl[0].length,
        };
      if (holds) break;
    }
  }
  if (at === -1 && fallback) ({ start, at } = fallback);
  if (at === -1) return null;
  let depth = 0;
  let opened = false;
  let quote = null;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{') {
      depth++;
      opened = true;
    } else if (c === '}' && --depth === 0 && opened) {
      // Go on to the parenthesis that closes the test call (past a trailing comma or a timeout
      // argument on its own line), so a re-wrapped test reads the same.
      const close = /^[\s,]*(?:\d+[\s,]*)?\)/.exec(text.slice(i + 1));
      if (close) i += close[0].length;
      const end = text.indexOf('\n', i);
      const lines = text
        .slice(start, end === -1 ? text.length : end)
        .split('\n');
      return lines.length > MAX_LINES
        ? [
            ...lines.slice(0, MAX_LINES),
            `... (${lines.length - MAX_LINES} more lines in ${file})`,
          ].join('\n')
        : lines.join('\n');
    }
  }
  return null;
}

// What a case id asks, in words, from the spec element or axis behind it.
export function caseText(spec, axes, id) {
  const [kind, rest] = [id.slice(0, 1), id.slice(2)];
  if (kind === 'R') return spec.rules.find((r) => r.id === rest)?.ears;
  if (kind === 'F') {
    const [fact, place] = rest.split('@');
    const [surface, state] = place.split(':');
    return `${fact} in the ${state} state on ${surface}`;
  }
  if (kind === 'W') {
    const [write, failure] = rest.split(':');
    return `saving ${write} fails with ${failure}`;
  }
  if (kind === 'X') return axes.find((a) => a.id === rest)?.question;
  if (kind === 'D') return `with dependencies ${rest.replace(/\+/g, ', ')}`;
  return id;
}

export function quotesOf(spec, id) {
  const quotes = new Map(
    (spec.intent?.quotes ?? []).map((q) => [q.id, q.text]),
  );
  const [kind, rest] = [id.slice(0, 1), id.slice(2)];
  const elementId =
    kind === 'F'
      ? rest.split('@')[0]
      : kind === 'W'
        ? rest.split(':')[0]
        : rest;
  const element = { R: spec.rules, F: spec.facts, W: spec.writes }[kind]?.find(
    (e) => e.id === elementId,
  );
  const ids = [...(spec.cases?.[id]?.from ?? []), ...(element?.from ?? [])];
  return [...new Set(ids)]
    .filter((q) => quotes.has(q))
    .map((q) => quotes.get(q));
}

export function readJudgements(root, feature) {
  const file = join(root, judgementPath(feature));
  if (!existsSync(file)) return { feature, cases: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    // Every verdict is one attest knows, with its reason and the hash of what was judged.
    if (
      parsed?.cases &&
      typeof parsed.cases === 'object' &&
      !Array.isArray(parsed.cases) &&
      Object.values(parsed.cases).every(
        (v) =>
          VERDICTS.includes(v?.verdict) &&
          filled(v.reason) &&
          /^[0-9a-f]{40}$/.test(v.hash ?? ''),
      ) &&
      (parsed.sameAgent === undefined ||
        (Array.isArray(parsed.sameAgent) &&
          parsed.sameAgent.every(
            (id) => typeof id === 'string' && /^\S+$/.test(id),
          )))
    )
      return parsed;
  } catch {}
  throw invalid(judgementPath(feature), 'malformed');
}

/** Every case of a judged spec that names tests, with what the judge needs and its verdict state. */
export function judgeTasks(ctx, spec) {
  const axes = loadAxes(ctx);
  const saved = readJudgements(ctx.root, spec.feature).cases;
  return generateIds(spec, axes)
    .filter((id) => spec.cases?.[id]?.tests?.length && !spec.cases[id].waiver)
    .map((id) => {
      const task = {
        feature: spec.feature,
        id,
        asks: caseText(spec, axes, id) ?? id,
        quotes: quotesOf(spec, id),
        sees: spec.cases[id].sees ?? null,
        tests: spec.cases[id].tests.map((ref) => ({
          ref,
          source: testSource(ctx.root, ref),
        })),
      };
      const hash = sha1(
        JSON.stringify({
          ...task,
          tests: task.tests.map((t) => ({
            ...t,
            source: layoutFree(t.source),
            shared: sharedCode(ctx.root, t.ref.split(' > ')[0]),
          })),
        }),
      );
      const verdict = saved[id];
      return {
        ...task,
        hash,
        state: !verdict
          ? 'missing'
          : verdict.hash !== hash
            ? 'stale'
            : verdict.verdict,
        reason: verdict?.hash === hash ? verdict.reason : null,
      };
    });
}

/** attest judge <feature> <case> --verdict --reason: records a verdict on the case as it is now. */
export function recordVerdict(ctx, spec, id, verdict, reason) {
  const fail = (text) => [
    problem(
      'JUDGE REFUSED',
      `JUDGE REFUSED ${spec.feature} ${id}: ${text}`,
      spec.feature,
      id,
    ),
  ];
  if (!VERDICTS.includes(verdict))
    return fail(`--verdict must be ${VERDICTS.join(', ')}`);
  if (!filled(reason))
    return fail('--reason must say what the test checks and what it misses');
  const task = judgeTasks(ctx, spec).find((t) => t.id === id);
  if (!task) return fail('not a case of this spec that names a test');
  const file = join(ctx.root, judgementPath(spec.feature));
  const all = readJudgements(ctx.root, spec.feature);
  all.cases[id] = {
    verdict,
    reason: reason.trim(),
    hash: task.hash,
    at: new Date().toISOString(),
  };
  all.cases = Object.fromEntries(
    Object.entries(all.cases).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  return [{ line: `recorded ${verdict} for ${spec.feature} ${id}` }];
}

/** attest same-agent <step id>: a person chose to let the agent that wrote the code do a fresh-agent step. */
export function recordSameAgent(root, step) {
  const all = readJudgements(root, step.feature);
  all.sameAgent = [...new Set([...(all.sameAgent ?? []), step.id])].sort();
  const file = join(root, judgementPath(step.feature));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  return [
    { line: `recorded that the same agent does ${step.feature} ${step.id}` },
  ];
}

export const sameAgentLines = (root, feature) =>
  (readJudgements(root, feature).sameAgent ?? []).map(
    (id) =>
      `SAME AGENT ${feature} ${id}: done by the agent that wrote the code, a person chose to continue`,
  );

/** The tasks as the judge reads them. */
export function taskLines(tasks) {
  if (!tasks.length)
    return ['nothing to judge: every judged case has a current verdict'];
  const lines = [];
  for (const t of tasks) {
    lines.push(`${t.feature} ${t.id} (${t.state})`, `  the case: ${t.asks}`);
    for (const q of t.quotes) lines.push(`  asked for: "${q}"`);
    lines.push(`  the person sees: ${t.sees ?? '(not written)'}`);
    for (const { ref, source } of t.tests) {
      lines.push(`  test: ${ref}`);
      lines.push(
        ...(source ?? '(source not found: open the file)')
          .split('\n')
          .map((l) => `    | ${l}`),
      );
    }
    lines.push(
      `  record: attest judge ${t.feature} ${t.id} --verdict match|partial|mismatch --reason "<what it checks and misses>"`,
      '',
    );
  }
  return lines;
}

/** Gate problems for a spec requireJudge names, under --merge. */
export function judgeProblems(ctx, spec) {
  if (
    !ctx.config.requireJudge.has(spec.tier) &&
    !ctx.config.requireJudge.has(spec.feature)
  )
    return [];
  return judgeTasks(ctx, spec).flatMap((t) => {
    if (t.state === 'missing' || t.state === 'stale')
      return [
        problem(
          'NOT JUDGED',
          `NOT JUDGED ${t.feature} ${t.id}: ${t.state === 'stale' ? 'the case or its test changed since the verdict' : 'no verdict yet'}; run the test-judge agent`,
          t.feature,
          t.id,
        ),
      ];
    if (t.state === 'match') return [];
    const code = t.state === 'partial' ? 'JUDGED PARTIAL' : 'JUDGED MISMATCH';
    return [
      problem(
        code,
        `${code} ${t.feature} ${t.id}: ${t.reason}`,
        t.feature,
        t.id,
      ),
    ];
  });
}
