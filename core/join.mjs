import { readFileSync } from 'fs';
import { join as at, resolve } from 'path';
import { writeAtomic } from './init.mjs';
import { wellFormed } from './proof.mjs';
import receipts from './receipts.cjs';
import { isFile, note, problem } from './util.mjs';

const VERSIONS = 'attest-versions.json';
const KINDS = [
  { file: 'receipts.json', field: 'files', valid: wellFormed },
  {
    file: 'sabotage.json',
    field: 'cases',
    valid: (cases) =>
      Array.isArray(cases) &&
      cases.every(
        (c) => typeof c?.feature === 'string' && typeof c.name === 'string',
      ),
  },
];
const read = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};

// Puts the parts of a run that was split over machines together. Every part is checked before anything is signed
// again, so a joined result is never trusted more than the one its machine recorded.
export function join(root, folders) {
  const key = receipts.signingKey();
  const problems = [];
  const invalid = (line) => problems.push(problem('INVALID', line));
  for (const folder of folders)
    if (!KINDS.some(({ file }) => isFile(resolve(folder, file))))
      invalid(`INVALID ${folder}: holds no receipts.json and no sabotage.json`);
  const versions = [];
  const [files, cases] = KINDS.map(({ file, field, valid }) => {
    const given = folders.filter((f) => isFile(resolve(f, file)));
    const from = new Map();
    const entries = [];
    for (const folder of given) {
      const path = at(folder, file);
      const part = read(resolve(path));
      if (!valid(part?.[field])) {
        invalid(`INVALID ${path}: malformed`);
        continue;
      }
      if (key && !receipts.signed(key, part, field)) {
        problems.push(
          problem(
            'UNSIGNED RECEIPTS',
            `UNSIGNED RECEIPTS ${path}: not signed with the receipt key, so a test run did not write it`,
          ),
        );
        continue;
      }
      for (const [id, entry] of Object.entries(part[field])) {
        const name =
          field === 'files' ? id : `${entry.feature} > ${entry.name}`;
        if (from.has(name))
          invalid(`INVALID ${path}: ${name} is also in ${from.get(name)}`);
        from.set(name, folder);
        entries.push([name, entry]);
      }
      if (field === 'files')
        versions.push(
          ...Object.entries(read(resolve(folder, VERSIONS)) ?? {}).filter(
            ([name]) => Object.hasOwn(part.files, name),
          ),
        );
    }
    return given.length ? entries : undefined;
  });
  if (problems.length) return problems;

  const save = (file, body) =>
    writeAtomic(at(root, '.receipts', file), JSON.stringify(body));
  const sign = (field, body) => ({
    [field]: body,
    ...(key && { sig: receipts.signatureOf(key, body) }),
  });
  if (files) {
    save('receipts.json', sign('files', Object.fromEntries(files)));
    save(VERSIONS, Object.fromEntries(versions));
  }
  if (cases)
    save(
      'sabotage.json',
      sign(
        'cases',
        cases.map(([, c]) => c),
      ),
    );
  const tests = (files ?? []).reduce((n, [, f]) => n + f.tests.length, 0);
  return [
    note(
      `joined ${tests} tests from ${files?.length ?? 0} files and ${cases?.length ?? 0} sabotage verdicts`,
    ),
  ];
}
