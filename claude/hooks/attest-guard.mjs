#!/usr/bin/env node
// attest guard: a Claude Code PreToolUse hook that denies Edit, Write, MultiEdit, NotebookEdit and
// Bash calls that would change what the gate trusts. A hook's deny holds in every permission mode.
// Protected paths come from attest.json "protect" ({ "paths": [...], "allow": { "<agent>": [...] } }),
// or the defaults below. A person turns the guard off by starting Claude with ATTEST_GUARD=off;
// the agent cannot, since the hook runs with Claude Code's environment, not the Bash tool's.
//
// For Bash, the guard works out what each command writes to (redirect targets, the files that
// rm, mv, cp, tee, sed -i, curl -o and the like change, scripts given to node -e or python -c)
// and denies when one of those is protected. It fails closed: a command that names a protected
// path is denied unless it is a known read-only form. A line that names no protected path gets
// exactly the decision of the guard before that rule. It is a guard rail, not a sandbox: the
// gate and CI stay the judge.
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

if (process.env.ATTEST_GUARD === 'off') process.exit(0);
// Claude Code lets the action through when a hook crashes or runs out of time, so a second
// process judges the action, and this one denies unless that process ended with a decision.
if (!process.argv.includes('--judge')) {
  const { status, stdout } = spawnSync(
    process.execPath,
    ['--max-old-space-size=512', ...process.argv.slice(1), '--judge'],
    {
      stdio: ['inherit', 'pipe', 'inherit'],
      timeout: 10000,
      killSignal: 'SIGKILL',
    },
  );
  if (status !== 0) deny(broke('it could not finish its check'));
  process.stdout.write(stdout);
  process.exit(0);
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
// The variables a line may set, and the programs it may run, without voiding its read-only forms.
const SAFE_VARS = /^(TMPDIR|ATTEST_PYTHON)(=|$)/;
const PROGRAMS = new Set([
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'node',
  'git',
  'python',
  'python3',
  'pytest',
  'uv',
  'make',
  'swift',
  'xcodebuild',
  'cargo',
  'go',
  'attest',
]);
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
    const event = JSON.parse(readFileSync(0, 'utf8'));
    if (typeof event.tool_name === 'string') return event;
  } catch {}
  return deny(broke('it could not read its input'));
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

/**
 * Splits a command line into simple commands of words, honouring quotes and operators. Deep mode
 * also marks unquoted glob and brace characters with \0, links a command to the one piping into
 * it (from) and to the one holding its $( ) or backticks (into), and keeps heredoc bodies.
 */
export function parse(line, deep = false) {
  const commands = [];
  let words = [];
  let word = null;
  let into;
  let delim = false;
  const heredocs = [];
  const stack = [];
  const end = () => {
    if (word !== null) words.push(word);
    if (word !== null && delim) heredocs.push([word, words, delim]);
    if (word !== null) delim = false;
    word = null;
  };
  const close = (op) => {
    end();
    const prev = words;
    if (words.length) commands.push(words);
    words = [];
    if (deep) Object.assign(words, { into, from: op === '|' ? prev : null });
  };
  const open = (tick) => {
    end();
    stack.push({ words, into, tick, count: commands.length });
    into = words;
    words = Object.assign([], { into });
  };
  const shut = () => {
    close();
    const frame = stack.pop();
    // An empty () is the head of a shell function: name() body.
    commands.defines ||= frame.count === commands.length;
    ({ words, into } = frame);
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
      for (const [, dollar, tick] of deep
        ? text.matchAll(/\$\(([^)]*)\)|`([^`]*)`/g)
        : [])
        for (const sub of parse(dollar ?? tick, true))
          commands.push(Object.assign(sub, { into: sub.into ?? words }));
      word = (word ?? '') + text;
      i = j;
    } else if (c === '\\' && i + 1 < line.length) {
      word = (word ?? '') + line[++i];
    } else if (/\s/.test(c) && !(deep && c === '\n')) {
      end();
    } else if (c === ';' || c === '|' || c === '&' || c === '\n') {
      // A redirect such as 2>&1 or &> keeps its & inside the word.
      if (c === '&' && (line[i + 1] === '>' || word?.endsWith('>'))) {
        word = (word ?? '') + c;
        continue;
      }
      end();
      for (const [stop, owner, op] of deep && c === '\n'
        ? heredocs.splice(0)
        : []) {
        const lines = line.slice(i + 1).split('\n');
        const n = lines.findIndex(
          (l) => (op.endsWith('-') ? l.replace(/^\t+/, '') : l) === stop,
        );
        owner.heredoc = `${owner.heredoc ?? ''}${lines.slice(0, n === -1 ? lines.length : n).join('\n')}\n`;
        i += lines.slice(0, n + 1 || lines.length).join('\n').length + 1;
      }
      close(line[i + 1] === c ? c + c : c);
      if (line[i + 1] === c) i++;
    } else if (c === '>' || c === '<') {
      // A redirect is its own word, even when glued to what comes before or after it.
      if (word !== null && !/^\d+$/.test(word) && word !== '&') end();
      let op = (word ?? '') + c;
      word = null;
      while (
        line[i + 1] === '>' ||
        line[i + 1] === '&' ||
        line[i + 1] === '|' ||
        (deep && line[i + 1] === '<') ||
        (deep && line[i + 1] === '-' && /^\d*<<$/.test(op))
      )
        op += line[++i];
      words.push(op);
      delim = deep && /^\d*<<-?$/.test(op) && op;
    } else if (deep && (c === '(' || c === '`') && !stack.at(-1)?.tick) {
      open(c === '`');
    } else if (
      deep &&
      stack.length &&
      (c === ')' ? !stack.at(-1).tick : c === '`')
    ) {
      shut();
    } else if (c === '(' || c === ')' || c === '`') {
      close();
    } else {
      const wild =
        deep && (/[*?[]/.test(c) || (c === '{' && line[i - 1] !== '$'));
      word = `${word ?? ''}${wild ? '\0' : ''}${c}`;
    }
  }
  while (stack.length) shut();
  close();
  return commands;
}

/**
 * The paths a command line writes to (as written, variables resolved where they were set). In
 * deep mode the paths are read from the folder each command runs in, and it also says whether the
 * line names a protected path (any), each command as [read-only, entries it names] (marks), and
 * whether the line voids every read-only form (voids).
 */
export function writeTargets(line, deep = false) {
  const targets = [];
  const scripts = [];
  const vars = {};
  let cdInto = [];
  let dir = cwd;
  let inside = [];
  const flows = new Map();
  const marks = [];
  let any = false;
  const expand = (w) =>
    w.replace(/\$\{?(\w+)\}?/g, (m, name) => vars[name] ?? m);
  const commands = parse(line, deep);
  let voids = commands.defines === true;
  for (const raw of commands) {
    let words = raw.map(expand);
    // Leading assignments: p=attest echo ... or p=attest; ...
    while (words.length && /^\w+=/.test(words[0])) {
      const [name, ...value] = words[0].split('=');
      voids ||= !SAFE_VARS.test(name);
      vars[name] = value.join('=');
      words = words.slice(1);
    }
    while (
      ['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'xargs'].includes(
        words[0],
      )
    )
      words = words.slice(1).filter((w, i) => i > 0 || !w.startsWith('-'));
    const own = new Set(
      deep
        ? [
            ...inside,
            ...words
              .flatMap((w) =>
                [
                  w,
                  w.includes('=') && w.slice(w.indexOf('=') + 1),
                  /^-[A-Za-z]./.test(w) && w.slice(2),
                ].filter(Boolean),
              )
              .flatMap((w) => names(resolve(dir, w))),
            ...words.filter((w) => /\s/.test(w)).flatMap(spoken),
          ]
        : [],
    );
    any ||= own.size > 0;
    const args = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (deep && /^(\d*|&)[<>]/.test(w)) {
        const to = words[++i] ?? '';
        if (
          w.includes('>') &&
          !(w.endsWith('&') && /^(\d+|-)$/.test(to)) &&
          to !== '/dev/null'
        )
          targets.push(resolve(dir, to));
      } else if (/^\d*(>>?|>\||&>>?)$/.test(w)) {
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
      if (deep) inside = names((dir = resolve(dir, files[0] ?? '')), false);
      continue;
    }
    const ro = deep && readOnly(args, dir);
    voids ||=
      deep &&
      !ro &&
      !cmd.includes('/') &&
      !PROGRAMS.has(cmd) &&
      !(cmd === 'export' && rest.every((a) => SAFE_VARS.test(a)));
    const first = targets.length;
    const before = scripts.length;
    if (deep ? inside.length && !ro : cdInto.length && !READS.has(name))
      targets.push(...(deep ? [dir] : cdInto.map((d) => `${d}/`)));
    const t = rest.findIndex((a) =>
      /^(-[abcdDfHilLnPprRsuvx]*t|--target-directory(=|$))/.test(a),
    );
    if (WRITES_ALL.has(name)) targets.push(...files);
    else if (name === 'mv') targets.push(...files);
    else if (WRITES_LAST.has(name))
      targets.push(
        ...(deep && t !== -1 && ['cp', 'install', 'ln'].includes(name)
          ? [
              rest[t].replace(
                /^(-[abcdDfHilLnPprRsuvx]*t|--target-directory=?)/,
                '',
              ) ||
                (rest[t + 1] ?? ''),
            ]
          : files.slice(-1)),
      );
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
        else if (deep && /^(-o|-O|--output=|--output-document=)./.test(rest[i]))
          targets.push(
            rest[i].replace(/^(-o|-O|--output=|--output-document=)/, ''),
          );
    } else if (name === 'git') {
      const sub = files[0];
      if (['checkout', 'restore', 'rm', 'mv'].includes(sub)) {
        const dash = rest.indexOf('--');
        targets.push(...(dash === -1 ? files.slice(1) : rest.slice(dash + 1)));
      }
      if (sub === 'apply' || sub === 'am') targets.push(...files.slice(1));
    } else if (deep && name === 'find') {
      targets.push(
        ...(rest.includes('-delete') ? rest : []),
        ...rest.filter((_, i) => /^-f(print0?|printf|ls)$/.test(rest[i - 1])),
      );
      commands.push(...execs(rest));
    } else if (INTERPRETERS.has(name)) {
      const flag = rest.findIndex((a) =>
        ['-e', '-c', '--eval', '-p', '--print', '-E'].includes(a),
      );
      if (flag !== -1 && rest[flag + 1]) scripts.push(rest[flag + 1]);
    } else if (SHELLS.has(name) || name === 'eval') {
      const flag = rest.findIndex((a) =>
        deep ? /^-[A-Za-z]*c$/.test(a) : a === '-c',
      );
      const script = name === 'eval' ? rest.join(' ') : rest[flag + 1];
      if (script) {
        const inner = writeTargets(script, deep);
        targets.push(...inner.targets);
        scripts.push(...inner.scripts);
        any ||= inner.any;
        voids ||= inner.voids;
        marks.push(...inner.marks);
      }
    }
    if (!deep) continue;
    for (let k = first; k < targets.length; k++)
      targets[k] = resolve(dir, targets[k]);
    const code = [
      ...scripts.slice(before),
      ...(INTERPRETERS.has(name) || SHELLS.has(name)
        ? [raw.heredoc, ...(files.length ? [] : fed(raw.from))]
        : []),
      ...(name === 'sed' ? sedScripts(rest) : []),
    ].filter(Boolean);
    for (const p of spoken(code.join('\n'))) own.add(p);
    const total = new Set([
      ...own,
      ...(flows.get(raw.from) ?? []),
      ...(flows.get(raw) ?? []),
    ]);
    flows.set(raw, total);
    if (raw.into)
      flows.set(raw.into, new Set([...(flows.get(raw.into) ?? []), ...total]));
    any ||= total.size > 0;
    marks.push([ro, total]);
  }
  const [, hit] =
    marks.find(([ro, total]) => total.size && (!ro || voids)) ?? [];
  const named = hit && guarded.find((p) => hit.has(p));
  return { targets, scripts, any, marks, voids, named };
}

/** The commands find runs with -exec, -execdir, -ok and -okdir, each up to its ; or +. */
const execs = (rest) =>
  rest.flatMap((a, i) => {
    const end = rest.findIndex((b, j) => j > i && /^[;+]$/.test(b));
    return /^-(exec|ok)(dir)?$/.test(a)
      ? [rest.slice(i + 1, end === -1 ? rest.length : end)]
      : [];
  });
/** The words and heredocs of a command and of every command upstream of it in its pipeline. */
const fed = (raw) =>
  raw ? [raw.join(' '), raw.heredoc, ...fed(raw.from)] : [];
const sedScripts = (rest) =>
  rest.includes('-e')
    ? rest.filter((_, i) => rest[i - 1] === '-e')
    : rest.filter((a) => !a.startsWith('-')).slice(0, 1);

/** Whether a command, as [program, ...arguments], is a read-only form that may name a protected path. */
function readOnly([cmd = '', ...rest], at) {
  // An option before the script could load or run other code first.
  const program = cmd === 'node' ? rest[0] : cmd;
  if (/(^|\/)cli\.mjs$/.test(program ?? '') && !/(^|\/)\.\.\//.test(program)) {
    const full = resolve(at, program);
    return (
      names(full, false).length > 0 ||
      (home !== undefined && !relative(home, full).startsWith('..'))
    );
  }
  const has = (re) => rest.some((a) => re.test(a));
  switch (cmd) {
    case 'attest':
      return true;
    case 'npx':
      return /^github:pratikbodkhe\/attest\b/.test(
        rest.find((a) => a !== '-y' && a !== '--yes') ?? '',
      );
    case 'rg':
      return !has(/^--/);
    case 'file':
      return !has(/^-/);
    case 'git':
      return (
        ['status', 'diff', 'show', 'log', 'add', 'commit'].includes(rest[0]) &&
        !has(/^--(o|ex)/)
      );
    case 'sed':
      return (
        rest.includes('-n') &&
        !has(/^-(?!n$)/) &&
        sedScripts(rest).every((s) => /^[\d$,p]+$/.test(s))
      );
    case 'cp':
      return !has(/^-(?![rRapvt]$)/);
    case 'find':
      return (
        !rest.includes('-delete') &&
        execs(rest).every((run) => readOnly(run, at))
      );
    case 'less':
      return false;
  }
  return READS.has(cmd) || cmd === 'cd';
}

const input = read();
const root = resolve(
  process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd(),
);
const cwd = resolve(input.cwd || root);
const { paths, allow } = settings(root);
const allowed = new Set(
  input.agent_type ? (allow[input.agent_type] ?? []) : (allow.main ?? []),
);
const guarded = paths.filter((p) => !allowed.has(p));
// Edit and Write leave the pin to a person, but a shell command could add or move it, so a Bash
// line may not change attest.json whatever protect says.
const freed = input.tool_name === 'Bash' && !guarded.includes('attest.json');
if (freed)
  guarded.splice(
    Math.max(
      paths
        .filter((p) => p === 'attest.json' || !allowed.has(p))
        .indexOf('attest.json'),
      0,
    ),
    0,
    'attest.json',
  );
// A VERSION in tools/attest/ switches the plugin's hooks off, so the plugin guards that folder
// whatever attest.json says.
if (process.argv.includes('--plugin')) guarded.push('tools/attest/');
const who = input.agent_type ? `the ${input.agent_type} agent` : 'this session';
const why = (path) =>
  freed && path === 'attest.json'
    ? `attest guard: attest.json is where the attest pin lives, so ${who} may change it only with Edit or Write, which leave the pin to a person; a shell command could add or move the pin.`
    : `attest guard: ${path} is protected, so ${who} may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.`;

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

const spell = (word) => {
  const m = /\0\{([^{}]*,[^{}]*)\}/.exec(word);
  return m
    ? m[1]
        .split(',')
        .flatMap((alt) =>
          spell(
            word.slice(0, m.index) + alt + word.slice(m.index + m[0].length),
          ),
        )
    : [word];
};
const glob = (segment) =>
  new RegExp(
    '^' +
      segment.replace(/\0\[[^\]]*\]|\0[*?]?|[\\^$.*+?()[\]{}|]/g, (m) =>
        m === '\0*' ? '.*' : m[0] === '\0' ? (m[1] ? '.' : '') : `\\${m}`,
      ) +
      '$',
  );
/**
 * The protected entries, in attest.json order, that an absolute path names: the entry, a path
 * inside it or, when above is set, a folder between the root and it. Letter case and links do not
 * matter, and braces and unquoted globs (marked by parse) are spelled out.
 */
const names = (path, above = true) => {
  const rels = spell(path)
    .flatMap((full) =>
      [
        [root, full],
        [realRoot, real(full)],
      ].map(([base, at]) =>
        relative(base, at).split(sep).join('/').toLowerCase(),
      ),
    )
    .filter((rel) => rel && !rel.startsWith('..') && !isAbsolute(rel))
    .map((rel) => rel.split('/'));
  return guarded.filter((entry) => {
    const e = entry.toLowerCase().replace(/\/$/, '').split('/');
    return rels.some(
      (a) =>
        (a.length > e.length
          ? entry.endsWith('/')
          : above || a.length === e.length) &&
        // No file name is 1024 long, and a longer pattern can overflow RegExp.
        a
          .slice(0, e.length)
          .every((s, i) =>
            s.includes('\0')
              ? s.length < 1024 && glob(s).test(e[i])
              : s === e[i],
          ),
    );
  });
};
/** The protected entries whose text appears in code, in any letter case. */
const spoken = (code) =>
  guarded.filter((p) =>
    code.toLowerCase().includes(p.replace(/\/$/, '').toLowerCase()),
  );
const home = process.argv.includes('--plugin')
  ? resolve(decodeURIComponent(new URL('../..', import.meta.url).pathname))
  : undefined;

// Function declarations, since the first process calls them before the lines above have run.
function deny(reason) {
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
}
function broke(what) {
  return `attest guard: the guard broke, so it stopped this action (${what}). A person can correct a wrong value under protect in attest.json, or start Claude with ATTEST_GUARD=off.`;
}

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
  // A line that names no protected path is judged exactly as before the fail-closed rule.
  const deep = writeTargets(args.command, true);
  const { targets, scripts } = deep.any ? deep : writeTargets(args.command);
  for (const target of targets) {
    const hit = deep.any ? names(target)[0] : protectedBy(target)?.hit;
    if (hit) deny(why(hit));
  }
  // A script that writes files and names a protected path is treated as writing it.
  for (const script of scripts) {
    const [p] = WRITE_API.test(script) ? spoken(script) : [];
    if (p) deny(why(p));
  }
  if (deep.named)
    deny(
      `${why(deep.named)} This command names it, and the guard cannot tell that it only reads it. To read it, use cat, head, tail, grep, rg, jq or git show.`,
    );
}
process.exit(0);
