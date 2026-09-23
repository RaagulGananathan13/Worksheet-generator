"""Compatibility and geometry tests for the permissive PDF implementation."""

from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import sys
import unittest

from PIL import Image
from pypdf import PdfReader, PdfWriter
import pypdfium2 as pdfium
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase.pdfmetrics import stringWidth

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from app import documents_permissive as documents
from app import samples


def make_pdf(rotation=0, pages=1):
    output = BytesIO()
    canvas = Canvas(output, pagesize=(612, 792))
    for _ in range(pages):
        canvas.drawString(100, 650, "Original worksheet text")
        canvas.showPage()
    canvas.save()
    if not rotation:
        return output.getvalue()
    source = PdfReader(BytesIO(output.getvalue()))
    writer = PdfWriter()
    for page in source.pages:
        page.rotate(rotation)
        writer.add_page(page)
    rotated = BytesIO()
    writer.write(rotated)
    return rotated.getvalue()


class PermissiveDocumentTests(unittest.TestCase):
    def setUp(self):
        self.temporary = TemporaryDirectory(prefix=".pdf-tests-", dir=ROOT)
        self.directory = Path(self.temporary.name)

    def tearDown(self):
        self.temporary.cleanup()

    def test_all_six_sample_pdfs_render_with_source_bytes_preserved(self):
        for sample in samples.list_samples():
            with self.subTest(sample=sample["filename"]):
                source, _ = samples.load_sample(sample["filename"])
                result = documents.import_pdf(source, self.directory)
                self.assertEqual((self.directory / result["filename"]).read_bytes(), source)
                self.assertEqual(result["sha256"], hashlib.sha256(source).hexdigest())
                self.assertEqual(len(result["pages"]), 1)
                self.assertAlmostEqual(result["pages"][0]["width"], 612, places=2)
                with Image.open(self.directory / f"{result['sha256']}-0.png") as image:
                    self.assertLessEqual(max(image.size), 1800)
                    self.assertGreater(image.width, 1000)
                    self.assertLess(image.convert("L").getextrema()[0], 100)

    def test_rotated_background_and_vector_ink_alignment(self):
        for rotation in (0, 90, 180, 270):
            with self.subTest(rotation=rotation):
                source = make_pdf(rotation)
                result = documents.import_pdf(source, self.directory)
                width, height = (792, 612) if rotation in (90, 270) else (612, 792)
                self.assertEqual(result["pages"], [{"width": width, "height": height}])
                question = {"id": "q1", "label": "Q1", "page": 0, "kind": "manual", "points": 2, "rect": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.1}, "options": []}
                attempt = {"id": "a1", "title": "Rotation", "student_name": "Pupil", "pages": result["pages"], "questions": [question], "results": [], "summary": {}, "answers": {"q1": {"strokes": [{"width": 0.05, "points": [{"x": 0.2, "y": 0.5, "p": 0.5}, {"x": 0.8, "y": 0.5, "p": 0.5}]}]}}}
                report = documents.report_pdf(self.directory / result["filename"], attempt)
                document = pdfium.PdfDocument(report)
                try:
                    self.assertEqual(len(document), 2)
                    self.assertEqual(document.get_page_size(0), (width, height))
                    page = document.get_page(0)
                    try:
                        self.assertEqual(page.get_rotation(), 0)
                        bitmap = page.render(scale=1)
                        try:
                            image = bitmap.to_pil()
                            try:
                                red, green, blue = image.convert("RGB").getpixel((round(0.35 * width), round(0.25 * height)))
                                self.assertLess(red, 80)
                                self.assertLess(green, 100)
                                self.assertGreater(blue, red)
                            finally:
                                image.close()
                        finally:
                            bitmap.close()
                    finally:
                        page.close()
                finally:
                    document.close()
                self.assertEqual((self.directory / result["filename"]).read_bytes(), source)

    def test_searchable_summary_choice_and_typed_answer(self):
        result = documents.import_pdf(make_pdf(), self.directory)
        questions = [
            {"id": "q1", "label": "Number", "page": 0, "kind": "number", "points": 2, "rect": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.1}, "options": []},
            {"id": "q2", "label": "Choice", "page": 0, "kind": "choice", "points": 1, "rect": {"x": 0.2, "y": 0.5, "w": 0.3, "h": 0.1}, "options": [{"value": "yes", "label": "Yes", "rect": {"x": 0.2, "y": 0.5, "w": 0.1, "h": 0.1}}]},
        ]
        attempt = {
            "id": "a1", "title": "Marked", "student_name": "Pupil", "pages": result["pages"], "questions": questions,
            "answers": {"q1": {"text": "9"}, "q2": {"text": "yes"}},
            "results": [{"question_id": "q1", "label": "Number", "awarded": 2, "max_points": 2, "status": "correct", "recognized_text": "9", "feedback": "Correct."}, {"question_id": "q2", "label": "Choice", "awarded": 1, "max_points": 1, "status": "correct", "recognized_text": "yes", "feedback": "Correct."}],
            "summary": {"earned": 3, "total": 3, "pending": 0, "percentage": 100, "final": True},
        }
        report = documents.report_pdf(self.directory / result["filename"], attempt)
        reader = PdfReader(BytesIO(report))
        self.assertEqual(len(reader.pages), 2)
        self.assertIn("Final marks: 3 / 3", reader.pages[-1].extract_text())
        self.assertIn("Answer recorded: yes", reader.pages[-1].extract_text())
        self.assertIn("9", reader.pages[0].extract_text())

    def test_limits_corruption_encryption_and_missing_cache(self):
        for content in (b"invalid", b"%PDF-broken", make_pdf(pages=11)):
            with self.assertRaises(ValueError):
                documents.import_pdf(content, self.directory)
        writer = PdfWriter()
        writer.add_page(PdfReader(BytesIO(make_pdf())).pages[0])
        writer.encrypt("password")
        encrypted = BytesIO()
        writer.write(encrypted)
        with self.assertRaises(ValueError):
            documents.import_pdf(encrypted.getvalue(), self.directory)
        # A valid original can rebuild a missing page cache without mutation.
        original = make_pdf()
        path = self.directory / "original.pdf"
        path.write_bytes(original)
        report = documents.report_pdf(path, {"title": "Repair", "questions": [], "answers": {}, "results": [], "summary": {}})
        self.assertTrue(report.startswith(b"%PDF-"))
        self.assertEqual(path.read_bytes(), original)

    def test_typed_numbers_share_units_column_and_scale_with_answer_area(self):
        source, preset = samples.load_sample("35879581.pdf")
        metadata = documents.import_pdf(source, self.directory)
        questions = [dict(question) for question in preset["questions"][:2]]
        # Exercise pre-existing rubric snapshots without the new optional field.
        for question in questions:
            question.pop("answer_alignment")
        attempt = {"pages": metadata["pages"], "questions": questions, "results": [], "summary": {},
                   "answers": {questions[0]["id"]: {"text": "80"}, questions[1]["id"]: {"text": "2"}}}
        report = documents.report_pdf(self.directory / metadata["filename"], attempt)
        positioned = {}

        def visit(text, _cm, tm, _font, size):
            if text.strip() in {"80", "2"}:
                positioned[text.strip()] = (tm[4], tm[5], size)

        PdfReader(BytesIO(report)).pages[0].extract_text(visitor_text=visit)
        self.assertEqual(set(positioned), {"80", "2"})
        edges = [x + stringWidth(text, "Helvetica", size) for text, (x, _y, size) in positioned.items()]
        self.assertAlmostEqual(edges[0], edges[1], places=3)
        area = questions[0]["rect"]
        self.assertAlmostEqual(edges[0], (area["x"] + area["w"] * .92) * 612, places=3)
        self.assertAlmostEqual(positioned["80"][2], min(28, area["h"] * 792 * .65), places=3)

    def test_result_symbols_and_searchable_states_are_beside_answers_on_paper(self):
        metadata = documents.import_pdf(make_pdf(), self.directory)
        questions, results = [], []
        states = [("correct", 1), ("incorrect", 0), ("pending_review", None), ("partial", .5)]
        for index, (status, awarded) in enumerate(states):
            questions.append({"id": f"q{index}", "page": 0, "kind": "number", "label": f"Q{index}",
                              "rect": {"x": .90, "y": .20 + .15 * index, "w": .09, "h": .06}})
            results.append({"question_id": f"q{index}", "label": f"Q{index}", "status": status,
                            "awarded": awarded, "max_points": 1, "feedback": ""})
        paper_image = self.directory / "student-paper.png"
        Image.new("RGB", (612, 792), (224, 230, 242)).save(paper_image)
        attempt = {"pages": metadata["pages"], "questions": questions, "results": results, "answers": {},
                   "summary": {}, "submission_mode": "paper"}
        report = documents.report_pdf(self.directory / metadata["filename"], attempt, backgrounds=[paper_image])
        page_text = PdfReader(BytesIO(report)).pages[0].extract_text()
        for label in ("Correct", "Incorrect", "Review", "0.5/1"):
            self.assertIn(label, page_text)
        document = pdfium.PdfDocument(report)
        try:
            page = document.get_page(0)
            try:
                bitmap = page.render(scale=2)
                try:
                    image = bitmap.to_pil().convert("RGB")
                    self.assertEqual(image.getpixel((600, 760)), (224, 230, 242))
                    for index, question in enumerate(questions):
                        box = documents._result_marker_box(question, 612, 792, 52, 18, questions)
                        self.assertIsNotNone(box)
                        x, y, width, height = box
                        area = question["rect"]
                        self.assertGreaterEqual(y, (area["y"] + area["h"]) * 792,
                                                "A right-edge answer must keep its mark outside the answer box")
                        pixels = image.crop((round(x * 2), round(y * 2), round((x + 18) * 2), round((y + height) * 2))).getdata()
                        if index == 0:
                            colored = sum(g > r * 1.6 and g > b * 1.2 for r, g, b in pixels)
                        elif index == 1:
                            colored = sum(r > g * 1.8 and r > b * 1.8 for r, g, b in pixels)
                        else:
                            colored = sum(r > g * 1.3 and g > b * 2 for r, g, b in pixels)
                        self.assertGreater(colored, 20, "The PDF must render a visible vector result symbol")
                    image.close()
                finally:
                    bitmap.close()
            finally:
                page.close()
        finally:
            document.close()

    def test_result_badges_avoid_other_questions_and_previous_badges(self):
        question = {"id": "q1", "page": 0, "rect": {"x": .2, "y": .2, "w": .2, "h": .1}}
        other = {"id": "q2", "page": 0, "rect": {"x": .4, "y": .2, "w": .2, "h": .1}}
        first = documents._result_marker_box(question, 612, 792, 52, 18, [question, other])
        self.assertGreaterEqual(first[1], .3 * 792)
        second = documents._result_marker_box(question, 612, 792, 52, 18, [question, other], [first])
        self.assertLessEqual(second[0] + second[2], .2 * 612)

    def test_bottom_row_result_badge_preserves_worksheet_footer(self):
        questions = samples.PRESETS["35879581.pdf"]["questions"]
        question = questions[-1]
        box = documents._result_marker_box(question, 612, 792, 52, 18, questions)
        self.assertIsNotNone(box)
        x, y, width, height = box
        self.assertLessEqual(y + height, 792 - 28)
        self.assertLessEqual(x + width, question["rect"]["x"] * 612,
                             "At the bottom right, use the whitespace beside the answer instead of the footer or operands")

    def test_crowded_bottom_row_uses_compact_margin_symbol_before_printed_operands(self):
        questions = samples.PRESETS["35879581.pdf"]["questions"]
        output = BytesIO()
        canvas = Canvas(output, pagesize=(612, 792))
        markers = []
        result = {"status": "correct", "awarded": 1, "max_points": 1}
        for question in questions:
            documents._draw_result_marker(canvas, question, result, 612, 792, questions, markers)
        x, y, width, height = markers[-1]
        area = questions[-1]["rect"]
        self.assertGreaterEqual(x, (area["x"] + area["w"]) * 612)
        self.assertGreaterEqual(y, area["y"] * 792)
        self.assertLessEqual(y + height, 792 - 28)
        self.assertEqual((width, height), (14, 14))
        canvas.showPage()
        canvas.save()
        self.assertEqual(PdfReader(BytesIO(output.getvalue())).pages[0].extract_text().count("Correct"), 20)

    def test_parallel_requests_are_serialized_around_native_pdfium(self):
        inputs = [make_pdf(rotation) for rotation in (0, 90, 180, 270)]
        with ThreadPoolExecutor(max_workers=4) as executor:
            results = list(executor.map(lambda data: documents.import_pdf(data, self.directory), inputs))
        self.assertEqual(len(results), 4)
        self.assertTrue(all((self.directory / result["filename"]).is_file() for result in results))


if __name__ == "__main__":
    unittest.main()
