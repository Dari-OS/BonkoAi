"""Unit tests for Gmail send (no network)."""

from __future__ import annotations

import os
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from bonkoai_voice import gmail

_KEYS = (
    "GMAIL_USER",
    "GMAIL_FROM",
    "GMAIL_APP_PASSWORD",
    "GMAIL_CLIENT_ID",
    "GMAIL_CLIENT_SECRET",
    "GMAIL_REFRESH_TOKEN",
)


class GmailTests(unittest.IsolatedAsyncioTestCase):
    def tearDown(self) -> None:
        for key in _KEYS:
            os.environ.pop(key, None)

    def test_configured_false_without_env(self) -> None:
        self.assertFalse(gmail.configured())

    def test_configured_with_app_password(self) -> None:
        os.environ["GMAIL_USER"] = "a@example.com"
        os.environ["GMAIL_APP_PASSWORD"] = "xxxx"
        self.assertTrue(gmail.configured())

    async def test_send_smtp_happy_path(self) -> None:
        os.environ["GMAIL_USER"] = "a@example.com"
        os.environ["GMAIL_APP_PASSWORD"] = "app-pass"
        smtp = MagicMock()
        smtp.__enter__.return_value = smtp
        smtp.__exit__.return_value = False
        with patch.object(gmail.smtplib, "SMTP_SSL", return_value=smtp) as ctor:
            result = await gmail.send_email(
                "founder@example.com",
                "Your checklist",
                "1) GISA\n2) NeuFöG",
            )
        ctor.assert_called_once()
        smtp.login.assert_called_once_with("a@example.com", "app-pass")
        smtp.send_message.assert_called_once()
        self.assertEqual(result["via"], "smtp")
        self.assertEqual(result["to"], "founder@example.com")

    async def test_send_rejects_bad_to(self) -> None:
        os.environ["GMAIL_USER"] = "a@example.com"
        os.environ["GMAIL_APP_PASSWORD"] = "app-pass"
        with self.assertRaises(gmail.GmailError):
            await gmail.send_email("not-an-email", "Hi", "Body")

    async def test_send_api_when_no_app_password(self) -> None:
        os.environ["GMAIL_USER"] = "a@example.com"
        os.environ["GMAIL_CLIENT_ID"] = "cid"
        os.environ["GMAIL_CLIENT_SECRET"] = "sec"
        os.environ["GMAIL_REFRESH_TOKEN"] = "ref"
        with patch.object(gmail, "_send_api", new=AsyncMock()) as send_api:
            result = await gmail.send_email(
                "founder@example.com", "Reminder", "File GISA next."
            )
        self.assertEqual(result["via"], "api")
        send_api.assert_awaited_once()

    async def test_send_missing_config(self) -> None:
        with self.assertRaises(gmail.GmailError):
            await gmail.send_email("a@b.com", "S", "Body text")
