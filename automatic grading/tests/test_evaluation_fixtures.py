"""The photo evaluator must remain complete after the old prototype is removed."""

import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from tools import evaluate_handwriting as evaluation


class EvaluationFixtureTests(unittest.TestCase):
    def test_preserved_files_match_original_fingerprints(self):
        root = evaluation.PHOTO_FIXTURES
        manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(len(manifest["files"]), 18)
        self.assertEqual(len({record["file"] for record in manifest["files"]}), 18)
        for record in manifest["files"]:
            with self.subTest(file=record["file"]):
                path = root / record["file"]
                self.assertTrue(path.resolve().is_relative_to(root.resolve()))
                content = path.read_bytes()
                self.assertEqual(len(content), record["bytes"])
                self.assertEqual(hashlib.sha256(content).hexdigest(), record["sha256"])

    def test_all_six_photos_produce_the_original_38_labelled_examples(self):
        # Exercise real loading, alignment and ink isolation, without model inference.
        examples = list(evaluation.photo_examples())
        expected = {
            f"photo:{identifier}:{number}": label
            for _photo, identifier, labels in evaluation.PHOTO_LABELS
            for number, label in enumerate(labels, start=1)
        }
        self.assertEqual(len(examples), 38)
        self.assertEqual({example["id"]: example["label"] for example in examples}, expected)
        for example in examples:
            self.assertIn(example["evidence"]["status"], {"ink", "blank", "faint", "hidden"})
            if example["evidence"]["status"] == "ink":
                self.assertGreater(min(example["evidence"]["image"].size), 0)

    def test_missing_photos_fail_instead_of_reporting_an_empty_evaluation(self):
        with TemporaryDirectory() as directory, patch.object(evaluation, "PHOTO_FIXTURES", Path(directory)):
            with self.assertRaisesRegex(FileNotFoundError, "Photo evaluation fixture is missing"):
                next(evaluation.photo_examples())


if __name__ == "__main__":
    unittest.main()
