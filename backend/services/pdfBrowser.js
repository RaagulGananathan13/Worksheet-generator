import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer';

/**
 * The headless Chrome that renders PDFs.
 *
 * When Chrome cannot start on the server, every PDF export fails, and the reason (Chrome
 * not downloaded, missing system libraries, the server running as a different user than
 * the one who installed it) used to show up only in the server log. This module:
 *   - tries every usable browser in turn: one set in PDF_CHROME_PATH, Puppeteer's own
 *     Chrome, its lighter headless shell, then Chrome or Chromium installed on the machine
 *   - downloads Puppeteer's headless shell when no Puppeteer browser is installed
 *   - explains a failure with a fix, for the startup log and GET /api/health/pdf
 *   - shares one browser between requests and replaces it after a crash
 */

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
];

const SYSTEM_BROWSERS = {
  linux: [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
  ],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
};

/** A failed download is tried again after this long, in case the network was down. */
const INSTALL_RETRY_MS = 10 * 60 * 1000;

let browserPromise = null;
let running = null; // { name, version } of the browser in use
let preferred = null; // name of the browser that started last, tried first next time
let installedAt = 0;

/** Chrome could not be started at all. `hint` says how to fix the server. */
export class PdfEngineError extends Error {
  constructor(failures, installError) {
    super(`Chrome could not start on the server. ${failures.map((f) => `${f.name}: ${f.message}`).join(' / ')}`);
    this.name = 'PdfEngineError';
    this.hint = fixHint(failures, installError);
  }
}

/**
 * The shared browser, started on first use. Requests that arrive together share one
 * start; a browser that crashed or failed to start is replaced on the next request.
 */
export function getBrowser() {
  if (!browserPromise) {
    const launching = launchFirstWorking();
    browserPromise = launching;
    launching.then(
      (browser) => browser.once('disconnected', () => forget(launching)),
      () => forget(launching),
    );
  }
  return browserPromise;
}

/** Stop sharing `browser` (it crashed), so the next request starts a new one. */
export async function dropBrowser(browser) {
  const current = browserPromise;
  if (current && (await current.catch(() => null)) === browser) forget(current);
}

/** Name and version of the browser in use, or null before one has started. */
export function runningBrowser() {
  return running;
}

/**
 * A server setup problem that breaks Puppeteer, or null. An old Node.js still starts the
 * backend, then fails only when a PDF is made.
 */
export function setupProblem() {
  const wanted = String(require('puppeteer/package.json').engines?.node || '').match(/(\d+)\.(\d+)/);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (wanted && (major < Number(wanted[1]) || (major === Number(wanted[1]) && minor < Number(wanted[2])))) {
    return `Node.js ${process.versions.node} is too old for Puppeteer, which needs ${wanted[1]}.${wanted[2]} ` +
      'or newer. Upgrade Node.js on the server, run npm ci in the backend folder, and restart it.';
  }
  return null;
}

export async function closeBrowser() {
  const launching = browserPromise;
  browserPromise = null;
  const browser = launching && await launching.catch(() => null);
  if (browser) await browser.close();
}

function forget(launching) {
  if (browserPromise === launching) {
    browserPromise = null;
    running = null;
  }
}

function candidates() {
  const list = [];
  if (process.env.PDF_CHROME_PATH) {
    list.push({ name: `PDF_CHROME_PATH (${process.env.PDF_CHROME_PATH})`, options: { executablePath: process.env.PDF_CHROME_PATH } });
  }
  list.push({ name: "Puppeteer's Chrome", options: { headless: true } });
  list.push({ name: "Puppeteer's headless shell", options: { headless: 'shell' } });
  for (const path of SYSTEM_BROWSERS[process.platform] || []) {
    if (existsSync(path)) list.push({ name: path, options: { executablePath: path } });
  }
  return [...list.filter((c) => c.name === preferred), ...list.filter((c) => c.name !== preferred)];
}

async function launchFirstWorking() {
  const failures = [];
  for (const candidate of candidates()) {
    try {
      const browser = await puppeteer.launch({ headless: true, args: LAUNCH_ARGS, ...candidate.options });
      preferred = candidate.name;
      running = { name: candidate.name, version: await browser.version() };
      if (failures.length) {
        console.warn(`PDF export: using ${candidate.name}; these did not start:`, failures);
      }
      return browser;
    } catch (err) {
      failures.push({ name: candidate.name, message: firstLine(err.message) });
    }
  }

  // Puppeteer's browsers are not downloaded (a skipped or failed `npm ci`, or a server
  // running as another user than the one who installed): download the headless shell,
  // as `npx puppeteer browsers install chrome-headless-shell` would, and try again.
  const notInstalled = failures.some((f) => f.message.startsWith('Could not find Chrome'));
  if (notInstalled && Date.now() - installedAt > INSTALL_RETRY_MS) {
    installedAt = Date.now();
    const installError = await installHeadlessShell();
    if (!installError) return launchFirstWorking();
    throw new PdfEngineError(failures, installError);
  }
  throw new PdfEngineError(failures);
}

/** Download Puppeteer's pinned headless shell. Returns an error message, or null. */
async function installHeadlessShell() {
  console.warn('PDF export: no Chrome is installed for Puppeteer; downloading its headless shell (one time)...');
  try {
    const pkg = require('puppeteer/package.json');
    const cli = join(dirname(require.resolve('puppeteer/package.json')), typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.puppeteer);
    const { stdout } = await execFileAsync(process.execPath, [cli, 'browsers', 'install', 'chrome-headless-shell'], {
      timeout: 5 * 60 * 1000,
    });
    console.log(`PDF export: installed ${stdout.trim()}`);
    return null;
  } catch (err) {
    const message = firstLine(err.stderr || err.message);
    console.error('PDF export: downloading Chrome failed:', message);
    return message;
  }
}

function fixHint(failures, installError) {
  const setup = setupProblem();
  if (setup) return setup;
  const text = failures.map((f) => f.message).join('\n');
  const library = text.match(/error while loading shared libraries: ([^:\s]+)/);
  if (library) {
    return `Chrome is installed but the system library ${library[1]} is missing. Install Chrome's ` +
      'libraries as root, from the backend folder: sudo npx puppeteer browsers install chrome-headless-shell --install-deps';
  }
  if (installError) {
    return `Chrome is not installed, and downloading it failed (${installError}). From the backend folder, ` +
      'as the user that runs the server, run: npx puppeteer browsers install chrome-headless-shell';
  }
  if (/Could not find Chrome/.test(text)) {
    return 'Chrome is not installed for Puppeteer. From the backend folder, as the user that runs the server, ' +
      'run: npx puppeteer browsers install chrome-headless-shell';
  }
  if (/Timed out after/i.test(text)) {
    return 'Chrome took too long to start. The server may be short of memory or CPU.';
  }
  return 'See the server log for the full error. https://pptr.dev/troubleshooting lists common fixes.';
}

function firstLine(text) {
  const line = String(text || '').trim().split('\n')[0];
  return line.length > 300 ? `${line.slice(0, 297)}...` : line;
}
