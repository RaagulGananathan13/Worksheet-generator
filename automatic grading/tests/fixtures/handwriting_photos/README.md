# Photographed handwriting evaluation fixtures

Six original photographs, six blank worksheet images and six answer-region JSON
files are preserved byte-for-byte from the retired root `OCR/` prototype. Together
they provide the 38 labelled answers used by `tools/evaluate_handwriting.py --photos`.
`manifest.json` records each original path, size and SHA-256 fingerprint.

- `photos/`: handwritten worksheet photographs.
- `blank_templates/`: matching unmarked page images used for alignment and ink isolation.
- `regions/`: original template records used only to locate answer areas.

No prototype Python code, credentials, environments, downloaded models, uploads
or caches were copied. The current application uses its own `app/ocr.py` and local
models in `data/models`. These fixtures are for development evaluation only and
are excluded from the production Docker image along with the rest of `tests/`.

Labels are separate from model inputs. This small historical set does not establish
classroom accuracy. See [evaluation methodology](../../../docs/OCR-EVALUATION.md).
