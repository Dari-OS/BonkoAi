"""Exercise the exact installed Percept tool schema and execution protocol."""

import asyncio
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock

from livekit.plugins.mazed._tools import run_tool, tool_schemas

from bonkoai_voice.main import CHECKLIST_OFFER, _build_tools, _review_command, _step_context
from bonkoai_voice.engine import MockEngine


class VoiceToolProtocolTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = MockEngine()
        self.state = await self.engine.open('tool-test')
        self.room = SimpleNamespace(local_participant=SimpleNamespace(send_text=AsyncMock()))

        async def cache(state):
            self.state = state

        self.tools = _build_tools(
            self.engine, self.room, lock=asyncio.Lock(), on_state=cache,
            get_state=lambda: self.state,
        )

    async def call(self, name, **arguments):
        return await run_tool(self.tools, {'name': name, 'arguments': json.dumps(arguments)})

    async def review(self, value):
        before = self.state
        result = await self.call('record_answer', value=value)
        self.assertFalse(result['error'], result)
        self.assertIn('REVIEW', result['output'])
        self.assertEqual(self.state['facts'], before['facts'])
        self.assertEqual(self.state['current'], before['current'])
        proposal = self.state['voice_review']
        self.assertEqual(proposal['value'], value)
        return dict(type='answer', review_id=proposal['id'],
                    fact=self.state['current']['fact'], value=value)

    async def confirm(self, value):
        command = await self.review(value)
        self.state = await _review_command(self.engine, self.state, command)
        self.assertIsNone(await _review_command(self.engine, self.state, command))

    async def test_replace_edit_and_cancel(self):
        old = await self.review('web design')
        latest = await self.review('programming')
        self.assertIsNone(await _review_command(self.engine, self.state, old))
        self.state = await _review_command(self.engine, self.state, {**latest, 'type': 'cancel_review'})
        self.assertNotIn('voice_review', self.state)
        self.assertIsNone(await _review_command(self.engine, self.state, latest))
        command = await self.review('programming')
        command['value'] = 'web design'
        saved = await _review_command(self.engine, self.state, command)
        self.assertEqual(saved['facts']['activity'], 'web design')

    async def test_real_plugin_schema_and_complete_voice_flow(self):
        schemas = {item['name']: item for item in tool_schemas(self.tools)}
        self.assertEqual(schemas['record_answer']['parameters']['required'], ['value'])
        for value, expected_fact in [
            ('web design', 'commitment'), ('full_time', 'annual_revenue_eur'),
            ('20000', 'vat_option'), ('stay_exempt', 'full_name'),
            ('Demo Founder', 'business_address'),
        ]:
            await self.confirm(value)
            self.assertEqual(self.state['current']['fact'], expected_fact)
        await self.confirm('Vienna, Test Street 1')
        self.assertTrue(self.state['done'])
        self.assertFalse(self.state['documents'])
        self.assertEqual(json.loads(_step_context(self.state))['question'], CHECKLIST_OFFER)
        self.engine.documents = AsyncMock(wraps=self.engine.documents)
        result = await self.call('prepare_documents')
        self.assertFalse(result['error'])
        self.assertTrue(self.state['documents'])
        self.assertIn('Download checklist', result['output'])
        self.assertIsNone(json.loads(_step_context(self.state))['question'])
        await self.call('prepare_documents')
        self.engine.documents.assert_awaited_once()
        published = json.loads(self.room.local_participant.send_text.await_args.args[0])
        self.assertEqual(published['documents'], self.state['documents'])

    async def test_rejection_is_a_real_tool_error_and_backtracking_works(self):
        rejected = await self.call('record_answer', fact='annual_revenue_eur', value='80000')
        self.assertTrue(rejected['error'])
        self.assertEqual(self.state['current']['fact'], 'activity')
        await self.confirm('web design')
        await self.confirm('full_time')
        await self.confirm('20000')
        result = await self.call('go_back', node_id='ask_revenue')
        self.assertIn('annual_revenue_eur', result['output'])
        await self.confirm('80000')
        self.assertEqual(self.state['current']['fact'], 'full_name')
        self.assertTrue(self.state['dormant'])
