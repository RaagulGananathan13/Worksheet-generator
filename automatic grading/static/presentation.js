// Page-point geometry keeps typed answers and marks attached to the worksheet
// when the viewport, side panel, orientation or zoom changes.
export function typedAnswerLayout(question, text, page, measure) {
  const width = question.rect.w * page.width;
  const height = question.rect.h * page.height;
  const numeric = question.kind === 'number';
  const alignment = ['left', 'right', 'center'].includes(question.answer_alignment) ? question.answer_alignment : 'center';
  const padding = numeric ? width * 0.08 : Math.min(2, width * 0.08);
  const available = Math.max(0.1, width - 2 * padding);
  let size = numeric ? Math.min(28, height * 0.65) : Math.min(18, Math.max(7, height / 2.5));
  let lines;
  if (numeric) {
    lines = [String(text).replace(/\r?\n/g, ' ')];
    const length = measure(lines[0], size);
    if (length > available) size *= available / length;
  } else {
    const wrap = (fontSize) => String(text).split(/\r?\n/).flatMap((paragraph) => {
      const rows = [];
      let row = '';
      for (const word of paragraph.split(/\s+/)) {
        if (row && measure(`${row} ${word}`, fontSize) > available) { rows.push(row); row = ''; }
        for (const character of (row ? ` ${word}` : word)) {
          if (row && measure(row + character, fontSize) > available) { rows.push(row); row = ''; }
          row += character;
        }
      }
      rows.push(row);
      return rows;
    });
    lines = wrap(size);
    while (size > 6 && lines.length * size * 1.2 > height - 2) { size = Math.max(6, size - 1); lines = wrap(size); }
    if (lines.length * size * 1.2 > height) lines = ['See full answer in panel'];
  }
  const x = alignment === 'right' ? width - padding : alignment === 'left' ? padding : width / 2;
  const anchor = alignment === 'right' ? 'end' : alignment === 'left' ? 'start' : 'middle';
  const firstBaseline = height / 2 - (lines.length - 1) * size * 0.6 + size * (0.718 - 0.207) / 2;
  return { width, height, size, x, anchor, alignment, lines: lines.map((value, index) => ({ value, y: firstBaseline + index * size * 1.2 })) };
}

export const markLabels = { correct: 'Correct', incorrect: 'Wrong', partial: 'Partial', pending_review: 'Review' };

const intersects = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export function questionMarkLayout(questions, results, pageIndex, page) {
  const onPage = questions.filter((question) => question.page === pageIndex);
  const boxes = onPage.map((question) => ({ x: question.rect.x * page.width, y: question.rect.y * page.height, w: question.rect.w * page.width, h: question.rect.h * page.height }));
  const occupied = [...boxes];
  const output = [];
  const byID = new Map(results.map((result) => [result.question_id, result]));
  const bottomEdge = Math.min(28, page.height * 0.04);
  for (let index = 0; index < onPage.length; index += 1) {
    const question = onPage[index];
    const result = byID.get(question.id);
    if (!result || !markLabels[result.status]) continue;
    const region = boxes[index];
    let selected;
    // Prefer a compact mark beside a tight column before using space above it,
    // where the worksheet can contain printed operands outside the answer box.
    for (const [w, h, above] of [[52, 18, false], [14, 14, false], [52, 18, true], [14, 14, true]]) {
      const vertical = Math.min(Math.max(2, region.y + (region.h - h) / 2), page.height - bottomEdge - h);
      const horizontal = Math.min(Math.max(2, region.x + region.w - w), page.width - 2 - w);
      const candidates = above ? [{ x: horizontal, y: region.y - h - 4, w, h }] : [
        { x: region.x + region.w + 4, y: vertical, w, h },
        { x: horizontal, y: region.y + region.h + 4, w, h },
        { x: region.x - w - 4, y: vertical, w, h },
      ];
      selected = candidates.find((box) => box.x >= 2 && box.y >= 2 && box.x + box.w <= page.width - 2 && box.y + box.h <= page.height - bottomEdge && !occupied.some((other) => intersects(box, other)));
      if (selected) break;
    }
    // Dense custom layouts can fill the entire page. Keep the feedback visible
    // as a small corner marker; its full label remains available to assistive tech.
    const fallback = !selected;
    selected ||= { x: Math.max(2, Math.min(page.width - 16, region.x + region.w + 4)), y: Math.max(2, Math.min(page.height - 16, region.y + (region.h - 14) / 2)), w: 14, h: 14 };
    occupied.push(selected);
    output.push({ question, result, rect: { x: selected.x / page.width, y: selected.y / page.height, w: selected.w / page.width, h: selected.h / page.height }, compact: selected.w === 14, fallback });
  }
  return output;
}
