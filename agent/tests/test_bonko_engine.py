"""Tests for BonkoServerEngine (ENGINE_MODE=bonko, Protocol v4) against a mock WS server."""

from __future__ import annotations

import asyncio
import json
import os
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from aiohttp import WSMsgType, web
from livekit.plugins.mazed._tools import run_tool, tool_schemas

from bonkoai_voice.bonko_engine import BonkoServerEngine
from bonkoai_voice.engine import EngineError, from_env
from bonkoai_voice.main import _build_tools


class BonkoEngineTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.received_frames: list[dict] = []
        self.received_auth: list[str | None] = []
        self.cancelled = False

        async def handle_ws(request: web.Request) -> web.WebSocketResponse:
            self.received_auth.append(request.headers.get("Authorization"))
            if request.headers.get("Authorization") != "Bearer test-token":
                raise web.HTTPUnauthorized(text="unauthorized")
            ws = web.WebSocketResponse()
            await ws.prepare(request)

            run_num = 0
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                frame = json.loads(msg.data)
                self.received_frames.append(frame)
                ftype = frame.get("type")
                if ftype == "start":
                    explicit_graph = frame.get("graph")
                    await ws.send_json(
                        {
                            "type": "ready",
                            "graph": explicit_graph,
                            "spec": None if explicit_graph is None else {"start": "s0_start", "steps": {}},
                            "auto": explicit_graph is None,
                            "protocol": 4,
                            "company": {"state": "Wien", "stage": "planned"},
                        }
                    )
                elif ftype == "message":
                    run_num += 1
                    await ws.send_json(
                        {"type": "run_started", "run": run_num, "follow_up": False, "answer": run_num > 1}
                    )
                    if frame.get("text") == "slow":
                        try:
                            async for next_msg in ws:
                                if next_msg.type == WSMsgType.TEXT:
                                    sub = json.loads(next_msg.data)
                                    self.received_frames.append(sub)
                                    if sub.get("type") == "cancel":
                                        self.cancelled = True
                                        await ws.send_json(
                                            {
                                                "type": "run_failed",
                                                "run": run_num,
                                                "code": "cancelled",
                                                "message": "cancelled by client",
                                            }
                                        )
                                        break
                        except asyncio.CancelledError:
                            pass
                        continue

                    if run_num == 1:
                        await ws.send_json(
                            {
                                "type": "graph_chosen",
                                "run": run_num,
                                "graph": "gruendung_einzelunternehmen",
                                "title": "Einzelunternehmen gründen",
                                "spec": {"start": "s0_start", "steps": {}},
                                "reason": "Opening founding guide.",
                            }
                        )
                        await ws.send_json(
                            {
                                "type": "step",
                                "run": run_num,
                                "id": "s1_anmeldung",
                                "title": "Gewerbe anmelden",
                                "path": ["s0_start", "s1_start", "s1_anmeldung"],
                            }
                        )
                        await ws.send_json(
                            {
                                "type": "tool_start",
                                "run": run_num,
                                "id": "tc1",
                                "name": "web_search",
                                "args": {"query": "GISA Wien"},
                            }
                        )
                        await ws.send_json(
                            {
                                "type": "tool_end",
                                "run": run_num,
                                "id": "tc1",
                                "name": "web_search",
                                "ok": True,
                                "output": "ok",
                                "truncated": False,
                            }
                        )
                        await ws.send_json(
                            {
                                "type": "company_updated",
                                "run": run_num,
                                "company": {
                                    "state": "Wien",
                                    "stage": "planned",
                                    "activity": "Webdesign",
                                    "small_business": True,
                                },
                            }
                        )
                        await ws.send_json(
                            {
                                "type": "run_paused",
                                "run": run_num,
                                "question": "Bitte laden Sie Ihren Gewerbeschein hoch.",
                                "confirm": True,
                                "path": ["s0_start", "s1_start", "s1_anmeldung"],
                                "requested_documents": ["Gewerbeschein (PDF oder Foto)"],
                            }
                        )
                    else:
                        await ws.send_json(
                            {
                                "type": "step",
                                "run": run_num,
                                "id": "s4_fertig",
                                "title": "Abschluss",
                                "path": ["s0_start", "s1_start", "s1_anmeldung", "s4_fertig"],
                            }
                        )
                        await ws.send_json(
                            {
                                "type": "run_finished",
                                "run": run_num,
                                "answer": "Hier ist Ihre persönliche Checkliste.",
                                "path": ["s0_start", "s1_start", "s1_anmeldung", "s4_fertig"],
                                "reentered": None,
                                "usage": {},
                            }
                        )
            return ws

        app = web.Application()
        app.router.add_get("/ws", handle_ws)
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        self.site = web.TCPSite(self.runner, "127.0.0.1", 0)
        await self.site.start()
        port = self.site._server.sockets[0].getsockname()[1]
        self.base_url = f"http://127.0.0.1:{port}"

    async def asyncTearDown(self) -> None:
        await self.runner.cleanup()

    async def test_auto_mode_graph_chosen_confirm_requested_documents_and_phases(self) -> None:
        engine = BonkoServerEngine(self.base_url)
        try:
            initial = await engine.open("room-1")
            self.assertTrue(initial["awaiting_auth"])
            self.assertEqual(initial["engine"], "bonko")

            progress_events: list[tuple[int, str, str | None]] = []

            async def on_progress(snapshot: dict, status: str) -> None:
                progress_events.append(
                    (snapshot["active_phase"], status, snapshot.get("active_tool"))
                )

            paused = await engine.authenticate(
                "test-token",
                initial_prompt="Ich starte Webdesign in Wien.",
                on_progress=on_progress,
            )
            # Auto mode omits `graph` on start.
            start_frame = next(f for f in self.received_frames if f.get("type") == "start")
            self.assertNotIn("graph", start_frame)
            self.assertEqual(paused["graph_id"], "gruendung_einzelunternehmen")
            self.assertFalse(paused["awaiting_auth"])
            self.assertFalse(paused["done"])
            self.assertEqual(paused["active_phase"], 1)
            self.assertEqual(paused["active_step_title"], "Gewerbe anmelden")
            self.assertTrue(paused["current"]["confirm"])
            self.assertEqual(
                paused["current"]["say"], "Bitte laden Sie Ihren Gewerbeschein hoch."
            )
            self.assertEqual(
                paused["current"]["requested_documents"],
                ["Gewerbeschein (PDF oder Foto)"],
            )
            self.assertEqual(paused["company"]["activity"], "Webdesign")
            # Raw graph step IDs must never leak into projected nodes.
            self.assertEqual(len(paused["nodes"]), 5)
            self.assertEqual(
                [n["id"] for n in paused["nodes"]],
                ["phase-0", "phase-1", "phase-2", "phase-3", "phase-4"],
            )
            self.assertEqual(paused["nodes"][0]["status"], "answered")
            self.assertEqual(paused["nodes"][1]["status"], "current")
            self.assertTrue(any("Opening founding guide." in s for _, s, _ in progress_events))
            self.assertTrue(any("Searching official Austrian sources" in s for _, s, _ in progress_events))

            finished = await engine.send_message(
                "Ja, bitte.",
                documents=["doc_123"],
                approve=True,
                on_progress=on_progress,
            )
            self.assertTrue(finished["done"])
            self.assertIsNone(finished["current"])
            self.assertEqual(finished["active_phase"], 4)
            self.assertEqual(
                finished["documents"][0]["summary"],
                "Hier ist Ihre persönliche Checkliste.",
            )
            msg_frame = [f for f in self.received_frames if f.get("type") == "message"][-1]
            self.assertEqual(msg_frame["documents"], ["doc_123"])
            self.assertTrue(msg_frame["approve"])
        finally:
            await engine.aclose()

    async def test_explicit_graph_start(self) -> None:
        engine = BonkoServerEngine(
            self.base_url,
            graph_id="gruendung_einzelunternehmen",
            token="test-token",
        )
        try:
            snap = await engine.open("room-explicit")
            self.assertEqual(snap["graph_id"], "gruendung_einzelunternehmen")
            start_frame = next(f for f in self.received_frames if f.get("type") == "start")
            self.assertEqual(start_frame.get("graph"), "gruendung_einzelunternehmen")
        finally:
            await engine.aclose()

    async def test_cancel_during_slow_run(self) -> None:
        engine = BonkoServerEngine(self.base_url, token="test-token")
        try:
            await engine.open("room-2")
            task = asyncio.create_task(engine.send_message("slow"))
            await asyncio.sleep(0.05)
            await engine.cancel()
            with self.assertRaises(EngineError):
                await task
            self.assertTrue(self.cancelled)
        finally:
            await engine.aclose()

    async def test_main_tools_and_from_env_support_bonko_mode(self) -> None:
        with patch.dict(
            os.environ,
            {"ENGINE_MODE": "bonko", "BONKO_URL": self.base_url, "BONKO_TOKEN": "test-token"},
            clear=False,
        ):
            engine = from_env()
        self.assertIsInstance(engine, BonkoServerEngine)
        room = SimpleNamespace(local_participant=SimpleNamespace(send_text=AsyncMock()))
        state = await engine.open("room-tools")
        try:
            async def cache(new_state: dict) -> None:
                nonlocal state
                state = new_state

            tools = _build_tools(
                engine, room, lock=asyncio.Lock(), on_state=cache, get_state=lambda: state
            )
            schemas = {item["name"]: item for item in tool_schemas(tools)}
            self.assertIn("send_to_advisor", schemas)
            result = await run_tool(
                tools,
                {
                    "name": "send_to_advisor",
                    "arguments": json.dumps({"message": "Webdesign in Wien"}),
                },
            )
            self.assertFalse(result["error"], result)
            parsed = json.loads(result["output"])
            self.assertTrue(parsed["confirm"])
            self.assertEqual(parsed["requested_documents"], ["Gewerbeschein (PDF oder Foto)"])

            # Approve via voice tool when confirm=True.
            approved = await run_tool(
                tools,
                {
                    "name": "send_to_advisor",
                    "arguments": json.dumps({"message": "Yes, go ahead", "approve": True}),
                },
            )
            self.assertFalse(approved["error"], approved)
            msg_frame = [f for f in self.received_frames if f.get("type") == "message"][-1]
            self.assertTrue(msg_frame.get("approve"))
        finally:
            await engine.aclose()
