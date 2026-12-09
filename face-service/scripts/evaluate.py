#!/usr/bin/env python3
"""Evaluate PAD and closed-set SFace matching on a consented local CSV dataset.

The script prints aggregate metrics only. It does not persist images, embeddings,
or per-person results. Run only with separately consenting local volunteers.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable

import numpy as np

from app.face_pipeline import FacePipeline, FacePipelineError, pipeline


UNKNOWN_SUBJECT = "unknown"
REQUIRED_COLUMNS = {"path", "label", "split", "subject_id"}


def cosine(left: Iterable[float], right: Iterable[float]) -> float:
    a = np.asarray(list(left), dtype=np.float32).reshape(-1)
    b = np.asarray(list(right), dtype=np.float32).reshape(-1)
    if a.size != 128 or b.size != 128 or not np.isfinite(a).all() or not np.isfinite(b).all():
        return -1.0
    denominator = float(np.linalg.norm(a) * np.linalg.norm(b))
    return float(np.dot(a, b) / denominator) if denominator > 1e-8 else -1.0


def match_embedding(
    probe: Iterable[float],
    gallery: dict[str, list[float]],
    match_min: float,
    margin_min: float,
) -> tuple[str | None, float, float]:
    if not gallery:
        return None, -1.0, -1.0
    probe_values = np.asarray(list(probe), dtype=np.float32).reshape(-1)
    if probe_values.size != 128 or not np.isfinite(probe_values).all():
        return None, -1.0, -1.0
    scores = sorted(((cosine(probe_values, vector), subject) for subject, vector in gallery.items()), reverse=True)
    best_score, best_subject = scores[0]
    margin = best_score - (scores[1][0] if len(scores) > 1 else -1.0)
    if best_score < match_min or margin < margin_min:
        return None, best_score, margin
    return best_subject, best_score, margin


def _read_manifest(path: Path) -> list[dict[str, str]]:
    with path.open("r", newline="", encoding="utf-8") as stream:
        reader = csv.DictReader(stream)
        if not reader.fieldnames or not REQUIRED_COLUMNS.issubset(reader.fieldnames):
            raise ValueError("MANIFEST_COLUMNS_INVALID")
        rows = list(reader)
    if not rows:
        raise ValueError("MANIFEST_EMPTY")
    for row in rows:
        row["label"] = row["label"].strip().lower()
        row["split"] = row["split"].strip().lower()
        row["subject_id"] = row["subject_id"].strip()
        if row["label"] not in {"live", "spoof"} or row["split"] not in {"gallery", "probe"}:
            raise ValueError("MANIFEST_VALUE_INVALID")
        if row["split"] == "gallery" and (row["label"] != "live" or not row["subject_id"] or row["subject_id"] == UNKNOWN_SUBJECT):
            raise ValueError("GALLERY_ROW_MUST_BE_KNOWN_LIVE_SUBJECT")
        if row["split"] == "probe" and row["label"] == "live" and not row["subject_id"]:
            raise ValueError("LIVE_PROBE_SUBJECT_REQUIRED")
    return rows


def evaluate_manifest(
    manifest_path: Path,
    *,
    face_pipeline: FacePipeline = pipeline,
    match_min: float | None = None,
    margin_min: float | None = None,
) -> dict[str, Any]:
    threshold = float(os.getenv("MATCH_MIN", "0.45")) if match_min is None else match_min
    margin_threshold = float(os.getenv("MARGIN_MIN", "0.08")) if margin_min is None else margin_min
    if not (0 < threshold < 1 and 0 <= margin_threshold < 1):
        raise ValueError("MATCH_THRESHOLD_CONFIG_INVALID")

    source = manifest_path.resolve()
    rows = _read_manifest(source)
    gallery_samples: dict[str, list[list[float]]] = defaultdict(list)
    probe_results: list[tuple[dict[str, str], dict[str, Any] | None]] = []
    decode_or_quality_failures = 0

    for row in rows:
        image_path = (source.parent / row["path"]).resolve()
        try:
            image = image_path.read_bytes()
        except OSError as error:
            raise ValueError("IMAGE_FILE_UNAVAILABLE") from error
        try:
            result = face_pipeline.process(image)
        except FacePipelineError:
            result = None
            decode_or_quality_failures += 1
        if row["split"] == "gallery":
            if result is not None and result["pad"]["live"]:
                gallery_samples[row["subject_id"]].append(result["embedding"])
        else:
            probe_results.append((row, result))

    gallery: dict[str, list[float]] = {}
    for subject, samples in gallery_samples.items():
        mean = np.asarray(samples, dtype=np.float32).mean(axis=0)
        norm = float(np.linalg.norm(mean))
        if norm > 1e-8:
            gallery[subject] = (mean / norm).tolist()
    if not gallery:
        raise ValueError("NO_VALID_GALLERY_SUBJECTS")

    live_total = spoof_total = live_accepts = spoof_accepts = 0
    genuine_total = genuine_correct = unknown_live_total = unknown_live_accepts = 0
    for row, result in probe_results:
        predicted_live = bool(result is not None and result["pad"]["live"])
        if row["label"] == "live":
            live_total += 1
            live_accepts += int(predicted_live)
        else:
            spoof_total += 1
            spoof_accepts += int(predicted_live)

        if row["label"] != "live":
            continue
        expected = row["subject_id"]
        if expected == UNKNOWN_SUBJECT:
            unknown_live_total += 1
        elif expected not in gallery:
            raise ValueError("LIVE_PROBE_SUBJECT_MISSING_FROM_GALLERY")
        else:
            genuine_total += 1
        matched = None
        if predicted_live and result is not None:
            matched, _, _ = match_embedding(result["embedding"], gallery, threshold, margin_threshold)
        if expected == UNKNOWN_SUBJECT:
            unknown_live_accepts += int(matched is not None)
        else:
            genuine_correct += int(matched == expected)

    return {
        "samples": {"gallery": sum(len(items) for items in gallery_samples.values()), "probes": len(probe_results), "subjects": len(gallery)},
        "pad": {
            "liveProbes": live_total,
            "spoofProbes": spoof_total,
            "apcer": spoof_accepts / spoof_total if spoof_total else None,
            "bpcer": (live_total - live_accepts) / live_total if live_total else None,
            "decodeOrQualityFailures": decode_or_quality_failures,
        },
        "recognition": {
            "genuineProbes": genuine_total,
            "falseRejectRate": (genuine_total - genuine_correct) / genuine_total if genuine_total else None,
            "unknownLiveProbes": unknown_live_total,
            "falseAcceptRate": unknown_live_accepts / unknown_live_total if unknown_live_total else None,
        },
        "thresholds": {"matchMin": threshold, "marginMin": margin_threshold},
        "limitations": "Local volunteer evaluation only; results are not production clearance or a guarantee against spoofing.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="CSV with path,label,split,subject_id; image paths are relative to this file")
    args = parser.parse_args()
    try:
        summary = evaluate_manifest(args.manifest)
    except (OSError, ValueError) as error:
        # Never echo filenames, identities, image contents, or exception details.
        print(json.dumps({"error": str(error) if str(error).isupper() else "EVALUATION_FAILED"}))
        return 2
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
