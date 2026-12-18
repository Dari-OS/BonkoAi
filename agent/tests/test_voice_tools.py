"""Exercise the exact installed Percept tool schema and execution protocol."""

import asyncio
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock

from livekit.plugins.mazed._tools import run_tool, tool_schemas

from bonkoai_voice.main import _build_tools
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

    async def test_real_plugin_schema_and_complete_voice_flow(self):
        schemas = {item['name']: item for item in tool_schemas(self.tools)}
        self.assertEqual(schemas['record_answer']['parameters']['required'], ['value'])
        for value, expected_fact in [
            ('web design', 'commitment'), ('full_time', 'annual_revenue_eur'),
            ('20000', 'vat_option'), ('stay_exempt', 'full_name'),
            ('Demo Founder', 'business_address'),
        ]:
            result = await self.call('record_answer', value=value)
            self.assertFalse(result['error'], result)
            self.assertEqual(self.state['current']['fact'], expected_fact)
            self.assertIn(expected_fact, result['output'])
        result = await self.call('record_answer', value='Vienna, Test Street 1')
        self.assertIn('prepare_documents', result['output'])
        result = await self.call('prepare_documents')
        self.assertFalse(result['error'])
        self.assertTrue(self.state['documents'])

    async def test_rejection_is_a_real_tool_error_and_backtracking_works(self):
        rejected = await self.call('record_answer', fact='annual_revenue_eur', value='80000')
        self.assertTrue(rejected['error'])
        self.assertEqual(self.state['current']['fact'], 'activity')
        await self.call('record_answer', value='web design')
        await self.call('record_answer', value='full_time')
        await self.call('record_answer', value='20000')
        result = await self.call('go_back', node_id='ask_revenue')
        self.assertIn('annual_revenue_eur', result['output'])
        result = await self.call('record_answer', value='80000')
        self.assertFalse(result['error'])
        self.assertEqual(self.state['current']['fact'], 'full_name')
        self.assertTrue(self.state['dormant'])
