"""A remote voice outage must not disable the founding tree controls."""

import asyncio
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from bonkoai_voice import main
from bonkoai_voice.engine import MockEngine


class VoiceFallbackTests(unittest.IsolatedAsyncioTestCase):
    async def test_capacity_failure_keeps_answer_commands_alive(self):
        handlers = {}
        events = {}
        statuses = []
        trees = []
        failed = asyncio.Event()
        answered = asyncio.Event()

        async def send_text(payload, *, topic, **kwargs):
            if topic == main.STATUS_TOPIC:
                statuses.append(payload)
                if 'capacity' in payload:
                    failed.set()
            if topic == main.TREE_TOPIC:
                trees.append(json.loads(payload))
                if trees[-1]['facts'].get('activity'):
                    answered.set()

        room = SimpleNamespace(
            name='fallback-test',
            local_participant=SimpleNamespace(send_text=send_text),
            register_text_stream_handler=lambda topic, callback: handlers.update({topic: callback}),
            unregister_text_stream_handler=lambda topic: handlers.pop(topic, None),
            on=lambda event, callback: events.update({event: callback}),
            off=lambda event, callback: events.pop(event, None),
        )
        shutdown_callbacks = []
        ctx = SimpleNamespace(
            room=room, connect=AsyncMock(),
            add_shutdown_callback=shutdown_callbacks.append,
        )
        percept = SimpleNamespace(
            start=AsyncMock(side_effect=RuntimeError('at capacity')),
            wait_closed=AsyncMock(), aclose=AsyncMock(),
        )
        with patch.object(main, 'from_env', return_value=MockEngine()), \
             patch.object(main.mazed, 'PerceptSession', return_value=percept), \
             patch.object(main, '_local_livekit_url', return_value=False):
            task = asyncio.create_task(main.entrypoint(ctx))
            try:
                await asyncio.wait_for(failed.wait(), 2)
                self.assertFalse(task.done())
                reader = SimpleNamespace(read_all=AsyncMock(return_value=json.dumps({
                    'type': 'answer', 'fact': 'activity', 'value': 'web design',
                })))
                handlers[main.COMMAND_TOPIC](reader, 'founder')
                await asyncio.wait_for(answered.wait(), 2)
                self.assertEqual(trees[-1]['current']['fact'], 'commitment')
                self.assertIn('tree controls', statuses[-1])
                events['disconnected']()
                await asyncio.wait_for(task, 2)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                for callback in shutdown_callbacks:
                    await callback()
