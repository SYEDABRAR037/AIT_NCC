#!/usr/bin/env python3
"""Convert pinned MiniFASNetV2/V1SE weights to local CPU ONNX artifacts.

Requires a separately cloned copy of the original Apache-2.0 source at the
revision recorded in scripts/download_models.py. The checkpoint is loaded with
weights_only=True; no arbitrary pickle object loading is permitted.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = ROOT / "models"
EXPECTED_SOURCE_REVISION = "b6d5f04ad78778917853b25c778acef6d5626d15"
INPUTS = {
    "MiniFASNetV2": "2.7_80x80_MiniFASNetV2.pth",
    "MiniFASNetV1SE": "4_0_0_80x80_MiniFASNetV1SE.pth",
}


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", required=True, type=Path, help="clone of minivision-ai/Silent-Face-Anti-Spoofing at the pinned commit")
    args = parser.parse_args()
    source = args.source_dir.resolve()
    if not (source / "src/model_lib/MiniFASNet.py").is_file() or not (source / "LICENSE").is_file():
        parser.error("--source-dir must be the original MiniFASNet source checkout including LICENSE")
    try:
        import subprocess
        revision = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip()
    except (OSError, subprocess.CalledProcessError) as error:
        parser.error(f"could not verify source Git revision: {error}")
    if revision != EXPECTED_SOURCE_REVISION:
        parser.error(f"source revision must be {EXPECTED_SOURCE_REVISION}, got {revision}")

    sys.path.insert(0, str(source))
    from src.model_lib.MiniFASNet import MiniFASNetV1SE, MiniFASNetV2  # noqa: E402

    converter = torch.onnx.export
    manifest_path = MODEL_DIR / "download-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    expected_digests = {
        "2.7_80x80_MiniFASNetV2.pth": "a5eb02e1843f19b5386b953cc4c9f011c3f985d0ee2bb9819eea9a142099bec0",
        "4_0_0_80x80_MiniFASNetV1SE.pth": "84ee1d37d96894d5e82de5a57df044ef80a58be2b218b5ed7cdfd875ec2f5990",
    }
    for model_name, weight_file in INPUTS.items():
        weights = MODEL_DIR / weight_file
        if not weights.is_file() or digest(weights) != expected_digests[weight_file]:
            raise RuntimeError(f"missing or unverified checkpoint: {weight_file}; run scripts/download_models.py first")
        constructor = MiniFASNetV2 if model_name == "MiniFASNetV2" else MiniFASNetV1SE
        # Upstream utility.get_kernel(80, 80) resolves to (5, 5), which is
        # required by these published 80x80 checkpoints (not MiniFASNet's
        # source constructor default of (7, 7)).
        model = constructor(conv6_kernel=(5, 5))
        state = torch.load(weights, map_location="cpu", weights_only=True)
        if not isinstance(state, dict):
            raise RuntimeError(f"checkpoint is not a state_dict: {weight_file}")
        if state and next(iter(state)).startswith("module."):
            state = {name.removeprefix("module."): tensor for name, tensor in state.items()}
        model.load_state_dict(state, strict=True)
        model.eval()
        sample = torch.zeros((1, 3, 80, 80), dtype=torch.float32)
        target = MODEL_DIR / f"{model_name}.onnx"
        converter(
            model, sample, str(target), export_params=True, opset_version=12,
            do_constant_folding=True, input_names=["bgr_0_255"],
            output_names=["class_logits"], dynamic_axes={"bgr_0_255": {0: "batch"}, "class_logits": {0: "batch"}},
        )
        manifest[f"{model_name}.onnx"] = {
            "file": target.name,
            "sha256": digest(target),
            "source_checkpoint": weight_file,
            "source_checkpoint_sha256": expected_digests[weight_file],
            "source_code_revision": EXPECTED_SOURCE_REVISION,
            "conversion": f"torch {torch.__version__}; ONNX opset 12; eval mode; input float32 BGR CHW in [0,255]",
        }
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print("Converted and hashed MiniFASNetV2.onnx and MiniFASNetV1SE.onnx in the ignored model directory.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
