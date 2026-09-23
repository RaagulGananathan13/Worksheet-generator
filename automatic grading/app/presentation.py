"""Presentation defaults for answer regions, including older rubric snapshots."""

from .samples import HASHES

_SUBTRACTION_IDS = frozenset(f"subtract-{number}" for number in range(1, 21))


def resolve_answer_alignment(question, sha256=None):
    """Resolve layout without rewriting the worksheet or an attempt's saved rubric."""
    alignment = question.get("answer_alignment", "auto")
    if alignment in {"left", "center", "right"}:
        return alignment
    if (sha256 == HASHES["35879581.pdf"] and question.get("kind") == "number"
            and question.get("id") in _SUBTRACTION_IDS):
        return "right"
    return "center"
