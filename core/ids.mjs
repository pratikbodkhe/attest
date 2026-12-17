import { readFileSync } from 'fs';
import receipts from './receipts.cjs';
import { loadAxes } from './config.mjs';
import { notRunFix } from './proof.mjs';
import { generateIds } from './spec.mjs';
import { inside, invalid, invalidProblem, isFile, problem } from './util.mjs';

const FUNCTION_FILE = /\.(py|swift|kt|java)$/;

export const functionForm = (id) => id.replace(/[^A-Za-z0-9]/g, '_');

export const carries = (id, file, name) => {
  if (!FUNCTION_FILE.test(file)) return name.startsWith(`[${id}]`);
  const cut = name.search(/[([]/);
  const fn = (cut === -1 ? name : name.slice(0, cut)).replace(/^test_/, '');
  const form = functionForm(id);
  return fn === form || fn.startsWith(`${form}__`);
};

const unquote = (text) => text.replace(/\\(.)/g, '$1');

/** Titles of the tests in a source text as written, a table test's with its %s placeholders. */
export const testTitles = (source) =>
  [
    ...source.matchAll(
      /\b(?:it|test)(?:\.(?:only|skip|concurrent|failing))?(\.each\([\s\S]*?\))?\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)\2/g,
    ),
  ].map(([, table, , title]) => ({ table: !!table, title: unquote(title) }));

// Quoted text stays, so a // or a glob inside it is no comment; in a function file it cannot declare a test.
const withoutComments = (text, functionFile) =>
  text.replace(
    /("""|''')[\s\S]*?\1|(["'`])(?:\\.|(?!\2)[^\\\n])*\2|\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*|^[ \t]*#.*/gm,
    (part, _triple, quote) =>
      quote && (quote === '`' || !functionFile) ? part : '',
  );

/** How many tests in a source text carry the case id: declared, not named in a comment or a text. */
export const marksIn = (id, file, source) => {
  const functionFile = FUNCTION_FILE.test(file);
  const text = withoutComments(source, functionFile);
  if (!functionFile)
    return testTitles(text).filter((t) => carries(id, file, t.title)).length;
  const declared = new RegExp(
    `(?<![A-Za-z0-9_])(?:def|func|fun|void)\\s+\`?(?:test_)?${functionForm(id)}(?=__|[(\`])`,
    'g',
  );
  return (text.match(declared) ?? []).length;
};

const sameName = (ids, files) => {
  if (!files.some((file) => FUNCTION_FILE.test(file))) return null;
  const forms = ids.map(functionForm);
  const clash = (a, b) =>
    a === b || a.startsWith(`${b}__`) || b.startsWith(`${a}__`);
  const first = forms.findIndex((a, i) =>
    forms.some((b, j) => j > i && clash(a, b)),
  );
  if (first === -1) return null;
  const second = forms.findIndex((b, j) => j > first && clash(forms[first], b));
  return `${ids[first]} and ${ids[second]} are the same name in a function`;
};

export const unlinked = (spec, ids) =>
  ids.filter(
    (id) => !spec.cases?.[id]?.waiver && !spec.cases?.[id]?.tests?.length,
  );

export function linkTests(ctx, spec, ids, rel) {
  const open = spec.testFiles ? unlinked(spec, ids) : [];
  if (!open.length) return { spec, lines: [] };
  const { root } = ctx;
  const lines = spec.testFiles
    .filter((file) => {
      const path = inside(root, file);
      const receipt = path && ctx.receipts?.files?.[file];
      return !(
        receipt &&
        isFile(path) &&
        receipt.sha1 === receipts.sha1(readFileSync(path)) &&
        receipt.tree === (ctx.tree ??= receipts.treeOf(root, ctx.config.tree))
      );
    })
    .map((file) =>
      problem(
        'NOT RUN',
        `NOT RUN ${spec.feature} ${file}: run ${notRunFix(`${file} > x`)}`,
        spec.feature,
        null,
        file,
      ),
    );
  if (lines.length) return { spec, lines };
  const clash = sameName(ids, spec.testFiles);
  if (clash) throw invalid(rel, clash);
  const linked = { ...spec, cases: { ...spec.cases } };
  for (const id of open) {
    const refs = [];
    for (const file of spec.testFiles)
      for (const test of ctx.receipts.files[file].tests ?? []) {
        const fn = FUNCTION_FILE.test(file);
        const name = fn ? test.name : test.title;
        if (typeof name !== 'string' || !carries(id, file, name)) continue;
        const parts = fn ? test.suites : (test.ancestors ?? []);
        const ref = [file, ...(parts ?? []), name].join(' > ');
        if (!refs.includes(ref)) refs.push(ref);
      }
    if (refs.length) linked.cases[id] = { ...spec.cases?.[id], tests: refs };
  }
  return { spec: linked, lines: [] };
}

// The judge, next and report read a spec as the gate linked it; a clash the gate would refuse
// comes back as its INVALID line, so those commands keep working while the gate names it.
export const linkedSpec = (ctx, spec, rel) => {
  if (!spec.testFiles) return { spec, lines: [] };
  ctx.receipts ??= receipts.loadReceipts(ctx.root);
  if (ctx.receipts) ctx.tree ??= receipts.treeOf(ctx.root, ctx.config.tree);
  try {
    return linkTests(ctx, spec, generateIds(spec, loadAxes(ctx)), rel);
  } catch (error) {
    if (!error?.invalidPath) throw error;
    return { spec, lines: [invalidProblem(error, rel)] };
  }
};
