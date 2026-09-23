"""Answer layout remains compatible with saved rubrics and replay fixtures."""

import copy
import unittest

from pydantic import ValidationError

from app.presentation import resolve_answer_alignment
from app.samples import HASHES, PRESETS
from app.schemas import Question


class AnswerPresentationTests(unittest.TestCase):
    def test_old_subtraction_snapshot_gets_layout_without_mutation(self):
        question = copy.deepcopy(PRESETS["35879581.pdf"]["questions"][0])
        question.pop("answer_alignment")
        original = copy.deepcopy(question)
        self.assertEqual(resolve_answer_alignment(question, HASHES["35879581.pdf"]), "right")
        self.assertEqual(question, original)
        self.assertEqual(Question(**question).answer_alignment, "auto")

    def test_sample_fallback_requires_the_actual_document_and_known_field(self):
        question = {"id": "subtract-1", "kind": "number"}
        self.assertEqual(resolve_answer_alignment(question), "center")
        self.assertEqual(resolve_answer_alignment(question, HASHES["48544102.pdf"]), "center")
        self.assertEqual(resolve_answer_alignment({**question, "id": "subtract-21"}, HASHES["35879581.pdf"]), "center")
        self.assertEqual(resolve_answer_alignment({**question, "kind": "text"}, HASHES["35879581.pdf"]), "center")

    def test_explicit_alignment_wins_and_invalid_values_are_rejected(self):
        question = copy.deepcopy(PRESETS["35879581.pdf"]["questions"][0])
        for alignment in ("left", "center", "right"):
            question["answer_alignment"] = alignment
            self.assertEqual(Question(**question).answer_alignment, alignment)
            self.assertEqual(resolve_answer_alignment(question, HASHES["35879581.pdf"]), alignment)
        question["answer_alignment"] = "justify"
        with self.assertRaises(ValidationError):
            Question(**question)


if __name__ == "__main__":
    unittest.main()
