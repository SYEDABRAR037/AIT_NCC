#!/usr/bin/env python3
"""Fetch pinned local-development artifacts and verify their SHA-256 digests.

Artifacts stay under the ignored face-service/models directory and must never
be committed. This tool fetches public upstream weights only; it does not read
cadet data or any environment secret.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import tempfile
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = ROOT / "models"
ARTIFACTS = {
    "face_detection_yunet_2023mar.onnx": {
        "url": "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        "sha256": "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        "license": "MIT (OpenCV Zoo model directory)",
        "revision": "opencv/opencv_zoo@48b10fa505aeb51fbd127fc60a5c660040e823b7",
    },
    "face_recognition_sface_2021dec.onnx": {
        "url": "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
        "sha256": "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
        "license": "Apache-2.0 (OpenCV Zoo model directory)",
        "revision": "opencv/opencv_zoo@48b10fa505aeb51fbd127fc60a5c660040e823b7",
    },
    "2.7_80x80_MiniFASNetV2.pth": {
        "url": "https://raw.githubusercontent.com/minivision-ai/Silent-Face-Anti-Spoofing/b6d5f04ad78778917853b25c778acef6d5626d15/resources/anti_spoof_models/2.7_80x80_MiniFASNetV2.pth",
        "sha256": "a5eb02e1843f19b5386b953cc4c9f011c3f985d0ee2bb9819eea9a142099bec0",
        "license": "Apache-2.0 (upstream repository LICENSE; artifact redistribution rights still require owner review)",
        "revision": "minivision-ai/Silent-Face-Anti-Spoofing@b6d5f04ad78778917853b25c778acef6d5626d15",
    },
    "4_0_0_80x80_MiniFASNetV1SE.pth": {
        "url": "https://raw.githubusercontent.com/minivision-ai/Silent-Face-Anti-Spoofing/b6d5f04ad78778917853b25c778acef6d5626d15/resources/anti_spoof_models/4_0_0_80x80_MiniFASNetV1SE.pth",
        "sha256": "84ee1d37d96894d5e82de5a57df044ef80a58be2b218b5ed7cdfd875ec2f5990",
        "license": "Apache-2.0 (upstream repository LICENSE; artifact redistribution rights still require owner review)",
        "revision": "minivision-ai/Silent-Face-Anti-Spoofing@b6d5f04ad78778917853b25c778acef6d5626d15",
    },
    "face_landmarker.task": {
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "sha256": "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
        "license": "Apache-2.0 per Google MediaPipe Face Mesh model card; model provenance and intended-use limits remain subject to institutional review",
        "revision": "google-ai-edge/mediapipe-models/face_landmarker/float16/1",
    },
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_one(name: str, metadata: dict, replace: bool) -> dict:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    target = MODEL_DIR / name
    if target.exists():
        actual = sha256(target)
        if actual == metadata["sha256"]:
            return {**metadata, "file": name, "sha256": actual, "status": "verified-existing"}
        if not replace:
            raise RuntimeError(f"{name} exists with a different digest; inspect it or rerun with --replace")

    fd, temporary_name = tempfile.mkstemp(prefix=f".{name}.", suffix=".download", dir=MODEL_DIR)
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        request = urllib.request.Request(metadata["url"], headers={"User-Agent": "AIT-NCC-local-model-fetch/1"})
        with urllib.request.urlopen(request, timeout=120) as response, temporary.open("wb") as output:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                output.write(chunk)
        actual = sha256(temporary)
        if actual != metadata["sha256"]:
            raise RuntimeError(f"SHA-256 mismatch for {name}: expected {metadata['sha256']}, got {actual}")
        temporary.replace(target)
        return {**metadata, "file": name, "sha256": actual, "status": "downloaded-and-verified"}
    finally:
        temporary.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--replace", action="store_true", help="replace mismatched existing model files after verification")
    args = parser.parse_args()
    output = MODEL_DIR / "download-manifest.json"
    try:
        manifest = json.loads(output.read_text(encoding="utf-8")) if output.exists() else {}
    except (OSError, json.JSONDecodeError):
        manifest = {}
    manifest.update({name: download_one(name, metadata, args.replace) for name, metadata in ARTIFACTS.items()})
    output.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    for name, item in manifest.items():
        print(f"{item['status']}: {name} sha256={item['sha256']}")
    print(f"Wrote verified local-only manifest: {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
