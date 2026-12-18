"""Minimal Gmail send for checklist drafts and next-step reminders.

Auth (env only — never commit secrets):

1. App password (fastest): GMAIL_USER + GMAIL_APP_PASSWORD
2. OAuth refresh token: GMAIL_USER + GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET
   + GMAIL_REFRESH_TOKEN (uses Gmail API users.messages.send)

Optional: GMAIL_FROM (defaults to GMAIL_USER).
"""

from __future__ import annotations

import asyncio
import base64
import os
import smtplib
import ssl
from email.message import EmailMessage
from typing import Any

import httpx

SMTP_HOST = "smtp.gmail.com"
SMTP_PORT = 465
TOKEN_URL = "https://oauth2.googleapis.com/token"
GMAIL_SEND_URL = (
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
)


class GmailError(Exception):
    """Missing config or send failure. Safe to show to the model."""


def _user() -> str:
    return (os.environ.get("GMAIL_USER") or "").strip()


def _from_addr() -> str:
    return (os.environ.get("GMAIL_FROM") or _user()).strip()


def configured() -> bool:
    """True when enough env is present to attempt a send."""
    if not _user():
        return False
    if (os.environ.get("GMAIL_APP_PASSWORD") or "").strip():
        return True
    return bool(
        (os.environ.get("GMAIL_CLIENT_ID") or "").strip()
        and (os.environ.get("GMAIL_CLIENT_SECRET") or "").strip()
        and (os.environ.get("GMAIL_REFRESH_TOKEN") or "").strip()
    )


def _build_message(to: str, subject: str, body: str) -> EmailMessage:
    to_addr = to.strip()
    if not to_addr or "@" not in to_addr:
        raise GmailError("Need a valid recipient email address.")
    subj = subject.strip() or "(no subject)"
    text = body.strip()
    if not text:
        raise GmailError("Email body was empty.")
    msg = EmailMessage()
    msg["From"] = _from_addr()
    msg["To"] = to_addr
    msg["Subject"] = subj
    msg.set_content(text)
    return msg


def _send_smtp(msg: EmailMessage, password: str) -> None:
    user = _user()
    context = ssl.create_default_context()
    with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, context=context, timeout=10) as smtp:
        smtp.login(user, password)
        smtp.send_message(msg)


async def _access_token(
    client_id: str, client_secret: str, refresh_token: str
) -> str:
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.post(
            TOKEN_URL,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
    if response.status_code >= 400:
        raise GmailError(
            f"Gmail OAuth token refresh failed (HTTP {response.status_code})."
        )
    token = response.json().get("access_token")
    if not token:
        raise GmailError("Gmail OAuth response missing access_token.")
    return str(token)


async def _send_api(msg: EmailMessage) -> None:
    client_id = (os.environ.get("GMAIL_CLIENT_ID") or "").strip()
    client_secret = (os.environ.get("GMAIL_CLIENT_SECRET") or "").strip()
    refresh = (os.environ.get("GMAIL_REFRESH_TOKEN") or "").strip()
    access = await _access_token(client_id, client_secret, refresh)
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii").rstrip("=")
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            GMAIL_SEND_URL,
            headers={"Authorization": f"Bearer {access}"},
            json={"raw": raw},
        )
    if response.status_code >= 400:
        raise GmailError(
            f"Gmail API send failed (HTTP {response.status_code})."
        )


async def send_email(to: str, subject: str, body: str) -> dict[str, Any]:
    """Send a plain-text email. Prefers app password; falls back to OAuth API."""
    if not _user():
        raise GmailError(
            "Gmail is not configured. Set GMAIL_USER and either "
            "GMAIL_APP_PASSWORD or GMAIL_CLIENT_ID/SECRET/REFRESH_TOKEN."
        )
    msg = _build_message(to, subject, body)
    app_password = (os.environ.get("GMAIL_APP_PASSWORD") or "").strip()
    if app_password:
        try:
            await asyncio.to_thread(_send_smtp, msg, app_password)
        except smtplib.SMTPException as exc:
            raise GmailError(f"SMTP send failed: {exc}") from exc
        except OSError as exc:
            raise GmailError(f"SMTP connection failed: {exc}") from exc
        return {
            "ok": True,
            "via": "smtp",
            "to": msg["To"],
            "subject": msg["Subject"],
        }

    if (
        (os.environ.get("GMAIL_CLIENT_ID") or "").strip()
        and (os.environ.get("GMAIL_CLIENT_SECRET") or "").strip()
        and (os.environ.get("GMAIL_REFRESH_TOKEN") or "").strip()
    ):
        try:
            await _send_api(msg)
        except httpx.HTTPError as exc:
            raise GmailError(f"Gmail API request failed: {exc}") from exc
        return {
            "ok": True,
            "via": "api",
            "to": msg["To"],
            "subject": msg["Subject"],
        }

    raise GmailError(
        "Gmail is not configured. Set GMAIL_APP_PASSWORD or "
        "GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET + GMAIL_REFRESH_TOKEN."
    )
