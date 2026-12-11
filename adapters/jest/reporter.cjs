const { randomBytes } = require('crypto');
const { existsSync, mkdirSync, readdirSync, rmSync, statSync } = require('fs');
const { basename, join, relative, resolve, sep } = require('path');
const {
  cannotRead,
  mergeReceipts,
  readEvents,
  signingKey,
  invalid,
} = require('../../core/receipts.cjs');

const STALE_MS = 24 * 60 * 60 * 1000;

class ReceiptsReporter {
  constructor(globalConfig) {
    this.root = globalConfig.rootDir;
    // Taken before any test worker starts, so no test can read the key.
    this.key = signingKey({ consume: true });
    this.events = resolve(
      process.env.RECEIPTS_ROOT ?? this.root,
      '.receipts',
      'events',
    );
  }

  onRunStart() {
    process.env.ATTEST_ROOT = this.root;
    mkdirSync(this.events, { recursive: true });
    this.sweep();
    this.run = join(
      this.events,
      `jest-${process.pid}-${randomBytes(4).toString('hex')}`,
    );
    mkdirSync(this.run);
    process.env.ATTEST_EVENTS = this.run;
  }

  // Only runs that went quiet for a day are removed: another run may be live in the same folder.
  sweep() {
    for (const name of readdirSync(this.events)) {
      if (!name.startsWith('jest-')) continue;
      const dir = join(this.events, name);
      try {
        if (!statSync(dir).isDirectory()) continue;
        const newest = Math.max(
          statSync(dir).mtimeMs,
          ...readdirSync(dir).map((entry) => {
            try {
              return statSync(join(dir, entry)).mtimeMs;
            } catch {
              return 0;
            }
          }),
        );
        if (Date.now() - newest > STALE_MS)
          rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }

  onRunComplete(_contexts, results) {
    try {
      this.complete(results);
    } catch (caught) {
      const error = cannotRead(this.root, caught) ?? caught;
      if (!error.invalidPath && !error.lockHeld) throw error;
      this.error = error;
      console.error(
        error.lockHeld
          ? `attest: could not write .receipts/receipts.json: ${error.message}`
          : `INVALID ${error.invalidPath}: ${error.message}`,
      );
    } finally {
      if (this.run) rmSync(this.run, { recursive: true, force: true });
    }
  }

  complete(results) {
    if (!this.run) throw invalid('.receipts/events', 'the run never started');
    if (!existsSync(this.run))
      throw invalid(
        `.receipts/events/${basename(this.run)}`,
        'removed before the run finished',
      );
    const events = new Map();
    for (const event of readEvents(this.run))
      events.set(
        `${event.testPath}\n${event.names ? JSON.stringify(event.names) : event.fullName}`,
        event,
      );
    const fresh = {};
    for (const suite of results.testResults) {
      const crashed =
        suite.testExecError ||
        (suite.failureMessage && suite.numFailingTests === 0);
      fresh[relative(this.root, suite.testFilePath).split(sep).join('/')] =
        suite.testResults.map((t) => {
          const event =
            events.get(
              `${suite.testFilePath}\n${JSON.stringify([...t.ancestorTitles, t.title])}`,
            ) ??
            events.get(
              `${suite.testFilePath}\n${[...t.ancestorTitles, t.title].join(' ')}`,
            );
          return {
            title: t.title,
            ancestors: t.ancestorTitles,
            status: crashed ? 'failed' : t.status,
            failing: t.failing ?? false,
            assertions: event?.assertions ?? 0,
            layers: event?.layers ?? [],
            // Only tests that recorded evidence carry it, so other receipts keep their shape.
            ...(event?.evidence?.length ? { evidence: event.evidence } : {}),
          };
        });
    }
    mergeReceipts(this.root, fresh, this.key);
  }

  getLastError() {
    return this.error;
  }
}

module.exports = ReceiptsReporter;
