// attest init: pins the release this attest names and offers the plugin to teammates. It checks
// everything first and writes last, .claude/settings.json before attest.json, each through a
// temporary file and a rename, so a refusal or a crash never leaves half a setup behind.
import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { loadConfig } from './config.mjs';
import { note, problem } from './util.mjs';
import { DEFAULT_SOURCE } from './vendor.mjs';

const TEAM = {
  enabledPlugins: { 'attest@attest': true },
  extraKnownMarketplaces: {
    attest: { source: { source: 'github', repo: 'pratikbodkhe/attest' } },
  },
};

const isObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const git = (cwd, ...args) =>
  spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });

// The commit a release tag points at in the attest repository: undefined when there is no such
// release, null when the repository cannot be reached. The tag goes to git as an argument.
export const releaseCommit = (cwd, tag) => {
  const found = git(
    cwd,
    'ls-remote',
    '--tags',
    DEFAULT_SOURCE,
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  );
  if (found.status !== 0) return null;
  const refs = Object.fromEntries(
    found.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t').reverse()),
  );
  // An annotated tag points at a tag object; the commit is the peeled ^{} line.
  const commit = refs[`refs/tags/${tag}^{}`] ?? refs[`refs/tags/${tag}`];
  return /^[0-9a-f]{40}$/.test(commit ?? '') ? commit : undefined;
};

export const writeAtomic = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.attest-${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(temp, text, { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
};

const refuse = (line) => [problem('INIT REFUSED', line)];
const notRelease = (tag) =>
  refuse(
    `attest init: plugin ${tag} is not a release. Update the attest plugin and run init again.`,
  );
export const invalid = (why) => [
  problem('INVALID', `INVALID attest.json: ${why}. A person must fix it.`),
];

// The settings with the attest marketplace and plugin added where missing, and a line for each
// attest entry a person set to something else, which stays as it is.
const teamSettings = (text) => {
  let settings;
  try {
    settings = text === undefined ? {} : JSON.parse(text);
  } catch (error) {
    return { bad: error.message };
  }
  if (!isObject(settings)) return { bad: 'it is not an object' };
  const merged = { ...settings };
  const kept = [];
  for (const [key, [name, value]] of [
    ['enabledPlugins', ['attest@attest', true]],
    ['extraKnownMarketplaces', ['attest', TEAM.extraKnownMarketplaces.attest]],
  ]) {
    if (merged[key] !== undefined && !isObject(merged[key]))
      return { bad: `${key} is not an object` };
    const own = merged[key]?.[name];
    if (own === undefined) merged[key] = { ...merged[key], [name]: value };
    else if (JSON.stringify(own) !== JSON.stringify(value))
      kept.push(`kept your setting: ${key}.${name} = ${JSON.stringify(own)}`);
  }
  return { merged, kept };
};

export function init(start, version) {
  const top = git(start, 'rev-parse', '--show-toplevel');
  if (top.status !== 0)
    return refuse('attest init needs a git repository. Run git init first.');
  const root = top.stdout.trim();
  const tag = `v${version}`;
  if (!/^\d+\.\d+\.\d+$/.test(version)) return notRelease(tag);

  const settingsFile = join(root, '.claude', 'settings.json');
  // A linked .claude would carry the write out of the repository, into ~/.claude or anywhere.
  for (const path of [join(root, '.claude'), settingsFile])
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      return refuse(
        `attest init changed nothing: ${path.slice(root.length + 1)} is a link to somewhere else. Replace it with a real ${path === settingsFile ? 'file' : 'folder'} and run attest init again.`,
      );
  const before = existsSync(settingsFile)
    ? readFileSync(settingsFile, 'utf8')
    : undefined;
  const { bad, merged, kept } = teamSettings(before);
  if (bad)
    return refuse(
      `attest init changed nothing: .claude/settings.json is not valid JSON (${bad}). Fix it and run attest init again.`,
    );
  const after = `${JSON.stringify(merged, null, 2)}\n`;
  const changed =
    before === undefined ||
    JSON.stringify(JSON.parse(before)) !== JSON.stringify(merged);

  const configFile = join(root, 'attest.json');
  if (existsSync(configFile)) {
    let config;
    try {
      config = loadConfig(root);
    } catch (error) {
      return invalid(error.invalidPath ? error.message : 'not JSON');
    }
    if (changed) writeAtomic(settingsFile, after);
    return [
      ...kept.map(note),
      note(
        config.pin
          ? `attest.json pins ${config.pin.tag}`
          : `attest.json has no pin. A person runs: npx -y github:pratikbodkhe/attest pin ${tag}`,
      ),
    ];
  }

  const commit = releaseCommit(root, tag);
  if (commit === null)
    return refuse(
      `attest init needs the network once to look up attest ${tag}. Nothing was written.`,
    );
  if (!commit) return notRelease(tag);

  if (changed) writeAtomic(settingsFile, after);
  writeAtomic(
    configFile,
    `${JSON.stringify({ pin: { tag, commit } }, null, 2)}\n`,
  );
  return [
    ...kept.map(note),
    note(`attest.json written at ${root}`),
    note(
      'Next: commit attest.json and .claude/settings.json, then save what you want built in intent/<feature>/request.md and run attest next.',
    ),
    note('In Claude Code, /attest:spec-grill does this with you.'),
  ];
}
