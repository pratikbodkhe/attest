// Opens the bill splitter in a real browser at phone width, the way the person will use it.
// Screens a test looks at are recorded as evidence for the proof report.
const { mkdtempSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { pathToFileURL } = require('url');

// Playwright is installed with the machine's tools, not in this project.
const playwright = require(
  require.resolve('playwright', { paths: [process.cwd(), '/opt/node-tools/node_modules'] }),
);

const APP = pathToFileURL(join(__dirname, '..', '..', 'index.html')).href;
const shots = mkdtempSync(join(tmpdir(), 'split-bill-shots-'));
let browser;
let count = 0;

/** A fresh page with empty storage, 360 pixels wide unless asked otherwise. */
async function openApp({ width = 360, height = 800, storage } = {}) {
  browser ??= await playwright.chromium.launch();
  const context = await browser.newContext({ viewport: { width, height } });
  if (storage === 'blocked')
    await context.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('blocked', 'SecurityError');
        },
      });
    });
  if (storage === 'full')
    await context.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError');
      };
    });
  const page = await context.newPage();
  await page.goto(APP);
  globalThis.__recordReceipt?.('screen');
  return page;
}

/** Records what the person would see right now as a screenshot in the proof report. */
async function shot(page, label) {
  const file = join(shots, `${++count}.png`);
  await page.screenshot({ path: file, fullPage: true });
  globalThis.__attestEvidence?.(label, { image: file });
}

/** Records a value the test read off the page, as text in the proof report. */
function saw(label, value) {
  globalThis.__attestEvidence?.(label, value);
}

async function closeBrowser() {
  await browser?.close();
  browser = undefined;
}

module.exports = { APP, closeBrowser, openApp, saw, shot };
