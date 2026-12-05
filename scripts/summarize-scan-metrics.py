#!/usr/bin/env python3
from __future__ import annotations
"""Summarize local scan-metrics JSONL without printing identities or raw records."""
import json
import math
import sys
from collections import Counter
from pathlib import Path


def percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * pct
    low = math.floor(position)
    high = math.ceil(position)
    if low == high:
        return ordered[low]
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def main() -> int:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "backend/.local/scan-metrics.jsonl")
    if not path.is_file():
        print(f"Metrics file not found: {path}", file=sys.stderr)
        return 2
    outcomes: Counter[str] = Counter()
    latencies: list[float] = []
    with path.open(encoding="utf-8") as stream:
        for line_number, line in enumerate(stream, 1):
            try:
                row = json.loads(line)
                verdict = row.get("verdict")
                latency = row.get("roundTripMs")
                if not isinstance(verdict, str) or isinstance(latency, bool) or not isinstance(latency, (int, float)) or latency < 0:
                    raise ValueError("invalid verdict or latency")
                outcomes[verdict] += 1
                latencies.append(float(latency))
            except (json.JSONDecodeError, ValueError) as error:
                print(f"Invalid metrics record at line {line_number}: {error}", file=sys.stderr)
                return 2
    print(f"Frames: {len(latencies)}")
    for verdict, count in sorted(outcomes.items()):
        print(f"{verdict}: {count}")
    print(f"round-trip p50 ms: {percentile(latencies, 0.50) if latencies else 'n/a'}")
    print(f"round-trip p95 ms: {percentile(latencies, 0.95) if latencies else 'n/a'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
