"""Walk, backtracking, and documents for the in-process founding graph."""

from __future__ import annotations

import unittest

from bonkoai_voice.contract import (
    FACT_ACTIVITY,
    FACT_ADDRESS,
    FACT_COMMITMENT,
    FACT_NAME,
    FACT_REVENUE,
    FACT_VAT_OPTION,
)
from bonkoai_voice.engine import EngineError, MockEngine


class MockEngineTests(unittest.IsolatedAsyncioTestCase):
    async def _open(self) -> MockEngine:
        engine = MockEngine()
        await engine.open("room")
        return engine

    async def _answer_until_revenue(self, engine: MockEngine, revenue: str) -> dict:
        await engine.answer(FACT_ACTIVITY, "web design")
        await engine.answer(FACT_COMMITMENT, "full_time")
        return await engine.answer(FACT_REVENUE, revenue)

    async def test_web_design_full_time_20k_is_klein(self) -> None:
        engine = await self._open()
        state = await self._answer_until_revenue(engine, "20000")

        ids = [node["id"] for node in state["nodes"]]
        self.assertIn("route_vat:klein", ids)
        self.assertEqual(state["current"]["fact"], FACT_VAT_OPTION)
        self.assertFalse(state["done"])

    async def test_back_to_revenue_then_80k_switches_to_regular(self) -> None:
        engine = await self._open()
        await self._answer_until_revenue(engine, "20000")
        await engine.go_back("ask_revenue")
        state = await engine.answer(FACT_REVENUE, "80000")

        by_id = {node["id"]: node for node in state["nodes"]}
        self.assertIn("route_vat:regular", by_id)
        self.assertEqual(by_id["explain_regular"]["kind"], "info")
        self.assertEqual(by_id["explain_regular"]["status"], "answered")
        self.assertEqual(state["current"]["fact"], FACT_NAME)
        self.assertEqual(state["current"]["node_id"], "ask_name")
        self.assertFalse(state["done"])

        dormant = {node["id"]: node for node in state["dormant"]}
        self.assertIn("route_vat:klein", dormant)
        self.assertEqual(dormant["route_vat:klein"]["status"], "dormant")
        self.assertEqual(dormant["route_vat:klein"]["parent_id"], "ask_revenue")
        self.assertNotIn("route_vat:regular", dormant)

    async def test_back_to_revenue_then_20k_restores_klein_from_memory(self) -> None:
        engine = await self._open()
        await self._answer_until_revenue(engine, "20000")
        await engine.go_back("ask_revenue")
        await engine.answer(FACT_REVENUE, "80000")
        await engine.go_back("ask_revenue")
        state = await engine.answer(FACT_REVENUE, "20000")

        ids = [node["id"] for node in state["nodes"]]
        self.assertIn("route_vat:klein", ids)
        self.assertNotIn("route_vat:regular", ids)
        self.assertNotIn("explain_regular", ids)

        commitment = next(node for node in state["nodes"] if node["id"] == "ask_commitment")
        self.assertEqual(commitment["status"], "answered")
        self.assertEqual(commitment["value"], "full_time")
        self.assertEqual(state["current"]["fact"], FACT_VAT_OPTION)

        dormant = {node["id"]: node for node in state["dormant"]}
        self.assertEqual(dormant["route_vat:regular"]["status"], "dormant")
        self.assertEqual(dormant["route_vat:regular"]["parent_id"], "ask_revenue")
        self.assertEqual(dormant["explain_regular"]["status"], "dormant")
        self.assertEqual(dormant["explain_regular"]["parent_id"], "route_vat:regular")

    async def test_documents_before_done_and_after_the_path(self) -> None:
        engine = await self._open()
        with self.assertRaises(EngineError):
            await engine.documents()

        await self._answer_until_revenue(engine, "20000")
        with self.assertRaises(EngineError):
            await engine.documents()

        await engine.answer(FACT_VAT_OPTION, "stay_exempt")
        await engine.answer(FACT_NAME, "Ada Founder")
        reached = await engine.answer(FACT_ADDRESS, "Street 1, Vienna")
        self.assertTrue(reached["done"])
        self.assertEqual(reached["current"]["node_id"], "checklist")
        self.assertEqual(reached["documents"], [])

        finished = await engine.documents()
        self.assertTrue(finished["done"])
        self.assertEqual(len(finished["documents"]), 1)
        self.assertEqual(finished["documents"][0]["id"], "checklist")
        self.assertIn("GISA", finished["documents"][0]["summary"])


if __name__ == "__main__":
    unittest.main()
