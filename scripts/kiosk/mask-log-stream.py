#!/usr/bin/env python3
"""Mask credential and OTP-shaped values before they are written to kiosk logs."""
import re
import sys

SECRET_KEYS = (
    "DATABASE_URL|DIRECT_URL|NCC_UTILITY_DATABASE_URL|JWT_SECRET|OTP_SECRET|"
    "TRUSTED_DEVICE_SECRET|DIAGNOSTIC_SECRET|FACE_SERVICE_SECRET|BIOMETRIC_ENCRYPTION_KEYS?|"
    "SMTP_PASSWORD|SMTP_USER|GMAIL_APP_PASSWORD|MAIL_PASSWORD|BREVO_API_KEY|"
    "TWILIO_AUTH_TOKEN|TWILIO_ACCOUNT_SID|FAST2SMS_API_KEY|API_KEY|ACCESS_TOKEN|"
    "REFRESH_TOKEN|PASSWORD|SECRET|TOKEN"
)
KEY_VALUE = re.compile(
    rf"(?i)([\"']?\b(?:{SECRET_KEYS})\b[\"']?\s*[=:]\s*[\"']?)[^\s,;\"']+"
)
URL_PASSWORD = re.compile(r"(?i)(postgres(?:ql)?://[^:/\s]+:)[^@/\s]+(@)")
BEARER = re.compile(r"(?i)(\bBearer\s+)[A-Za-z0-9._~+/-]+=*")
OTP_VALUE = re.compile(r"(?i)(\b(?:otp|one[- ]time|verification)(?: code| otp)?\b[^0-9]{0,24})\d{4,8}\b")
PHONE_VALUE = re.compile(r"(?<!\w)(?:\+91[ .()-]?\d{10}|\+?1[ .()-]?\d{10}|\d{10})(?!\w)")

for line in sys.stdin:
    line = KEY_VALUE.sub(r"\1[REDACTED]", line)
    line = URL_PASSWORD.sub(r"\1[REDACTED]\2", line)
    line = BEARER.sub(r"\1[REDACTED]", line)
    line = OTP_VALUE.sub(r"\1[REDACTED]", line)
    line = PHONE_VALUE.sub("[REDACTED_PHONE]", line)
    sys.stdout.write(line)
    sys.stdout.flush()
