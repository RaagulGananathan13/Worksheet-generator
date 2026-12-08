import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, statfsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer';

/**
 * The headless Chrome that renders PDFs.
 *
 * On a small server Chrome can start and still fail to make a PDF: printing hangs or
 * reports "Printing failed" when the server is short of memory or disk, or when one kind
 * of Chrome has a problem printing there. This module:
 *   - prefers Puppeteer's headless shell, a lighter Chrome made for jobs like printing
 *     PDFs, and falls back to Puppeteer's full Chrome, then Chrome installed on the machine
 *   - lends the browser out one export at a time (leaseBrowser) and replaces it after a
 *     failed export, trying another kind of Chrome first for a while
 *   - runs at most a few exports at once, so a burst of exports cannot use up the memory
 *   - replaces the browser after many exports and closes it when unused, so its memory
 *     use cannot creep up
 *   - keeps Chrome's working files off a nearly full disk when it can (storagePlan)
 *   - downloads the headless shell when no Puppeteer browser is installed
 *   - explains failures with a fix, for the startup log and GET /api/health/pdf
 */

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu',
  // Chrome's cache is kept in its profile; worksheets reuse few files, so keep it small
  '--disk-cache-size=33554432',
];

/** Memory-backed folder Chrome normally keeps its shared memory in, on Linux. */
const SHM_DIR = process.env.PDF_SHM_DIR || '/dev/shm';
/** /dev/shm with less room than this is a container's 64 MB one, too small for Chrome. */
const ROOMY_SHM_MB = 256;
/** Below this much free disk, Chrome's profile goes to /dev/shm (if it has room). */
const LOW_DISK_MB = 1024;
const PROFILE_PREFIX = 'puppeteer_dev_chrome_profile-';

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

/** A Chrome call with no answer for this long fails (Puppeteer waits 3 minutes by default). */
const PROTOCOL_TIMEOUT_MS = 45000;
const LAUNCH_TIMEOUT_MS = 60000;
/**
 * Exports rendered at the same time; others wait their turn. Each uses 100 MB or more,
 * so a server with under 1.5 GB of memory renders one at a time.
 */
const MAX_PARALLEL = Math.max(1, Number(process.env.PDF_MAX_PARALLEL) || (os.totalmem() < 1.5 * 1024 ** 3 ? 1 : 2));
/** The browser is replaced after this many exports, and closed after this long unused. */
const EXPORTS_PER_BROWSER = 100;
const IDLE_CLOSE_MS = 5 * 60 * 1000;
/** A kind of Chrome that failed an export is tried last for this long. */
const FAILED_ENGINE_MS = 10 * 60 * 1000;
/** A failed download is tried again after this long, in case the network was down. */
const INSTALL_RETRY_MS = 10 * 60 * 1000;

let current = null; // the shared browser: { ready, browser, name, version, profile, active, served, retired }
let lastLaunch = null; // how the last browser was started, for GET /api/health/pdf
const liveProfiles = new Set(); // profile folders of browsers this backend runs
let preferred = null; // name of the browser that started last, tried first next time
const failedAt = new Map(); // browser name → when an export last failed in it
let installedAt = 0;
let running = 0; // exports holding a slot
const waiting = []; // exports waiting for a slot

/** Chrome could not be started at all. `hint` says how to fix the server. */
export class PdfEngineError extends Error {
  constructor(failures, installError) {
    super(`Chrome could not start on the server. ${failures.map((f) => `${f.name}: ${f.message}`).join(' / ')}`);
    this.name = 'PdfEngineError';
    this.hint = fixHint(failures, installError);
  }
}

/** Every export slot stayed taken for as long as the caller could wait. */
export class PdfBusyError extends Error {
  constructor() {
    super('The server is busy making other PDFs. Please try again in a minute.');
    this.name = 'PdfBusyError';
  }
}

/**
 * A browser for one export: `{ browser, engine, release(failed) }`. Waits up to `waitMs`
 * for a free slot (PdfBusyError after that); starts Chrome if needed (PdfEngineError if
 * no Chrome starts). Call release() when the export is done, or release(true) if it
 * failed: the browser is then closed, and its kind of Chrome tried last for a while, so a
 * retry runs in a fresh browser, of another kind if there is one.
 */
export async function leaseBrowser({ waitMs }) {
  await takeSlot(waitMs);
  let entry;
  try {
    entry = await sharedBrowser();
  } catch (err) {
    freeSlot();
    throw err;
  }
  entry.active++;
  clearTimeout(entry.idleTimer);
  let released = false;
  return {
    browser: entry.browser,
    engine: entry.name,
    release(failed = false) {
      if (released) return;
      released = true;
      entry.active--;
      entry.served++;
      freeSlot();
      if (failed) failedAt.set(entry.name, Date.now());
      if (failed || entry.served >= EXPORTS_PER_BROWSER) retire(entry);
      else settle(entry);
    },
  };
}

/** Name, version and profile folder of the browser in use, or null when none is running. */
export function runningBrowser() {
  return current?.browser ? { name: current.name, version: current.version, profile: current.profile } : null;
}

/**
 * How the last browser was started: where its shared memory and profile went, and the
 * browsers that did not start (a missing headless shell shows up here).
 */
export function lastBrowserLaunch() {
  return lastLaunch;
}

/**
 * Where Chrome keeps its working files, from the free space (MB) in /dev/shm and in the
 * temp folder (null where unknown).
 *
 * Puppeteer always passes --disable-dev-shm-usage, meant for containers, where /dev/shm
 * is only 64 MB: Chrome then keeps the shared memory it prints with in the temp folder,
 * on the disk, where printing can hang or fail once the disk is nearly full. When /dev/shm
 * has room, Chrome uses it as it normally would, and when the disk is also low, its
 * profile (cache and other files) goes there too.
 */
export function storagePlan({ shmFreeMB, tempFreeMB }) {
  const useShm = shmFreeMB !== null && shmFreeMB >= ROOMY_SHM_MB;
  const lowDisk = tempFreeMB !== null && tempFreeMB < LOW_DISK_MB;
  return {
    sharedMemory: useShm ? SHM_DIR : os.tmpdir(),
    profileFolder: useShm && lowDisk ? SHM_DIR : os.tmpdir(),
  };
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

/**
 * Chrome builds in Puppeteer's cache that this Puppeteer does not use, left by earlier
 * versions. Each is several hundred MB, and deleting them is safe.
 */
export async function unusedChromeBuilds() {
  try {
    const cache = await puppeteer.defaultDownloadPath();
    const current = await puppeteer.browserVersion();
    const unused = [];
    for (const browser of await readdir(cache)) {
      for (const build of await readdir(join(cache, browser)).catch(() => [])) {
        if (!build.endsWith(`-${current}`)) unused.push(join(cache, browser, build));
      }
    }
    return unused;
  } catch {
    return [];
  }
}

/** Free memory and disk on the server: Chrome fails to print when either runs out. */
export function serverResources() {
  const mb = (bytes) => Math.round(bytes / 1048576);
  return {
    freeMemoryMB: mb(os.freemem()),
    totalMemoryMB: mb(os.totalmem()),
    cpus: os.cpus().length,
    load: os.loadavg().map((n) => Number(n.toFixed(2))),
    tempFreeMB: freeMB(os.tmpdir()),
    shmFreeMB: freeMB(SHM_DIR),
  };
}

function freeMB(dir) {
  try {
    const disk = statfsSync(dir);
    return Math.round((disk.bavail * disk.bsize) / 1048576);
  } catch {
    return null; // not on this system
  }
}

/** A fix for the server when it is short of memory or disk, or null. */
export function resourceProblem(resources = serverResources()) {
  if (resources.freeMemoryMB < 300) {
    return `The server has only ${resources.freeMemoryMB} MB of free memory (of ${resources.totalMemoryMB} MB), ` +
      'and Chrome needs a few hundred MB to make a PDF. Add memory or a swap file, stop unused programs, or set ' +
      'PDF_MAX_PARALLEL=1 in the backend .env and restart it.';
  }
  if (resources.tempFreeMB !== null && resources.tempFreeMB < 500) {
    return `The server's disk is almost full: ${resources.tempFreeMB} MB free in ${os.tmpdir()}. Free up disk ` +
      'space (df -h shows it; old Chrome builds in ~/.cache/puppeteer, logs and the npm cache are usual ' +
      'culprits) and restart the backend.';
  }
  return null;
}

export async function closeBrowser() {
  const entry = current;
  current = null;
  const ready = entry && await entry.ready.catch(() => null);
  if (ready) {
    ready.retired = true;
    clearTimeout(ready.idleTimer);
    await shutDown(ready);
  }
}

function takeSlot(waitMs) {
  if (running < MAX_PARALLEL) {
    running++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = { resolve };
    waiter.timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(waiter), 1);
      reject(new PdfBusyError());
    }, Math.max(0, waitMs));
    waiting.push(waiter);
  });
}

function freeSlot() {
  const next = waiting.shift();
  if (next) {
    clearTimeout(next.timer);
    next.resolve(); // the slot passes straight to the next export
  } else {
    running--;
  }
}

/** The shared browser, started on first use; exports that arrive together share one start. */
function sharedBrowser() {
  if (!current) {
    const entry = { browser: null, active: 0, served: 0, retired: false, idleTimer: null };
    entry.ready = launchFirstWorking().then(
      ({ browser, name, version, profile }) => {
        Object.assign(entry, { browser, name, version, profile });
        browser.once('disconnected', () => {
          if (current === entry) current = null;
          entry.retired = true;
        });
        return entry;
      },
      (err) => {
        if (current === entry) current = null;
        throw err;
      },
    );
    current = entry;
  }
  return current.ready;
}

/** Hand out no more exports to this browser, and close it once its exports are done. */
function retire(entry) {
  if (current === entry) current = null;
  entry.retired = true;
  clearTimeout(entry.idleTimer);
  if (entry.active === 0) {
    shutDown(entry);
  } else {
    // A browser that stopped responding is killed even if its other exports hang
    setTimeout(() => shutDown(entry), PROTOCOL_TIMEOUT_MS + 15000).unref();
  }
}

function settle(entry) {
  if (entry.active > 0) return;
  if (entry.retired) {
    shutDown(entry);
  } else {
    entry.idleTimer = setTimeout(() => retire(entry), IDLE_CLOSE_MS);
    entry.idleTimer.unref();
  }
}

/** Close the browser; kill it if it does not close within 5s (it may have stopped responding). */
async function shutDown(entry) {
  if (entry.closed || !entry.browser) return;
  entry.closed = true;
  const chrome = entry.browser.process();
  let timer;
  try {
    await Promise.race([
      entry.browser.close(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('close timed out')), 5000); }),
    ]);
  } catch {
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = once(chrome, 'exit');
      chrome.kill('SIGKILL');
      await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 3000); })]);
    }
  } finally {
    clearTimeout(timer);
  }
  await removeFolder(entry.profile);
}

async function removeFolder(path) {
  if (!path) return;
  await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  liveProfiles.delete(path);
}

/**
 * Remove Chrome profiles left in the temp folder (and /dev/shm) by a Chrome or backend
 * that was killed: Puppeteer deletes a profile only when its browser closes normally,
 * and the leftovers pile up until the disk is full. A profile still named on a running
 * process's command line is in use and kept. Linux only (it reads /proc).
 */
async function removeOrphanedProfiles() {
  if (process.platform !== 'linux') return;
  const inUse = await profilesInUse();
  if (!inUse) return;
  let removed = 0;
  for (const dir of new Set([os.tmpdir(), SHM_DIR])) {
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      if (!/^puppeteer_dev_\w+_profile-/.test(name)) continue;
      const path = join(dir, name);
      if (inUse.has(path) || liveProfiles.has(path)) continue;
      // A recent one may belong to a Chrome that is starting right now
      const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age < 60 * 60 * 1000) continue;
      await rm(path, { recursive: true, force: true }).then(() => removed++, () => {});
    }
  }
  if (removed) console.log(`PDF export: removed ${removed} Chrome profile folder(s) left by killed browsers`);
}

/** The --user-data-dir of every running process, or null if /proc cannot be read. */
async function profilesInUse() {
  const pids = await readdir('/proc').catch(() => null);
  if (!pids) return null;
  const used = new Set();
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    // Arguments are NUL-separated, or space-separated once Chrome has set its process title
    const cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    for (const match of cmdline.replaceAll('\0', ' ').matchAll(/--user-data-dir=(\S+)/g)) used.add(match[1]);
  }
  return used;
}

function candidates() {
  const list = [];
  if (process.env.PDF_CHROME_PATH) {
    list.push({ name: `PDF_CHROME_PATH (${process.env.PDF_CHROME_PATH})`, options: { executablePath: process.env.PDF_CHROME_PATH } });
  }
  list.push({ name: "Puppeteer's headless shell", options: { headless: 'shell' } });
  list.push({ name: "Puppeteer's Chrome", options: { headless: true } });
  for (const path of SYSTEM_BROWSERS[process.platform] || []) {
    if (existsSync(path)) list.push({ name: path, options: { executablePath: path } });
  }
  // The one that worked last first, the ones that just failed an export last
  const rank = (c) => (Date.now() - (failedAt.get(c.name) || 0) < FAILED_ENGINE_MS ? 2 : c.name === preferred ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b));
}

async function launchFirstWorking() {
  await removeOrphanedProfiles();
  const plan = storagePlan({ shmFreeMB: freeMB(SHM_DIR), tempFreeMB: freeMB(os.tmpdir()) });
  const failures = [];
  for (const candidate of candidates()) {
    let profile = null;
    try {
      // The profile is made here, not by Puppeteer, so it can go to /dev/shm and is
      // deleted even when Chrome has to be killed
      profile = await mkdtemp(join(plan.profileFolder, PROFILE_PREFIX));
      liveProfiles.add(profile);
      const browser = await puppeteer.launch({
        headless: true,
        args: LAUNCH_ARGS,
        ignoreDefaultArgs: plan.sharedMemory === SHM_DIR ? ['--disable-dev-shm-usage'] : [],
        userDataDir: profile,
        protocolTimeout: PROTOCOL_TIMEOUT_MS,
        timeout: LAUNCH_TIMEOUT_MS,
        ...candidate.options,
      });
      preferred = candidate.name;
      const version = await browser.version();
      lastLaunch = { browser: candidate.name, version, ...plan, unavailable: failures };
      if (failures.length) {
        console.warn(`PDF export: using ${candidate.name}; these did not start:`, failures);
      }
      return { browser, name: candidate.name, version, profile };
    } catch (err) {
      await removeFolder(profile);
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
  const resources = resourceProblem();
  if (resources) return resources;
  if (/Timed out after/i.test(text)) {
    return 'Chrome took too long to start. The server may be short of memory or CPU.';
  }
  return 'See the server log for the full error. https://pptr.dev/troubleshooting lists common fixes.';
}

export function firstLine(text) {
  const line = String(text || '').trim().split('\n')[0];
  return line.length > 300 ? `${line.slice(0, 297)}...` : line;
}
