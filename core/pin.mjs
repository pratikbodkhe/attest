// attest pin <tag>: a person moves the attest release this repository runs. It looks the tag up and
// reads every file first, and writes attest.json last through a temporary file and a rename, so a
// refusal or a cut run leaves the old attest.json whole. In a project that still has tools/attest
// it does the whole move, and the pin is written after tools/attest is gone, so a cut move leaves
// the vendored copy in charge and a second run finishes it.
import { existsSync, readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { loadConfig } from './config.mjs';
import { releaseCommit, writeAtomic } from './init.mjs';
import { isRelease, note, problem } from './util.mjs';
import { readVersion } from './vendor.mjs';

const refuse = (line) => [problem('PIN REFUSED', line)];
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const JEST_PATH =
  /(?:<rootDir>\/|\.\/)?tools\/attest\/adapters\/jest\/(setup|reporter)(?:\.c?js)?/g;
const JEST_CONFIGS = [
  'jest.config.js',
  'jest.config.cjs',
  'jest.config.mjs',
  'jest.config.ts',
  'jest.config.json',
];
const VENDORED_HOOK = /\.claude\/hooks\/attest-(guard|stop)\.mjs/;
const HOOK_FILES = [
  '.claude/hooks/attest-guard.mjs',
  '.claude/hooks/attest-stop.mjs',
];
const AGENT = '.claude/agents/test-architect.md';

// Every change the move makes, worked out before any file is touched: [path, new text or null to remove].
function moveFromVendored(root, raw) {
  const at = (path) => join(root, path);
  const read = (path) =>
    existsSync(at(path)) ? readFileSync(at(path), 'utf8') : undefined;
  const changes = [];

  const settingsText = read('.claude/settings.json');
  if (settingsText !== undefined) {
    const settings = JSON.parse(settingsText);
    const hooks = {};
    for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
      const kept = groups.flatMap((g) => {
        const own = (g.hooks ?? []).filter(
          (h) => !VENDORED_HOOK.test(h?.command ?? ''),
        );
        if (own.length === (g.hooks ?? []).length) return [g];
        return own.length ? [{ ...g, hooks: own }] : [];
      });
      if (kept.length) hooks[event] = kept;
    }
    const after = { ...settings, hooks };
    if (!Object.keys(hooks).length) delete after.hooks;
    if (JSON.stringify(after) !== JSON.stringify(settings))
      changes.push(['.claude/settings.json', json(after)]);
  }
  for (const file of HOOK_FILES)
    if (existsSync(at(file))) changes.push([file, null]);
  const agent = read(AGENT);
  if (
    agent !== undefined &&
    agent === read(`tools/attest/claude/agents/test-architect.md`)
  )
    changes.push([AGENT, null]);

  for (const file of JEST_CONFIGS) {
    const text = read(file);
    const after = text?.replace(JEST_PATH, 'attest-jest/$1');
    if (after !== text) changes.push([file, after]);
  }
  const pkgText = read('package.json');
  if (pkgText !== undefined) {
    const pkg = JSON.parse(pkgText.replace(JEST_PATH, 'attest-jest/$1'));
    const { version } = JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          '..',
          'packages',
          'attest-jest',
          'package.json',
        ),
        'utf8',
      ),
    );
    pkg.devDependencies = {
      ...pkg.devDependencies,
      'attest-jest': pkg.devDependencies?.['attest-jest'] ?? `^${version}`,
    };
    if (JSON.stringify(pkg) !== JSON.stringify(JSON.parse(pkgText)))
      changes.push(['package.json', json(pkg)]);
  }

  const allow = raw.protect?.allow;
  if (allow?.['test-architect']) {
    allow['attest:test-architect'] = [
      ...new Set([
        ...(allow['attest:test-architect'] ?? []),
        ...allow['test-architect'],
      ]),
    ];
    delete allow['test-architect'];
  }
  return changes;
}

export function pin(root, tag) {
  const file = join(root, 'attest.json');
  if (!existsSync(file))
    return refuse('attest pin: no attest.json here. Run attest init first.');
  if (!isRelease(tag))
    return refuse(`attest pin: ${tag} is not an attest release`);
  const config = loadConfig(root);
  const commit = releaseCommit(root, tag);
  if (commit === null)
    return refuse(
      `attest pin: could not reach github.com/pratikbodkhe/attest to look up ${tag}`,
    );
  if (!commit) return refuse(`attest pin: ${tag} is not an attest release`);
  const vendored = readVersion(join(root, 'tools', 'attest'));
  if (!vendored && config.pin?.tag === tag && config.pin.commit === commit)
    return [note(`attest ${tag} is already pinned`)];

  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const changes = vendored ? moveFromVendored(root, raw) : [];
  const lines = [];
  for (const [path, text] of changes) {
    if (text === null) rmSync(join(root, path), { force: true });
    else writeAtomic(join(root, path), text);
    lines.push(`${text === null ? 'removed' : 'changed'} ${path}`);
  }
  if (vendored) {
    rmSync(join(root, 'tools', 'attest'), { recursive: true, force: true });
    lines.push('removed tools/attest/', 'changed attest.json');
  }
  writeAtomic(file, json({ ...raw, pin: { tag, commit } }));
  const was = config.pin?.tag ?? vendored?.tag;
  lines.push(
    `pinned attest ${tag}${was ? ` (was ${was})` : ''}. Every receipt and sabotage result is NOT RUN until the tests and sabotage run again.`,
  );
  if (changes.some(([path]) => path === 'package.json'))
    lines.push("Run your package manager's install.");
  if (vendored)
    lines.push(
      `In CI, use the step in https://github.com/pratikbodkhe/attest/blob/main/docs/getting-started.md#8-add-attest-to-ci: it reads the pin and runs git fetch --depth 1 https://github.com/pratikbodkhe/attest ${commit}`,
    );
  return lines.map(note);
}
