"""Process-local active challenge state; no frames, templates, or identity are persisted."""
from __future__ import annotations

import os
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Optional

import numpy as np


class ActiveLivenessError(ValueError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def cosine_similarity(left: list[float], right: list[float]) -> float:
    a = np.asarray(left, dtype=np.float32)
    b = np.asarray(right, dtype=np.float32)
    denominator = float(np.linalg.norm(a) * np.linalg.norm(b))
    return float(np.dot(a, b) / denominator) if denominator > 1e-8 else -1.0


def blink_event(closed_seen: bool, left_ear: float, right_ear: float) -> tuple[bool, bool]:
    close_threshold = float(os.getenv("BLINK_EAR_CLOSE", "0.18"))
    open_threshold = float(os.getenv("BLINK_EAR_OPEN", "0.23"))
    if not (0.05 <= close_threshold < open_threshold <= 0.5):
        raise ActiveLivenessError("ACTIVE_LIVENESS_CONFIG_INVALID")
    ear = (left_ear + right_ear) / 2.0
    if ear <= close_threshold:
        return True, False
    if closed_seen and ear >= open_threshold:
        return closed_seen, True
    return closed_seen, False


def select_challenge(mode: str) -> str:
    if mode == "blink":
        return "BLINK"
    if mode == "random":
        return secrets.choice(("BLINK", "TURN_LEFT", "TURN_RIGHT"))
    if mode == "off":
        return "OFF"
    raise ActiveLivenessError("ACTIVE_LIVENESS_CONFIG_INVALID")


@dataclass
class ActiveChallenge:
    session_id: str
    challenge_id: str
    action: str
    baseline_embedding: list[float]
    baseline_yaw: float
    issued_at: float
    deadline: Optional[float]
    closed_seen: bool = False
    target_seen: bool = False
    passed: bool = False
    verify_expires_at: Optional[float] = None
    scan_frame_count: int = 0
    matched_subject: Optional[str] = None


class ActiveChallengeStore:
    def __init__(self) -> None:
        self._items: dict[str, ActiveChallenge] = {}
        self._lock = threading.RLock()

    def start(self, session_id: str, mode: str, embedding: list[float], yaw: float,
              initial_ears: Optional[tuple[float, float]], now: Optional[float] = None) -> ActiveChallenge:
        now = time.monotonic() if now is None else now
        action = select_challenge(mode)
        if action == "OFF":
            raise ActiveLivenessError("ACTIVE_CHALLENGE_DISABLED")
        if action == "BLINK":
            if initial_ears is None:
                raise ActiveLivenessError("ACTIVE_LIVENESS_UNAVAILABLE")
            close_threshold = float(os.getenv("BLINK_EAR_CLOSE", "0.18"))
            if (initial_ears[0] + initial_ears[1]) / 2.0 <= close_threshold:
                raise ActiveLivenessError("BLINK_TOO_EARLY")
        side = "TURN_LEFT" if action == "TURN_LEFT" else "TURN_RIGHT"
        if action in {"TURN_LEFT", "TURN_RIGHT"}:
            action = side
        # The UI displays the prompt after this response. Start the challenge clock
        # on the first subsequent observed frame, after the prompt has been shown.
        challenge = ActiveChallenge(session_id, secrets.token_urlsafe(24), action, list(embedding), float(yaw), now, None)
        with self._lock:
            self._purge_expired(now)
            self._items[challenge.challenge_id] = challenge
        return challenge

    def _purge_expired(self, now: float, preserve_id: Optional[str] = None) -> None:
        for challenge_id, item in list(self._items.items()):
            if challenge_id == preserve_id:
                continue
            expiry = item.verify_expires_at if item.passed else item.deadline
            if expiry is not None and expiry <= now:
                self._items.pop(challenge_id, None)

    def get_action(self, session_id: str, challenge_id: str, now: Optional[float] = None) -> str:
        now = time.monotonic() if now is None else now
        with self._lock:
            self._purge_expired(now)
            item = self._items.get(challenge_id)
            if item is None or item.session_id != session_id:
                raise ActiveLivenessError("ACTIVE_CHALLENGE_INVALID")
            return item.action

    def observe(self, session_id: str, challenge_id: str, embedding: list[float], is_live: bool,
                left_ear: Optional[float], right_ear: Optional[float], yaw: float,
                now: Optional[float] = None) -> str:
        now = time.monotonic() if now is None else now
        with self._lock:
            self._purge_expired(now, preserve_id=challenge_id)
            challenge = self._items.get(challenge_id)
            if challenge is None or challenge.session_id != session_id:
                raise ActiveLivenessError("ACTIVE_CHALLENGE_INVALID")
            if challenge.passed:
                if challenge.verify_expires_at is not None and challenge.verify_expires_at <= now:
                    self._items.pop(challenge_id, None)
                    raise ActiveLivenessError("ACTIVE_CHALLENGE_EXPIRED")
                return "CHALLENGE_PASSED"
            if challenge.deadline is None:
                challenge.deadline = now + 2.0
            if now > challenge.deadline:
                self._items.pop(challenge_id, None)
                raise ActiveLivenessError("BLINK_NOT_DETECTED" if challenge.action == "BLINK" else "HEAD_TURN_NOT_DETECTED")
            if not is_live:
                self._items.pop(challenge_id, None)
                raise ActiveLivenessError("SPOOF_SUSPECTED")
            min_same_face = float(os.getenv("ACTIVE_SAME_FACE_MIN", "0.55"))
            if not (0.0 < min_same_face < 1.0) or cosine_similarity(challenge.baseline_embedding, embedding) < min_same_face:
                self._items.pop(challenge_id, None)
                raise ActiveLivenessError("FACE_CHANGED_DURING_CHALLENGE")
            if challenge.action == "BLINK":
                if left_ear is None or right_ear is None:
                    self._items.pop(challenge_id, None)
                    raise ActiveLivenessError("ACTIVE_LIVENESS_UNAVAILABLE")
                challenge.closed_seen, blinked = blink_event(challenge.closed_seen, left_ear, right_ear)
                if blinked:
                    challenge.passed = True
            else:
                delta = yaw - challenge.baseline_yaw
                direction_delta = delta if challenge.action == "TURN_LEFT" else -delta
                challenge.target_seen = challenge.target_seen or direction_delta >= 0.14
                challenge.passed = challenge.target_seen and abs(delta) <= 0.07
            if challenge.passed:
                challenge.verify_expires_at = now + 10.0
                challenge.scan_frame_count = _configured_scan_count()
                return "CHALLENGE_PASSED"
            if challenge.action == "BLINK":
                return "WAITING_FOR_REOPEN" if challenge.closed_seen else "WAITING_FOR_BLINK"
            return "WAITING_FOR_RETURN" if challenge.target_seen else "WAITING_FOR_TURN"

    def bind_scan_frame(self, session_id: str, challenge_id: str, embedding: list[float],
                        matched_subject: Optional[str], now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        with self._lock:
            self._purge_expired(now, preserve_id=challenge_id)
            challenge = self._items.get(challenge_id)
            if challenge is None or challenge.session_id != session_id or not challenge.passed:
                raise ActiveLivenessError("ACTIVE_CHALLENGE_REQUIRED")
            if challenge.verify_expires_at is None or challenge.verify_expires_at <= now:
                self._items.pop(challenge_id, None)
                raise ActiveLivenessError("ACTIVE_CHALLENGE_EXPIRED")
            min_same_face = float(os.getenv("ACTIVE_SAME_FACE_MIN", "0.55"))
            if cosine_similarity(challenge.baseline_embedding, embedding) < min_same_face:
                self._items.pop(challenge_id, None)
                raise ActiveLivenessError("FACE_CHANGED_DURING_CHALLENGE")
            if matched_subject is not None:
                if challenge.matched_subject is not None and challenge.matched_subject != matched_subject:
                    self._items.pop(challenge_id, None)
                    raise ActiveLivenessError("FACE_CHANGED_DURING_CHALLENGE")
                challenge.matched_subject = matched_subject
            challenge.scan_frame_count -= 1
            if challenge.scan_frame_count < 0:
                self._items.pop(challenge_id, None)
                raise ActiveLivenessError("ACTIVE_CHALLENGE_CONSUMED")
            if challenge.scan_frame_count == 0:
                self._items.pop(challenge_id, None)

    def delete_session(self, session_id: str) -> int:
        with self._lock:
            ids = [challenge_id for challenge_id, challenge in self._items.items() if challenge.session_id == session_id]
            for challenge_id in ids:
                self._items.pop(challenge_id, None)
            return len(ids)


def _configured_scan_count() -> int:
    raw = os.getenv("SCAN_CONFIRM_FRAMES", "3")
    try:
        count = int(raw)
    except ValueError as error:
        raise ActiveLivenessError("ACTIVE_LIVENESS_CONFIG_INVALID") from error
    if count < 3 or count > 9 or count % 2 == 0:
        raise ActiveLivenessError("ACTIVE_LIVENESS_CONFIG_INVALID")
    return count


active_challenges = ActiveChallengeStore()
