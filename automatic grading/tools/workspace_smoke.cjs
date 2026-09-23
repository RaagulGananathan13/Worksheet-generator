/* Browser acceptance for worksheet marks, arithmetic typography and workspace controls.
 * Uses only a new isolated database on port 8027, fictional accounts, and synthetic
 * paper. Missing OCR models make handwritten answers deterministically pending.
 * Run from any directory: node "automatic grading/tools/workspace_smoke.cjs"
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const puppeteer = require('../../backend/node_modules/puppeteer');

const root = path.resolve(__dirname, '..');
const port = 8027;
const base = `http://127.0.0.1:${port}`;
const artifact = path.join(root, 'artifacts', 'workspace-runs', `${Date.now()}-${process.pid}`);
const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// This app reads deep links on initialization; changing only the hash does not
// navigate an already mounted screen. A unique query forces a document load.
const openRoute = (page, route) => page.goto(`${base}/?workspace-smoke=${Date.now()}#${route}`, { waitUntil: 'networkidle0' });
const checks = [];
const errors = [];

async function assertPortFree() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', error => reject(new Error(`Port ${port} is unavailable; no existing server will be stopped: ${error.message}`)));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
}

async function click(page, selector) {
  await page.waitForSelector(selector, { visible: true });
  await page.$eval(selector, element => element.scrollIntoView({ block: 'center', inline: 'center' }));
  await page.click(selector);
}

async function input(page, selector, value) {
  await click(page, selector);
  await page.$eval(selector, element => element.select());
  await page.keyboard.press('Backspace');
  await page.type(selector, String(value));
}

const api = (page, endpoint, method = 'GET', body) => page.evaluate(async ({ endpoint, method, body }) => {
  const session = await (await fetch('/api/session')).json();
  const response = await fetch('/api' + endpoint, {
    method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf_token || '' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw Error(`${endpoint}: ${response.status}: ${JSON.stringify(value)}`);
  return value;
}, { endpoint, method, body });

const visible = (page, selector) => page.$eval(selector, element => {
  const rect = element.getBoundingClientRect();
  const css = getComputedStyle(element);
  return rect.width > 0 && rect.height > 0 && css.display !== 'none' && css.visibility !== 'hidden';
});

async function openPanel(page, selector = '#answer-panel') {
  if (!await visible(page, selector)) await click(page, '[data-action=toggle-panel]');
  assert(await visible(page, selector), 'The answer sidebar must be reopenable.');
}

async function selectQuestion(page, id) {
  await openPanel(page);
  await click(page, `[data-action=select-question][data-id="${id}"]`);
}

async function typeAnswer(page, id, value) {
  await selectQuestion(page, id);
  await click(page, '[data-action=mode-type]');
  await input(page, '#typed-answer', value);
  await page.waitForFunction(({ id, value }) => {
    const text = document.querySelector(`[data-region="${id}"] .typed-overlay [data-typed-text]`);
    return text?.textContent === value;
  }, {}, { id, value: String(value) });
}

async function savedAnswer(page, attemptId, questionId, expectedText) {
  await page.waitForFunction(async ({ attemptId, questionId, expectedText }) => {
    const attempt = await (await fetch('/api/attempts/' + attemptId)).json();
    const answer = attempt.answers[questionId];
    return expectedText === null ? answer?.strokes?.length > 0 : answer?.text === expectedText;
  }, { timeout: 15000 }, { attemptId, questionId, expectedText });
}

async function drawStroke(page) {
  await click(page, '[data-action=mode-ink]');
  await page.$eval('#answer-pad', canvas => canvas.scrollIntoView({ block: 'center' }));
  const box = await (await page.$('#answer-pad')).boundingBox();
  await page.mouse.move(box.x + box.width * .3, box.y + box.height * .2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .5, { steps: 8 });
  await page.mouse.move(box.x + box.width * .35, box.y + box.height * .8, { steps: 8 });
  await page.mouse.up();
}

async function metrics(page, id) {
  return page.$eval(`[data-region="${id}"]`, region => {
    const text = region.querySelector('.typed-overlay [data-typed-text]');
    const svg = region.querySelector('.typed-overlay');
    const box = text.getBoundingClientRect();
    const field = region.getBoundingClientRect();
    return {
      text: text.textContent, tag: svg.tagName.toLowerCase(),
      anchor: text.getAttribute('text-anchor') || getComputedStyle(text).textAnchor,
      sheetWidth: document.querySelector('#sheet-page').getBoundingClientRect().width,
      textWidth: box.width, textHeight: box.height,
      center: (box.x + box.width / 2 - field.x) / field.width,
      right: (box.right - field.x) / field.width,
      fieldWidth: field.width,
    };
  });
}

function proportional(before, after, description) {
  assert(before.textWidth > 0 && before.textHeight > 0, 'Typed text must be visibly rendered.');
  const scale = after.sheetWidth / before.sheetWidth;
  assert(Math.abs(after.textWidth / before.textWidth - scale) < .04, `${description}: text width must scale with the printed page.`);
  assert(Math.abs(after.textHeight / before.textHeight - scale) < .04, `${description}: text height must scale with the printed page.`);
  assert.equal(after.text, before.text, `${description}: typed answer must survive.`);
}

async function badge(page, id, status) {
  const selector = `.question-mark[data-id="${id}"][data-status="${status}"]`;
  await page.waitForSelector(selector, { visible: true });
  assert(await page.$eval(selector, element => !!element.querySelector('svg path, svg line, svg circle, svg text') && !!element.getAttribute('aria-label')), 'Marks must have a visible symbol and an accessible description, including compact marks.');
}

async function marked(page, id) {
  await page.waitForFunction(async id => {
    const attempt = await (await fetch('/api/attempts/' + id)).json();
    return ['review', 'graded'].includes(attempt.status);
  }, { timeout: 120000 }, id);
  await page.waitForSelector('.question-mark', { timeout: 30000 });
}

async function review(page, id, awarded, feedback) {
  await click(page, `.question-mark[data-id="${id}"]`);
  await openPanel(page);
  await page.waitForSelector('#review-form');
  await input(page, '#review-mark', awarded);
  await input(page, '#review-feedback', feedback);
  await click(page, '#review-form [type=submit]');
  await badge(page, id, awarded === .5 ? 'partial' : 'correct');
}

function makePaper() {
  const script = [
    'import sys',
    "sys.path.insert(0, '.'); sys.path.insert(0, 'tests')",
    'from pathlib import Path',
    'from tempfile import TemporaryDirectory',
    'from test_paper import render_sample, write_answer, photograph',
    'out = Path(sys.argv[1])',
    "with TemporaryDirectory(prefix='paper-source-', dir=out) as folder:",
    "    page, questions = render_sample('35879581.pdf', folder)",
    "write_answer(page, questions[0]['rect'], questions[0]['expected'][0])",
    "(out / 'fictional-student-paper.jpg').write_bytes(photograph(page, seed=11))",
  ].join('\n');
  const result = spawnSync(python, ['-B', '-c', script, artifact], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw Error('Could not create synthetic paper: ' + result.stderr);
}

async function main() {
  await assertPortFree();
  fs.mkdirSync(artifact, { recursive: true });
  const server = spawn(python, ['-B', 'run.py', '--port', String(port)], {
    cwd: root, windowsHide: true,
    env: { ...process.env, PYTHONUNBUFFERED: '1', AG_DATA_DIR: path.join(artifact, 'data'),
      AG_BOOTSTRAP_TOKEN: 'isolated-workspace-test-only', AG_SECURE_COOKIES: '0',
      OCR_MODEL_PATH: path.join(artifact, 'no-model') },
  });
  const log = fs.createWriteStream(path.join(artifact, 'server.log'));
  server.stdout.pipe(log); server.stderr.pipe(log);
  // Windows venv launchers can start a separate Python process. Remember the
  // server's own reported PID so cleanup also closes that child, without
  // enumerating or stopping any unrelated process.
  const serverProcesses = new Set([server.pid].filter(Boolean));
  server.stderr.on('data', chunk => {
    const match = chunk.toString().match(/Started server process \[(\d+)\]/);
    if (match) serverProcesses.add(Number(match[1]));
  });
  let browser;
  let spawnError;
  server.on('error', error => { spawnError = error; });
  try {
    let ready = false;
    for (let count = 0; count < 100; count += 1) {
      if (spawnError) throw spawnError;
      if (server.exitCode !== null) throw Error(`Isolated server exited with ${server.exitCode}; see ${artifact}`);
      try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch { /* Starting. */ }
      await pause(150);
    }
    assert(ready, 'Isolated server must start before the browser test.');
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    async function newPage(role) {
      const page = await (await browser.createBrowserContext()).newPage();
      page.on('pageerror', error => errors.push(role + ': ' + error.message));
      page.on('dialog', dialog => dialog.accept());
      await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
      await page.goto(base, { waitUntil: 'networkidle0' });
      return page;
    }
    const teacher = await newPage('teacher');
    const session = await api(teacher, '/bootstrap', 'POST', {
      token: 'isolated-workspace-test-only', name: 'Workspace Teacher', username: 'workspace.teacher', password: 'Isolated-password-123',
    });
    const worksheets = [];
    for (const filename of ['48544102.pdf', '35879581.pdf']) {
      const imported = await api(teacher, '/samples/import', 'POST', { filename });
      worksheets.push(await api(teacher, '/worksheets/' + imported.id, 'PUT', {
        title: imported.title, questions: imported.questions, revision: imported.revision, published: true, keys_confirmed: true,
      }));
    }
    const [addition, subtraction] = worksheets;

    // Workspace controls must not discard teacher draft fields or save them implicitly.
    await openRoute(teacher, 'worksheet/' + addition.id);
    await openPanel(teacher, '#editor-panel');
    await input(teacher, '#worksheet-title', 'Unsaved workspace title');
    await input(teacher, '#expected', '333');
    for (const action of ['zoom-in', 'zoom-out', 'zoom-fit', 'toggle-panel', 'toggle-panel', 'toggle-header', 'toggle-header', 'toggle-focus']) {
      await teacher.focus(`[data-action=${action}]`);
      await teacher.keyboard.press('Enter');
      assert.equal(await teacher.evaluate(() => document.activeElement?.dataset.action), action, `${action}: keyboard activation must retain focus on the control.`);
    }
    await teacher.keyboard.press('Escape');
    assert.equal(await teacher.evaluate(() => document.activeElement?.dataset.action), 'toggle-focus', 'Escape must restore focus to the focus-mode control.');
    assert.equal(await teacher.$eval('[data-action=toggle-focus]', element => element.getAttribute('aria-pressed')), 'false');
    checks.push('all six workspace controls retain keyboard focus and Escape restores focus after exiting');
    for (const action of ['toggle-focus', 'toggle-header', 'toggle-panel', 'toggle-panel', 'toggle-header', 'toggle-focus']) {
      await click(teacher, `[data-action=${action}]`);
    }
    await openPanel(teacher, '#editor-panel');
    assert.equal(await teacher.$eval('#worksheet-title', e => e.value), 'Unsaved workspace title');
    assert.equal(await teacher.$eval('#expected', e => e.value), '333');
    assert.equal((await api(teacher, '/worksheets/' + addition.id)).title, addition.title);
    assert((await teacher.$eval('#editor-status', e => e.textContent)).includes('Unsaved'));
    checks.push('focus/header/panel controls preserve unsaved teacher title and answer key without implicit save');
    await teacher.setViewport({ width: 390, height: 667, deviceScaleFactor: 1, hasTouch: true });
    await pause(350);
    const smallTeacherSheetHeight = await teacher.$eval('#sheet-scroll', element => element.clientHeight);
    await teacher.screenshot({ path: path.join(artifact, '00-phone-teacher-editor.png'), fullPage: true });
    console.log(JSON.stringify({ smallTeacherSheetHeight, artifact }));
    assert(smallTeacherSheetHeight >= 120, 'The worksheet must retain usable height in a 390×667 teacher editor.');
    await teacher.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1, hasTouch: false });

    const pupil = await newPage('student');
    await api(pupil, '/register', 'POST', {
      name: 'Workspace Student', username: 'workspace.student', password: 'Isolated-password-123', class_code: session.user.class_code,
    });
    await pupil.reload({ waitUntil: 'networkidle0' });
    await click(pupil, `[data-action=start-worksheet][data-id="${addition.id}"]`);
    await pupil.waitForSelector('#answer-pad');
    const additionAttempt = await pupil.evaluate(() => location.hash.split('/')[1]);
    assert.equal(await pupil.$('.question-mark'), null, 'Draft answers must not show grading marks.');
    assert(!(await api(pupil, '/attempts/' + additionAttempt)).questions.some(q => 'expected' in q), 'Students must not receive marking keys.');
    await typeAnswer(pupil, 'add-1', addition.questions[0].expected[0]);
    await savedAnswer(pupil, additionAttempt, 'add-1', addition.questions[0].expected[0]);
    const initial = await metrics(pupil, 'add-1');
    assert.equal(initial.tag, 'svg', 'Numeric answers must use page-coordinate SVG typography.');
    assert.equal(initial.anchor, 'middle', 'Addition answers must be centered.');
    assert(Math.abs(initial.center - .5) < .08, 'Addition answer must visibly align to the answer-box center.');
    await click(pupil, '[data-action=toggle-panel]');
    await pause(350);
    const expanded = await metrics(pupil, 'add-1');
    proportional(initial, expanded, 'Sidebar collapse');
    assert(expanded.sheetWidth >= initial.sheetWidth, 'Closing the sidebar must make room for the worksheet.');
    await click(pupil, '[data-action=zoom-in]');
    await pause(350);
    const zoomed = await metrics(pupil, 'add-1');
    proportional(expanded, zoomed, 'Worksheet zoom');
    assert(zoomed.sheetWidth > expanded.sheetWidth * 1.03, 'Zoom in must visibly enlarge the worksheet.');
    await click(pupil, '[data-action=zoom-fit]');
    await openPanel(pupil);
    assert.equal(await pupil.$eval('#typed-answer', e => e.value), addition.questions[0].expected[0]);
    checks.push('addition text centered in SVG and scales with worksheet through sidebar collapse and zoom');
    await typeAnswer(pupil, 'add-2', '999');
    await savedAnswer(pupil, additionAttempt, 'add-2', '999');
    await selectQuestion(pupil, 'add-3');
    await drawStroke(pupil);
    await savedAnswer(pupil, additionAttempt, 'add-3', null);
    const originalInk = JSON.stringify((await api(pupil, '/attempts/' + additionAttempt)).answers['add-3']);
    for (const action of ['toggle-focus', 'zoom-in', 'zoom-out', 'toggle-header', 'toggle-header', 'toggle-focus']) {
      await click(pupil, `[data-action=${action}]`);
    }
    await pupil.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 });
    await pause(450);
    await pupil.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    await openPanel(pupil);
    assert.equal(JSON.stringify((await api(pupil, '/attempts/' + additionAttempt)).answers['add-3']), originalInk, 'Workspace changes must preserve normalized ink evidence exactly.');
    assert(await pupil.$eval('#answer-pad', canvas => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((value, i) => i % 4 === 3 && value > 0);
    }), 'Saved handwriting must remain visible after resizing.');
    checks.push('ink evidence and visible answer-pad handwriting survive focus/zoom/header/viewport changes');
    await pupil.screenshot({ path: path.join(artifact, '01-student-workspace.png'), fullPage: true });
    await click(pupil, '[data-action=submit-attempt]');
    await click(pupil, 'dialog[open] [data-action=confirm-dialog]');
    await marked(pupil, additionAttempt);
    await badge(pupil, 'add-1', 'correct');
    await badge(pupil, 'add-2', 'incorrect');
    await badge(pupil, 'add-3', 'pending_review');
    assert.equal(await pupil.$$eval('.question-mark', marks => marks.length), addition.questions.length);
    checks.push('student worksheet shows correct, wrong and pending marks for every submitted question');
    await pupil.screenshot({ path: path.join(artifact, '02-student-marks.png'), fullPage: true });

    await openRoute(teacher, 'attempt/' + additionAttempt);
    await badge(teacher, 'add-1', 'correct');
    await badge(teacher, 'add-2', 'incorrect');
    await badge(teacher, 'add-3', 'pending_review');
    await click(teacher, '.question-mark[data-id="add-3"]');
    await openPanel(teacher);
    await input(teacher, '#review-feedback', 'Unsaved review survives workspace controls.');
    await click(teacher, '[data-action=toggle-focus]');
    await click(teacher, '[data-action=toggle-focus]');
    await openPanel(teacher);
    assert.equal(await teacher.$eval('#review-feedback', e => e.value), 'Unsaved review survives workspace controls.');
    await review(teacher, 'add-3', .5, 'Partial credit after checking this fictional handwriting.');
    await pupil.reload({ waitUntil: 'networkidle0' });
    await badge(pupil, 'add-3', 'partial');
    assert.equal((await api(pupil, '/attempts/' + additionAttempt)).summary.pending, 0);
    checks.push('teacher sees the same marks, can select a mark and award partial credit, and student sees updated marks');
    await teacher.screenshot({ path: path.join(artifact, '03-teacher-partial-mark.png'), fullPage: true });

    await pupil.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, hasTouch: true });
    await pupil.reload({ waitUntil: 'networkidle0' });
    await openPanel(pupil);
    await pupil.screenshot({ path: path.join(artifact, '04-phone-panel-open.png'), fullPage: true });
    await click(pupil, '[data-action=toggle-panel]');
    await openPanel(pupil);
    await click(pupil, '[data-action=toggle-focus]');
    await click(pupil, '[data-action=zoom-in]');
    assert.equal(await pupil.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false, 'Phone layout must keep zoom overflow inside the worksheet scroller.');
    assert(await visible(pupil, '[data-action=toggle-focus]'), 'Focus exit must remain visible on a phone.');
    await pupil.screenshot({ path: path.join(artifact, '04-phone-focus.png'), fullPage: true });
    await click(pupil, '[data-action=toggle-focus]');
    await click(pupil, '[data-action=zoom-fit]');
    checks.push('phone workspace has no horizontal body overflow and sidebar/focus controls remain reachable');

    await pupil.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    await click(pupil, '[data-action=library]');
    await click(pupil, `[data-action=start-worksheet][data-id="${subtraction.id}"]`);
    await pupil.waitForSelector('#answer-pad');
    const subtractionAttempt = await pupil.evaluate(() => location.hash.split('/')[1]);
    await typeAnswer(pupil, 'subtract-1', subtraction.questions[0].expected[0]);
    const rightAligned = await metrics(pupil, 'subtract-1');
    assert.equal(rightAligned.anchor, 'end', 'Subtraction answer must align under the right-hand digits.');
    assert(rightAligned.right > .8 && rightAligned.right <= 1.03, 'Subtraction text must visibly end near the right edge of its answer area.');
    await click(pupil, '[data-action=zoom-in]');
    await pause(350);
    proportional(rightAligned, await metrics(pupil, 'subtract-1'), 'Subtraction zoom');
    await click(pupil, '[data-action=zoom-fit]');
    await savedAnswer(pupil, subtractionAttempt, 'subtract-1', subtraction.questions[0].expected[0]);
    await pupil.reload({ waitUntil: 'networkidle0' });
    await selectQuestion(pupil, 'subtract-1');
    assert.equal((await metrics(pupil, 'subtract-1')).anchor, 'end', 'Right alignment must survive reload.');
    checks.push('subtraction typed answer is right aligned, scales with the printed page, and survives reload');
    await pupil.screenshot({ path: path.join(artifact, '05-subtraction-typography.png'), fullPage: true });

    // Paper results use the same on-sheet marks and teacher-review interactions.
    makePaper();
    await click(pupil, '[data-action=paper-upload]');
    await (await pupil.waitForSelector('#paper-files')).uploadFile(path.join(artifact, 'fictional-student-paper.jpg'));
    await click(pupil, '#paper-form [type=submit]');
    await marked(pupil, subtractionAttempt);
    const paper = await api(pupil, '/attempts/' + subtractionAttempt);
    assert.equal(paper.submission_mode, 'paper');
    assert.equal(paper.summary.pending, 1);
    await badge(pupil, 'subtract-1', 'pending_review');
    await badge(pupil, 'subtract-2', 'incorrect');
    assert((await pupil.$eval('#sheet-page img', image => image.getAttribute('src'))).includes('/paper/pages/0.png'));
    await openRoute(teacher, 'attempt/' + subtractionAttempt);
    await badge(teacher, 'subtract-1', 'pending_review');
    await review(teacher, 'subtract-1', 1, 'Teacher checked this fictional paper response.');
    await pupil.reload({ waitUntil: 'networkidle0' });
    await badge(pupil, 'subtract-1', 'correct');
    checks.push('paper page shows pending/blank marks and updates the on-sheet mark after teacher review');
    await pupil.screenshot({ path: path.join(artifact, '06-paper-result-marks.png'), fullPage: true });

    // Teachers can intentionally override inferred sample alignment. Verify the
    // actual form save and a new student's snapshot, not merely a CSS class.
    const custom = await api(teacher, '/samples/import', 'POST', { filename: '48544102.pdf' });
    await openRoute(teacher, 'worksheet/' + custom.id);
    await openPanel(teacher, '#editor-panel');
    await teacher.select('#answer-alignment', 'right');
    await click(teacher, '[data-action=select-question][data-id="add-2"]');
    await teacher.select('#answer-alignment', 'left');
    await click(teacher, '#keys-confirmed');
    await click(teacher, '[data-action=publish-worksheet]');
    await click(teacher, 'dialog[open] [data-action=confirm-dialog]');
    await teacher.waitForFunction(async id => {
      const worksheet = await (await fetch('/api/worksheets/' + id)).json();
      return worksheet.published && worksheet.questions[0].answer_alignment === 'right' && worksheet.questions[1].answer_alignment === 'left';
    }, {}, custom.id);
    const savedCustom = await api(teacher, '/worksheets/' + custom.id);
    assert.equal(savedCustom.questions[0].answer_alignment, 'right');
    assert.equal(savedCustom.questions[1].answer_alignment, 'left');
    await teacher.reload({ waitUntil: 'networkidle0' });
    await openPanel(teacher, '#editor-panel');
    assert.equal(await teacher.$eval('#answer-alignment', element => element.value), 'right', 'Saved teacher alignment must reload.');
    // Importing an existing sample is idempotent; the first pupil already has
    // a marked attempt with its immutable original rubric. Use a fresh pupil.
    const freshPupil = await newPage('new student');
    await api(freshPupil, '/register', 'POST', {
      name: 'Alignment Student', username: 'alignment.student', password: 'Isolated-password-123', class_code: session.user.class_code,
    });
    await freshPupil.reload({ waitUntil: 'networkidle0' });
    await click(freshPupil, `[data-action=start-worksheet][data-id="${custom.id}"]`);
    await freshPupil.waitForSelector('#answer-pad');
    await typeAnswer(freshPupil, 'add-1', custom.questions[0].expected[0]);
    await typeAnswer(freshPupil, 'add-2', custom.questions[1].expected[0]);
    assert.equal((await metrics(freshPupil, 'add-1')).anchor, 'end');
    assert.equal((await metrics(freshPupil, 'add-2')).anchor, 'start');
    checks.push('teacher Right/Left alignment choices survive publish/reload and render in new student attempts');
    await freshPupil.screenshot({ path: path.join(artifact, '07-custom-alignment.png'), fullPage: true });
    assert.deepEqual(errors, [], 'Browser JavaScript errors');
    const report = { passed: true, checks, browserErrors: errors, artifact };
    fs.writeFileSync(path.join(artifact, 'result.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (browser) {
      for (const [index, page] of (await browser.pages()).entries()) {
        await page.screenshot({ path: path.join(artifact, `failure-${index}.png`), fullPage: true }).catch(() => {});
      }
    }
    fs.writeFileSync(path.join(artifact, 'result.json'), JSON.stringify({ passed: false, checks, browserErrors: errors, error: error.stack, artifact }, null, 2));
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server.pid && server.exitCode === null) {
      for (const processID of [...serverProcesses].reverse()) {
        try { process.kill(processID, 'SIGTERM'); }
        catch (error) { if (error.code !== 'ESRCH') console.error('Could not stop isolated test process:', processID, error.message); }
      }
    }
    log.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
