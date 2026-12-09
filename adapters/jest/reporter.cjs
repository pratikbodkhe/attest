const { mkdirSync, rmSync } = require('fs');
const { join, relative, sep } = require('path');
const {
  cannotRead,
  mergeReceipts,
  readEvents,
  signingKey,
} = require('../../core/receipts.cjs');

class ReceiptsReporter {
  constructor(globalConfig) {
    this.root = globalConfig.rootDir;
    // Taken before any test worker starts, so no test can read the key.
    this.key = signingKey({ consume: true });
    this.events = join(
      process.env.RECEIPTS_ROOT ?? this.root,
      '.receipts',
      'events',
    );
  }

  onRunStart() {
    process.env.ATTEST_ROOT = this.root;
    rmSync(this.events, { recursive: true, force: true });
    mkdirSync(this.events, { recursive: true });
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
    }
  }

  complete(results) {
    const events = new Map();
    for (const event of readEvents(this.events))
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
