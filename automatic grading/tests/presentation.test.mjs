import test from 'node:test';
import assert from 'node:assert/strict';
import { typedAnswerLayout, questionMarkLayout } from '../static/presentation.js';

const page = { width: 612, height: 792 };
const question = (id = 'q1', rect = { x: .2, y: .2, w: .2, h: .06 }) => ({ id, page: 0, rect, kind: 'number' });
// Helvetica/Arial tabular numeral advance, in the same page units as the PDF.
const measure = (text, size) => text.length * size * .556;
const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-8, `${actual} should equal ${expected}`);
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test('one and two digit column answers share a units column; boxed answers are centered', () => {
  const q = { ...question(), answer_alignment: 'right' };
  const single = typedAnswerLayout(q, '2', page, measure);
  const double = typedAnswerLayout(q, '80', page, measure);
  assert.equal(single.anchor, 'end');
  near(single.x, double.x);
  near(single.x, single.width * .92);
  near(single.size, double.size);
  const boxed = typedAnswerLayout(question(), '10', page, measure);
  assert.equal(boxed.anchor, 'middle');
  near(boxed.x, boxed.width / 2);
  const left = typedAnswerLayout({ ...q, answer_alignment: 'left' }, '-9', page, measure);
  assert.equal(left.anchor, 'start');
  near(left.x, left.width * .08);
});

test('long numeric answers shrink inside their box without wrapping or changing the value', () => {
  const text = '-123456789.012345';
  const layout = typedAnswerLayout(question('narrow', { x: .1, y: .1, w: .04, h: .06 }), text, page, measure);
  assert.equal(layout.lines.length, 1);
  assert.equal(layout.lines[0].value, text);
  assert(measure(text, layout.size) <= layout.width * .84 + 1e-8);
  assert(layout.lines[0].y > 0 && layout.lines[0].y < layout.height);
});

test('text responses wrap within the answer area and preserve word order', () => {
  const q = { ...question('text', { x: .1, y: .1, w: .15, h: .16 }), kind: 'text' };
  const text = 'A small green tree beside a blue house';
  const layout = typedAnswerLayout(q, text, page, measure);
  assert(layout.lines.length > 1);
  assert.equal(layout.lines.map(line => line.value).join(' '), text);
  for (const line of layout.lines) {
    assert(measure(line.value, layout.size) <= layout.width - 4 + 1e-8);
    assert(line.y > 0 && line.y <= layout.height);
  }
});

test('marks distinguish all grading states and only include results on the current page', () => {
  const states = ['correct', 'incorrect', 'partial', 'pending_review'];
  const questions = states.map((_, i) => question(`q${i}`, { x: .2, y: .1 + i * .2, w: .2, h: .06 }));
  questions.push({ ...question('other-page'), page: 1 }, question('no-result'));
  const results = [...states.map((status, i) => ({ question_id: `q${i}`, status })), { question_id: 'other-page', status: 'correct' }];
  const marks = questionMarkLayout(questions, results, 0, page);
  assert.deepEqual(marks.map(mark => mark.result.status), states);
  assert(marks.every(mark => !mark.fallback));
});

test('marks avoid answer regions and earlier marks in a dense arithmetic grid, including the footer', () => {
  const questions = [];
  // The supplied column-subtraction layout has four columns and five rows.
  for (const x of [115, 338, 562, 798]) for (const y of [376, 569, 762, 955, 1148]) {
    questions.push(question(`q${questions.length}`, { x: x / 980, y: y / 1268, w: 104 / 980, h: 62 / 1268 }));
  }
  const results = questions.map(q => ({ question_id: q.id, status: 'correct' }));
  const marks = questionMarkLayout(questions, results, 0, page);
  assert.equal(marks.length, 20);
  marks.forEach((mark, index) => {
    assert(!mark.fallback, `Question ${index} must have room for feedback`);
    assert(mark.rect.x >= 0 && mark.rect.y >= 0 && mark.rect.x + mark.rect.w <= 1);
    assert((mark.rect.y + mark.rect.h) * page.height <= page.height - 28 + 1e-8);
    for (const q of questions) assert(!overlaps(mark.rect, q.rect), `Mark ${index} overlaps ${q.id}`);
    for (const earlier of marks.slice(0, index)) assert(!overlaps(mark.rect, earlier.rect));
    const q = mark.question;
    assert(mark.rect.y >= q.rect.y, 'Use column whitespace before covering operands above the answer');
  });
});

test('an impossible full-page layout has a compact, transparent-fallback mark inside the page', () => {
  const q = question('full-page', { x: 0, y: 0, w: 1, h: 1 });
  const [mark] = questionMarkLayout([q], [{ question_id: q.id, status: 'incorrect' }], 0, page);
  assert(mark.compact && mark.fallback);
  assert(mark.rect.x >= 0 && mark.rect.y >= 0 && mark.rect.x + mark.rect.w <= 1 && mark.rect.y + mark.rect.h <= 1);
});
