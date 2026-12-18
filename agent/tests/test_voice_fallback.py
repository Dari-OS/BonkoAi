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
        await self.exercise_answer(available=False)

    async def test_typed_answer_speaks_new_question_once(self):
        await self.exercise_answer(available=True)

    async def exercise_answer(self, available):
        handlers = {}
        events = {}
        statuses = []
        trees = []
        ready = asyncio.Event()
        spoken = asyncio.Event()
        closed = asyncio.Event()
        answered = asyncio.Event()

        async def send_text(payload, *, topic, **kwargs):
            if topic == main.STATUS_TOPIC:
                statuses.append(payload)
                if 'capacity' in payload or 'Voice connected' in payload:
                    ready.set()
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
            start=AsyncMock(side_effect=None if available else RuntimeError('at capacity')),
            interrupt=AsyncMock(), update_instructions=AsyncMock(),
            generate_reply=AsyncMock(side_effect=lambda *_: spoken.set()),
            wait_closed=closed.wait, aclose=AsyncMock(),
        )
        with patch.object(main, 'from_env', return_value=MockEngine()), \
             patch.object(main.mazed, 'PerceptSession', return_value=percept), \
             patch.object(main, '_local_livekit_url', return_value=False):
            task = asyncio.create_task(main.entrypoint(ctx))
            try:
                await asyncio.wait_for(ready.wait(), 2)
                self.assertFalse(task.done())
                reader = SimpleNamespace(read_all=AsyncMock(return_value=json.dumps({
                    'type': 'answer', 'fact': 'activity', 'value': 'web design',
                })))
                handlers[main.COMMAND_TOPIC](reader, 'founder')
                await asyncio.wait_for(answered.wait(), 2)
                self.assertEqual(trees[-1]['current']['fact'], 'commitment')
                if available:
                    await asyncio.wait_for(spoken.wait(), 2)
                    percept.generate_reply.assert_awaited_once()
                    self.assertIn('commitment', percept.generate_reply.await_args.args[0])
                    self.assertIn('web design', percept.update_instructions.await_args.args[0])
                else:
                    self.assertIn('tree controls', statuses[-1])
                    percept.generate_reply.assert_not_awaited()
                closed.set()
                events['disconnected']()
                await asyncio.wait_for(task, 2)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                for callback in shutdown_callbacks:
                    await callback()
