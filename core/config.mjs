import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import receipts from './receipts.cjs';
import { inside, invalid, isFile, readJson } from './util.mjs';

const KINDS = ['maestro', 'pgtap'];
const KEYS = [
  'tree',
  'recorders',
  'guardRoots',
  'pathLayers',
  'fileProofs',
  'proofs',
  'needs',
  'collectLayers',
  'sabotage',
  'drafts',
  'requireSabotage',
  'signedReceipts',
  'protect',
  'requireJudge',
  'pin',
  'requireEvals',
  'evals',
];
const SABOTAGE_KEYS = ['workDir', 'ignore', 'mapsDir', 'base', 'workers'];
const NEEDS_KEYS = [
  'rule',
  'dependency',
  'fact',
  'write',
  'axis',
  'axisServer',
  'top',
];

function parse(root) {
  const raw = existsSync(join(root, 'attest.json'))
    ? readJson(root, 'attest.json')
    : {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid('attest.json', 'must be an object');
  for (const key of Object.keys(raw))
    if (!KEYS.includes(key)) throw invalid('attest.json', `unknown key ${key}`);
  const { proofs = {}, needs = {} } = raw;
  for (const key of Object.keys(needs))
    if (!NEEDS_KEYS.includes(key))
      throw invalid('attest.json', `unknown key needs.${key}`);
  const bad = (reason) => {
    throw invalid('attest.json', reason);
  };
  if (raw.pin !== undefined) {
    const { pin } = raw;
    if (!pin || typeof pin !== 'object' || Array.isArray(pin))
      bad('pin must be an object');
    for (const key of Object.keys(pin))
      if (!['tag', 'commit'].includes(key)) bad(`unknown key pin.${key}`);
    if (typeof pin.tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(pin.tag))
      bad('pin.tag must look like v1.2.3');
    if (typeof pin.commit !== 'string' || !/^[0-9a-f]{40}$/.test(pin.commit))
      bad('pin.commit must be 40 lowercase hex characters');
  }
  const pattern = (value, path, flags) => {
    try {
      if (typeof value === 'string') return new RegExp(value, flags);
    } catch {}
    return bad(`${path} is not a valid pattern`);
  };
  const fileProofs = (raw.fileProofs ?? []).map((p, i) => {
    if (!p || typeof p !== 'object' || Array.isArray(p))
      bad(`fileProofs[${i}] is not an object`);
    for (const key of Object.keys(p))
      if (!['kind', 'match', 'exclude', 'layers'].includes(key))
        bad(`unknown key fileProofs[${i}].${key}`);
    if (!KINDS.includes(p.kind))
      throw invalid(
        'attest.json',
        `fileProof kind ${p.kind} is not maestro or pgtap`,
      );
    return {
      ...p,
      match: pattern(p.match, `fileProofs[${i}].match`),
      exclude: p.exclude && pattern(p.exclude, `fileProofs[${i}].exclude`, 'i'),
    };
  });
  for (const name of [
    needs.rule,
    needs.dependency,
    ...Object.values(needs.fact ?? {}),
    ...Object.values(needs.write ?? {}),
    ...Object.values(needs.axis ?? {}),
    ...Object.values(needs.axisServer ?? {}),
  ].flat())
    if (name !== undefined && !Object.hasOwn(proofs, name))
      throw invalid(
        'attest.json',
        `needs names ${name}, which is not in proofs`,
      );
  const drafts = raw.drafts ?? [];
  if (!Array.isArray(drafts) || drafts.some((d) => typeof d !== 'string'))
    bad('drafts is not a list of feature names');
  const requireSabotage = raw.requireSabotage ?? [];
  if (
    !Array.isArray(requireSabotage) ||
    requireSabotage.some((d) => typeof d !== 'string')
  )
    bad('requireSabotage is not a list of tiers or feature names');
  const requireJudge = raw.requireJudge ?? [];
  if (
    !Array.isArray(requireJudge) ||
    requireJudge.some((d) => typeof d !== 'string')
  )
    bad('requireJudge is not a list of tiers or feature names');
  if (
    raw.signedReceipts !== undefined &&
    typeof raw.signedReceipts !== 'boolean'
  )
    bad('signedReceipts is not true or false');
  const requireEvals = raw.requireEvals ?? [];
  if (
    !Array.isArray(requireEvals) ||
    requireEvals.some((d) => typeof d !== 'string')
  )
    bad('requireEvals must be a list of suite names');
  for (const name of requireEvals)
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ||
      !isFile(join(root, 'evals', name, 'suite.json'))
    )
      bad(`requireEvals names ${name}, which has no evals/${name}/suite.json`);
  const { evals = {} } = raw;
  if (!evals || typeof evals !== 'object' || Array.isArray(evals))
    bad('evals must be an object with agent and env');
  if (
    evals.env !== undefined &&
    (!Array.isArray(evals.env) ||
      evals.env.some(
        (v) => typeof v !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v),
      ))
  )
    bad('evals.env must be a list of variable names');
  if (
    (evals.env ?? []).some((v) =>
      ['ATTEST_RECEIPT_KEY', 'ATTEST_RECEIPT_KEY_FILE'].includes(v),
    )
  )
    bad('evals.env may not name the receipt key');
  if (
    (evals.env ?? []).some((v) =>
      ['ATTEST_EVAL_KEY', 'ATTEST_EVAL_KEY_FILE'].includes(v),
    )
  )
    bad('evals.env may not name the eval key');
  const { protect = {} } = raw;
  const names = (value) =>
    Array.isArray(value) && value.every((v) => typeof v === 'string');
  if (!protect || typeof protect !== 'object' || Array.isArray(protect))
    bad('protect must be an object');
  for (const key of Object.keys(protect))
    if (!['paths', 'allow'].includes(key)) bad(`unknown key protect.${key}`);
  if (protect.paths !== undefined && !names(protect.paths))
    bad('protect.paths is not a list of paths');
  if (
    protect.allow !== undefined &&
    (!protect.allow ||
      typeof protect.allow !== 'object' ||
      !Object.values(protect.allow).every(names))
  )
    bad('protect.allow does not map agents to lists of paths');
  const { sabotage = {} } = raw;
  if (!sabotage || typeof sabotage !== 'object' || Array.isArray(sabotage))
    bad('sabotage must be an object');
  for (const key of Object.keys(sabotage))
    if (!SABOTAGE_KEYS.includes(key)) bad(`unknown key sabotage.${key}`);
  const text = (key, what) => {
    const value = sabotage[key];
    if (value !== undefined && (typeof value !== 'string' || !value.trim()))
      bad(`sabotage.${key} is not a ${what}`);
    return value;
  };
  const mapsDir = text('mapsDir', 'path') ?? 'sabotage';
  if (!inside(root, mapsDir)) bad('sabotage.mapsDir is outside the repo');
  const ignore = sabotage.ignore ?? [];
  if (!Array.isArray(ignore) || ignore.some((p) => typeof p !== 'string'))
    bad('sabotage.ignore is not a list of paths');
  const { workers = 2 } = sabotage;
  if (
    'workers' in sabotage &&
    !(Number.isInteger(workers) && workers >= 1 && workers <= 8)
  )
    bad('sabotage.workers is not a whole number from 1 to 8');
  return {
    tree: receipts.readTree(root),
    recorders: new Set(raw.recorders ?? []),
    guardRoots: raw.guardRoots ?? ['test'],
    pathLayers: Object.entries(raw.pathLayers ?? {}),
    fileProofs,
    collectLayers: (raw.collectLayers ?? []).map((r, i) =>
      pattern(r, `collectLayers[${i}]`),
    ),
    proofs,
    needs,
    drafts: new Set(drafts),
    requireSabotage: new Set(requireSabotage),
    requireJudge: new Set(requireJudge),
    requireEvals: new Set(requireEvals),
    evals,
    signedReceipts: raw.signedReceipts === true,
    pin: raw.pin,
    sabotage: {
      workDir: resolve(
        root,
        text('workDir', 'path') ?? join(tmpdir(), 'attest-sabotage'),
      ),
      ignore: ignore.map((p) => p.replace(/^\.?\/+|\/+$/g, '')),
      mapsDir,
      base: text('base', 'ref') ?? 'origin/main',
      workers,
    },
  };
}

export function loadConfig(root) {
  try {
    return parse(root);
  } catch (error) {
    throw error.invalidPath ? error : invalid('attest.json', 'malformed');
  }
}

export function loadAxes(ctx) {
  const { root, config } = ctx;
  const file = 'spec/hostile-axes.json';
  const axes = existsSync(join(root, file))
    ? readJson(root, file)
    : JSON.parse(
        readFileSync(
          join(
            dirname(fileURLToPath(import.meta.url)),
            '..',
            'defaults',
            'hostile-axes.json',
          ),
          'utf8',
        ),
      );
  if (!Array.isArray(axes) || axes.some((a) => !a || typeof a.id !== 'string'))
    throw invalid(file, 'must be a list of axes with an id');
  const rules = config.needs.axis;
  const seen = new Set();
  for (const { id } of axes) {
    if (rules && !Object.hasOwn(rules, id))
      throw invalid(file, `axis ${id} has no layer rule`);
    if (seen.has(id)) throw invalid(file, `axis ${id} listed twice`);
    seen.add(id);
  }
  for (const id of Object.keys(rules ?? {}))
    if (!seen.has(id)) throw invalid(file, `missing axis ${id}`);
  return axes;
}
