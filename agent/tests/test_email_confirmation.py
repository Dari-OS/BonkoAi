"""Email approval tests. All send calls are mocked; no mail leaves this process."""

import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from livekit.plugins.mazed._tools import run_tool, tool_schemas
from bonkoai_voice import main
from bonkoai_voice.engine import MockEngine


class EmailConfirmationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        room = SimpleNamespace(local_participant=SimpleNamespace(send_text=AsyncMock()))
        self.tools = main._build_tools(MockEngine(), room)

    async def call(self, name, **arguments):
        return await run_tool(self.tools, {'name': name, 'arguments': json.dumps(arguments)})

    async def draft(self):
        result = await self.call('draft_email', to='founder@example.com',
                                 subject='Founding checklist', body='Draft guidance: file GISA.')
        self.assertFalse(result['error'])
        return json.loads(result['output'])

    async def test_draft_then_exact_confirmation_sends_once(self):
        with patch.object(main, 'gmail_configured', return_value=True), \
             patch.object(main, 'gmail_send', new=AsyncMock(return_value={
                 'to': 'founder@example.com', 'via': 'api',
             })) as send:
            preview = await self.draft()
            send.assert_not_awaited()
            rejected = await self.call('confirm_send_email', draft_id=preview['draft_id'],
                                       user_confirmation='maybe later')
            self.assertTrue(rejected['error'])
            send.assert_not_awaited()
            sent = await self.call('confirm_send_email', draft_id=preview['draft_id'],
                                  user_confirmation='ja, bitte senden')
            self.assertFalse(sent['error'])
            send.assert_awaited_once_with('founder@example.com', 'Founding checklist',
                                         'Draft guidance: file GISA.')
            duplicate = await self.call('confirm_send_email', draft_id=preview['draft_id'],
                                       user_confirmation='yes')
            self.assertTrue(duplicate['error'])
            self.assertEqual(send.await_count, 1)

    async def test_no_direct_send_and_draft_cannot_cross_sessions(self):
        schema = {item['name']: item for item in tool_schemas(self.tools)}
        self.assertNotIn('send_email', schema)
        properties = schema['confirm_send_email']['parameters']['properties']
        self.assertEqual(set(properties), {'draft_id', 'user_confirmation'})
        preview = await self.draft()
        other = main._build_tools(MockEngine(), SimpleNamespace())
        with patch.object(main, 'gmail_configured', return_value=True), \
             patch.object(main, 'gmail_send', new=AsyncMock()) as send:
            result = await run_tool(other, {'name': 'confirm_send_email', 'arguments': json.dumps({
                'draft_id': preview['draft_id'], 'user_confirmation': 'send it',
            })})
            self.assertTrue(result['error'])
            send.assert_not_awaited()

    async def test_edit_invalidates_earlier_approval_and_missing_config_does_not_send(self):
        old = await self.draft()
        new = await self.draft()
        self.assertNotEqual(old['draft_id'], new['draft_id'])
        with patch.object(main, 'gmail_configured', return_value=True), \
             patch.object(main, 'gmail_send', new=AsyncMock()) as send:
            result = await self.call('confirm_send_email', draft_id=old['draft_id'], user_confirmation='yes')
            self.assertTrue(result['error'])
            send.assert_not_awaited()
        with patch.object(main, 'gmail_configured', return_value=False), \
             patch.object(main, 'gmail_send', new=AsyncMock()) as send:
            result = await self.call('confirm_send_email', draft_id=new['draft_id'], user_confirmation='yes')
            self.assertTrue(result['error'])
            send.assert_not_awaited()
