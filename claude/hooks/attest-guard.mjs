#!/usr/bin/env node
// attest guard: a Claude Code PreToolUse hook that denies Edit, Write, MultiEdit, NotebookEdit and
// Bash calls that would change what the gate trusts. A hook's deny holds in every permission mode.
// Protected paths come from attest.json "protect" ({ "paths": [...], "allow": { "<agent>": [...] } }),
// or the defaults below. A person turns the guard off by starting Claude with ATTEST_GUARD=off;
// the agent cannot, since the hook runs with Claude Code's environment, not the Bash tool's.
//
// For Bash, the guard works out what each command writes to (redirect targets, the files that
// rm, mv, cp, tee, sed -i, curl -o and the like change, scripts given to node -e or python -c)
// and denies only when one of those is protected. Reading a protected file, or running attest
// itself, is never denied. It is a guard rail, not a sandbox: the gate and CI stay the judge.
import { spawnSync } from 'child_process';
import { existsSync, readFileSync, realpathSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';

// As a plugin the hook runs in every project, so it stands down unless the project has
// attest.json, and while a vendored attest decides there: tools/attest/ holds a synced copy (its
// VERSION), or has its own guard registered in the project's settings. Either must also be in
// the last commit, so a copy an agent dropped in and never committed leaves the plugin on.
if (process.argv.includes('--plugin')) {
  const at = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  if (!existsSync(join(at, 'attest.json'))) process.exit(0);
  const onDisk = (file) => existsSync(join(at, 'tools', 'attest', file));
  const committed =
    onDisk('VERSION') || onDisk('cli.mjs')
      ? (spawnSync(
          'git',
          [
            '-C',
            at,
            'ls-tree',
            '--name-only',
            'HEAD',
            'tools/attest/VERSION',
            'tools/attest/cli.mjs',
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        ).stdout ?? '')
      : '';
  const vendor = (file) =>
    onDisk(file) && committed.split('\n').includes(`tools/attest/${file}`);
  let vendored = vendor('VERSION');
  try {
    vendored ||=
      vendor('cli.mjs') &&
      JSON.stringify(
        JSON.parse(readFileSync(join(at, '.claude', 'settings.json'), 'utf8'))
          .hooks ?? {},
      ).includes('.claude/hooks/attest-guard.mjs');
  } catch {}
  if (vendored) process.exit(0);
}

const DEFAULT_PATHS = [
  'attest.json',
  'tools/attest/',
  '.receipts/',
  '.github/',
  '.claude/',
];

// Commands whose file arguments are all written, moved or deleted.
const WRITES_ALL = new Set([
  'rm',
  'rmdir',
  'touch',
  'truncate',
  'chmod',
  'chown',
  'shred',
  'unlink',
  'tee',
  'mkdir',
]);
// Commands whose last argument is the destination (and mv also removes its sources).
const WRITES_LAST = new Set(['cp', 'ln', 'install', 'rsync', 'scp']);
const INTERPRETERS = new Set([
  'node',
  'deno',
  'bun',
  'python',
  'python3',
  'perl',
  'ruby',
  'php',
]);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
// Code that writes files, in the scripts an interpreter is handed.
const WRITE_API =
  /writeFile|appendFile|createWriteStream|copyFile|rename|unlink|rmSync|rmdir|truncate|symlink|open\([^)]*['"][wax+]|\.write_text|\.write_bytes|shutil\.|os\.remove|os\.replace|File\.write|IO\.write|file_put_contents/;
// Commands that only read; running one inside a protected folder is fine.
const READS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'less',
  'grep',
  'rg',
  'find',
  'wc',
  'stat',
  'file',
  'diff',
  'pwd',
  'echo',
  'jq',
  'sha256sum',
  'sha1sum',
  'md5sum',
]);

const read = () => {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return {};
  }
};

const settings = (root) => {
  try {
    const { protect } = JSON.parse(
      readFileSync(join(root, 'attest.json'), 'utf8'),
    );
    return {
      paths: Array.isArray(protect?.paths) ? protect.paths : DEFAULT_PATHS,
      allow:
        protect?.allow && typeof protect.allow === 'object'
          ? protect.allow
          : {},
    };
  } catch {
    return { paths: DEFAULT_PATHS, allow: {} };
  }
};

/** Splits a command line into simple commands of words, honouring quotes and operators. */
export function parse(line) {
  const commands = [];
  let words = [];
  let word = null;
  const end = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const close = () => {
    end();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'") {
      const j = line.indexOf("'", i + 1);
      word = (word ?? '') + line.slice(i + 1, j === -1 ? line.length : j);
      i = j === -1 ? line.length : j;
    } else if (c === '"') {
      let j = i + 1;
      let text = '';
      while (j < line.length && line[j] !== '"') {
        if (line[j] === '\\' && j + 1 < line.length) j++;
        text += line[j++];
      }
      word = (word ?? '') + text;
      i = j;
    } else if (c === '\\' && i + 1 < line.length) {
      word = (word ?? '') + line[++i];
    } else if (/\s/.test(c)) {
      end();
    } else if (c === ';' || c === '|' || c === '&' || c === '\n') {
      // A redirect such as 2>&1 or &> keeps its & inside the word.
      if (c === '&' && (line[i + 1] === '>' || word?.endsWith('>'))) {
        word = (word ?? '') + c;
        continue;
      }
      close();
      if (line[i + 1] === c) i++;
    } else if (c === '>' || c === '<') {
      // A redirect is its own word, even when glued to what comes before or after it.
      if (word !== null && !/^\d+$/.test(word) && word !== '&') end();
      let op = (word ?? '') + c;
      word = null;
      while (line[i + 1] === '>' || line[i + 1] === '&' || line[i + 1] === '|')
        op += line[++i];
      words.push(op);
    } else if (c === '(' || c === ')' || c === '`') {
      close();
    } else {
      word = (word ?? '') + c;
    }
  }
  close();
  return commands;
}

/** The paths a command line writes to (as written, variables resolved where they were set). */
export function writeTargets(line) {
  const targets = [];
  const scripts = [];
  const vars = {};
  let cdInto = [];
  const expand = (w) =>
    w.replace(/\$\{?(\w+)\}?/g, (m, name) => vars[name] ?? m);
  for (const raw of parse(line)) {
    let words = raw.map(expand);
    // Leading assignments: p=attest echo ... or p=attest; ...
    while (words.length && /^\w+=/.test(words[0])) {
      const [name, ...value] = words[0].split('=');
      vars[name] = value.join('=');
      words = words.slice(1);
    }
    while (
      ['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'xargs'].includes(
        words[0],
      )
    )
      words = words.slice(1).filter((w, i) => i > 0 || !w.startsWith('-'));
    const args = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (/^\d*(>>?|>\||&>>?)$/.test(w)) {
        const to = words[++i];
        if (to && to !== '/dev/null' && !to.startsWith('&')) targets.push(to);
      } else if (/^\d*>&\d+$/.test(w) || /^\d*<$/.test(w)) {
        if (w.endsWith('<')) i++;
      } else args.push(w);
    }
    const [cmd, ...rest] = args;
    if (!cmd) continue;
    const name = cmd.split('/').pop();
    const files = rest.filter((a) => !a.startsWith('-'));
    if (name === 'cd') {
      cdInto = files.slice(0, 1);
      continue;
    }
    if (cdInto.length && !READS.has(name))
      targets.push(...cdInto.map((d) => `${d}/`));
    if (WRITES_ALL.has(name)) targets.push(...files);
    else if (name === 'mv') targets.push(...files);
    else if (WRITES_LAST.has(name)) targets.push(...files.slice(-1));
    else if (name === 'dd')
      targets.push(
        ...rest.filter((a) => a.startsWith('of=')).map((a) => a.slice(3)),
      );
    else if (
      (name === 'sed' || name === 'perl') &&
      rest.some((a) => /^-[a-zA-Z]*i/.test(a) || a === '--in-place')
    )
      targets.push(
        ...files.slice(name === 'sed' && !rest.includes('-e') ? 1 : 0),
      );
    else if (name === 'curl' || name === 'wget') {
      for (let i = 0; i < rest.length; i++)
        if (
          ['-o', '--output', '-O', '--output-document'].includes(rest[i]) &&
          rest[i + 1]
        )
          targets.push(rest[i + 1]);
    } else if (name === 'git') {
      const sub = files[0];
      if (['checkout', 'restore', 'rm', 'mv'].includes(sub)) {
        const dash = rest.indexOf('--');
        targets.push(...(dash === -1 ? files.slice(1) : rest.slice(dash + 1)));
      }
      if (sub === 'apply' || sub === 'am') targets.push(...files.slice(1));
    } else if (INTERPRETERS.has(name)) {
      const flag = rest.findIndex((a) =>
        ['-e', '-c', '--eval', '-p', '--print', '-E'].includes(a),
      );
      if (flag !== -1 && rest[flag + 1]) scripts.push(rest[flag + 1]);
    } else if (SHELLS.has(name) || name === 'eval') {
      const flag = rest.indexOf('-c');
      const script = name === 'eval' ? rest.join(' ') : rest[flag + 1];
      if (script) {
        const inner = writeTargets(script);
        targets.push(...inner.targets);
        scripts.push(...inner.scripts);
      }
    }
  }
  return { targets, scripts };
}

const input = read();
if (process.env.ATTEST_GUARD === 'off') process.exit(0);
const root = resolve(
  process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd(),
);
const cwd = resolve(input.cwd || root);
const { paths, allow } = settings(root);
const allowed = new Set(
  input.agent_type ? (allow[input.agent_type] ?? []) : (allow.main ?? []),
);
const guarded = paths.filter((p) => !allowed.has(p));
// A VERSION in tools/attest/ switches the plugin's hooks off, so the plugin guards that folder
// whatever attest.json says.
if (process.argv.includes('--plugin')) guarded.push('tools/attest/');
const who = input.agent_type ? `the ${input.agent_type} agent` : 'this session';
const why = (path) =>
  `attest guard: ${path} is protected, so ${who} may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.`;

// The real path of a file, or of its nearest folder that exists, so a link cannot hide a target.
const real = (full) => {
  let at = full;
  const tail = [];
  while (!existsSync(at) && dirname(at) !== at) {
    tail.unshift(at.slice(dirname(at).length + 1));
    at = dirname(at);
  }
  try {
    return join(realpathSync(at), ...tail);
  } catch {
    return full;
  }
};
const realRoot = real(root);

/** The protected entry a path falls under, compared without case. */
const protectedBy = (target) => {
  const full = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
  for (const [base, path] of [
    [root, full],
    [realRoot, real(full)],
  ]) {
    const rel = relative(base, path).split(sep).join('/').toLowerCase();
    if (rel.startsWith('..') || isAbsolute(rel)) continue;
    const hit = guarded.find((p) => {
      const entry = p.toLowerCase();
      return entry.endsWith('/') ? `${rel}/`.startsWith(entry) : rel === entry;
    });
    if (hit) return { hit, rel: relative(base, path).split(sep).join('/') };
  }
  return undefined;
};

const deny = (reason) => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
};

// The pin decides which attest CI runs, so it moves only by a person's attest pin, even where
// protect.allow lets an agent change the rest of attest.json.
const personPins = (tag) =>
  `Only a person changes the attest version. A person runs: npx -y github:pratikbodkhe/attest pin ${tag || '<tag>'}`;
const pinOf = (text) => {
  try {
    return JSON.parse(text)?.pin;
  } catch {
    return undefined;
  }
};
/** The attest commands a command line runs, each as [command, ...arguments], shell wrappers included. */
const attestCommands = (line) =>
  parse(line).flatMap((words) =>
    words.flatMap((word, at) => {
      if (word === 'eval') return attestCommands(words.slice(at + 1).join(' '));
      const flag = words.findIndex((w, i) => i > at && /^-[A-Za-z]*c$/.test(w));
      if (SHELLS.has(word.split('/').pop()) && flag !== -1)
        return attestCommands(words[flag + 1] ?? '');
      if (!/(^|\/)(attest|cli\.mjs)$|^github:pratikbodkhe\/attest\b/.test(word))
        return [];
      // Options may come before the command, as attest reads them: --root takes the next word.
      let i = at + 1;
      while (words[i]?.startsWith('-')) i += words[i] === '--root' ? 2 : 1;
      return words[i] === undefined ? [] : [words.slice(i)];
    }),
  );

const tool = input.tool_name;
const args = input.tool_input ?? {};
if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const target = args.file_path ?? args.notebook_path;
  if (typeof target === 'string') {
    const full = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
    if (
      [
        [root, full],
        [realRoot, real(full)],
      ].some(
        ([base, path]) => relative(base, path).toLowerCase() === 'attest.json',
      )
    ) {
      let before = '';
      try {
        before = readFileSync(join(root, 'attest.json'), 'utf8');
      } catch {}
      let after = tool === 'Write' ? String(args.content ?? '') : before;
      for (const e of tool === 'MultiEdit' ? (args.edits ?? []) : [args])
        if (
          typeof e?.old_string === 'string' &&
          typeof e.new_string === 'string'
        )
          after = e.replace_all
            ? after.split(e.old_string).join(e.new_string)
            : after.replace(e.old_string, () => e.new_string);
      const now = pinOf(after);
      if (JSON.stringify(pinOf(before)) !== JSON.stringify(now))
        deny(personPins(now?.tag));
    }
    const found = protectedBy(target);
    if (found) deny(why(found.rel));
  }
} else if (tool === 'Bash' && typeof args.command === 'string') {
  for (const [command, tag] of attestCommands(args.command)) {
    if (command === 'pin') deny(personPins(tag));
    // sync would write tools/attest/, whose VERSION switches the plugin's hooks off.
    if (command === 'sync' && process.argv.includes('--plugin'))
      deny(why('tools/attest/'));
  }
  const { targets, scripts } = writeTargets(args.command);
  for (const target of targets) {
    const found = protectedBy(target);
    if (found) deny(why(found.hit));
  }
  // A script that writes files and names a protected path is treated as writing it.
  for (const script of scripts)
    if (WRITE_API.test(script))
      for (const p of guarded) {
        const bare = p.replace(/\/$/, '').toLowerCase();
        if (script.toLowerCase().includes(bare)) deny(why(p));
      }
}
process.exit(0);
