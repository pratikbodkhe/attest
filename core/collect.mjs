import { readFileSync } from 'fs';
import { join, relative } from 'path';
import receipts from './receipts.cjs';
import { inside, isFile } from './util.mjs';

export function collect(root, config) {
  const byFile = new Map();
  const events = receipts.readEvents(
    join(root, '.receipts', 'events'),
    (name) => name.endsWith('.jsonl'),
  );
  const dropped = {
    'no sha1': 0,
    'file changed since it ran': 0,
    'not a file': 0,
  };
  for (const event of events) {
    if (!Array.isArray(event.names)) continue;
    const path = typeof event.file === 'string' && inside(root, event.file);
    if (!path || !isFile(path)) {
      dropped['not a file']++;
      continue;
    }
    if (event.sha1 === undefined) {
      dropped['no sha1']++;
      continue;
    }
    if (event.sha1 !== receipts.sha1(readFileSync(path))) {
      dropped['file changed since it ran']++;
      continue;
    }
    const file = relative(root, path);
    const tests = byFile.get(file) ?? new Map();
    tests.set(JSON.stringify(event.names), {
      title: event.names.at(-1),
      ancestors: event.names.slice(0, -1),
      status: event.status,
      failing: event.failing ?? false,
      assertions: event.assertions ?? 0,
      layers: config.collectLayers.some((re) => re.test(file))
        ? (event.layers ?? [])
        : [],
    });
    byFile.set(file, tests);
  }
  try {
    receipts.mergeReceipts(
      root,
      Object.fromEntries(
        [...byFile].map(([file, tests]) => [file, [...tests.values()]]),
      ),
      receipts.signingKey(),
    );
  } catch (error) {
    if (!error.lockHeld) throw error;
    process.exitCode = 1;
    return [
      `attest: could not write .receipts/receipts.json: ${error.message}`,
    ];
  }
  const count = [...byFile.values()].reduce((n, tests) => n + tests.size, 0);
  return [
    `collected ${count} tests from ${byFile.size} files`,
    ...Object.entries(dropped)
      .filter(([, n]) => n)
      .map(([why, n]) => `dropped ${n} events: ${why}`),
  ];
}
