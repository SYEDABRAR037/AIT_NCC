"""Stateless helpers for one request's bounded SFace roster gallery.

Nothing in this module stores a gallery between requests or keys biometric
state by an operator/session identifier.
"""

from typing import Sequence

import numpy as np

from .schemas import AtomicRosterTemplate


def score_embedding_against_gallery(
    probe: np.ndarray,
    templates: Sequence[AtomicRosterTemplate],
) -> tuple[str, float, float]:
    """Return best subject, cosine score and separation margin for one frame."""
    matrix: np.ndarray | None = None
    norms: np.ndarray | None = None
    scores: np.ndarray | None = None
    try:
        if probe.shape != (128,) or not np.isfinite(probe).all():
            raise ValueError("PROBE_INVALID")
        matrix = np.asarray([row.embedding for row in templates], dtype=np.float32)
        if matrix.shape != (len(templates), 128) or not np.isfinite(matrix).all():
            raise ValueError("GALLERY_TEMPLATE_INVALID")
        norms = np.linalg.norm(matrix, axis=1)
        probe_norm = float(np.linalg.norm(probe))
        if probe_norm <= 1e-8 or np.any(norms <= 1e-8):
            raise ValueError("GALLERY_TEMPLATE_INVALID")
        scores = np.clip((matrix @ probe) / (norms * probe_norm), -1.0, 1.0)
        order = np.argsort(scores, kind="stable")[::-1]
        best_index = int(order[0])
        best_score = float(scores[best_index])
        runner_up = float(scores[int(order[1])]) if len(order) > 1 else -1.0
        return templates[best_index].cadet_id, best_score, best_score - runner_up
    finally:
        if scores is not None:
            scores.fill(0)
        if norms is not None:
            norms.fill(0)
        if matrix is not None:
            matrix.fill(0)
