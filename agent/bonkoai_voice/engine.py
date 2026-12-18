"""Session engine.

`MockEngine` is the stand-in the voice agent runs until the Rust service is
reachable. `HttpEngine` speaks the contract in `contract/session_state.schema.json`.

Rust routes (JSON in, SessionState out, except errors):

    POST /v1/sessions                 { "room_name": string }
    GET  /v1/sessions/{id}
    POST /v1/sessions/{id}/answers    { "fact": string, "value": string }
    POST /v1/sessions/{id}/back       { "node_id": string }
    POST /v1/sessions/{id}/documents

`value` is always a string. The engine parses it using the current step's
value_type. Errors are HTTP 400 with `{ "error": string }`.
"""

from __future__ import annotations

import os
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol
from uuid import uuid4

import httpx

from bonkoai_voice.contract import (
    FACT_ACTIVITY,
    FACT_ADDRESS,
    FACT_COMMITMENT,
    FACT_NAME,
    FACT_REVENUE,
    FACT_VAT_OPTION,
)

USP_KLEIN = (
    "https://www.usp.gv.at/themen/steuern-finanzen/umsatzsteuer-ueberblick/"
    "weitere-informationen-zur-umsatzsteuer/weitere-steuertatbestaende-und-befreiungen/"
    "kleinunternehmen.html"
)
WKO_KLEIN = "https://www.wko.at/steuern/kleinunternehmerregelung-umsatzsteuer"

# Gross annual turnover. In force since 1 Jan 2025 and unchanged for 2026.
KLEINUNTERNEHMER_LIMIT_EUR = 55_000

REGULATED_HINTS = (
    "arzt",
    "doctor",
    "physician",
    "zahnarzt",
    "dentist",
    "rechtsanwalt",
    "lawyer",
    "attorney",
    "notar",
    "notary",
    "steuerberater",
    "tax advisor",
    "installateur",
    "plumber",
    "elektriker",
    "electrician",
    "architekt",
    "architect",
    "ziviltechniker",
    "masseur",
    "massage",
    "immobilienmakler",
    "real estate",
    "gastgewerbe",
    "restaurant",
    "hotel",
    "apotheke",
    "pharmacy",
)


class EngineError(Exception):
    """A rejected answer or an unreachable engine. Safe to show to the model."""


class Engine(Protocol):
    async def open(self, room_name: str) -> dict[str, Any]: ...

    async def answer(self, fact: str, value: str) -> dict[str, Any]: ...

    async def go_back(self, node_id: str) -> dict[str, Any]: ...

    async def documents(self) -> dict[str, Any]: ...

    async def aclose(self) -> None: ...


def from_env() -> Engine:
    mode = os.environ.get("ENGINE_MODE", "mock").strip().lower()
    if mode == "bonko":
        from bonkoai_voice.bonko_engine import BonkoServerEngine

        return BonkoServerEngine.from_env()
    if mode == "http":
        base = os.environ.get("ENGINE_URL", "http://127.0.0.1:8787")
        return HttpEngine(base)
    if mode == "mock":
        return MockEngine()
    raise EngineError(f"ENGINE_MODE must be 'mock', 'http', or 'bonko', got {mode!r}")


# --- graph -----------------------------------------------------------------

Source = dict[str, str]
Option = dict[str, str]


@dataclass(frozen=True)
class Question:
    id: str
    title: str
    say: str
    fact: str
    value_type: str
    help: str
    sources: tuple[Source, ...] = ()
    options: tuple[Option, ...] | None = None
    next: str | None = None


@dataclass(frozen=True)
class Branch:
    id: str
    title: str
    say: str
    when: Callable[[dict[str, Any]], bool]
    next: str | None


@dataclass(frozen=True)
class Decision:
    id: str
    branches: tuple[Branch, ...]


@dataclass(frozen=True)
class Info:
    id: str
    title: str
    say: str
    help: str
    sources: tuple[Source, ...] = ()
    next: str | None = None


Node = Question | Decision | Info


def _regulated(facts: dict[str, Any]) -> bool:
    text = str(facts.get(FACT_ACTIVITY, "")).lower()
    return any(hint in text for hint in REGULATED_HINTS)


def _graph() -> dict[str, Node]:
    return {
        "ask_activity": Question(
            id="ask_activity",
            title="What you will do",
            say=(
                "Ask what the business will actually sell or do, in one short phrase. "
                "An example you can offer: web design for local shops."
            ),
            fact=FACT_ACTIVITY,
            value_type="text",
            help="Free-text description of the activity. Used only to spot trades that need a licence.",
            next="route_trade",
        ),
        "route_trade": Decision(
            id="route_trade",
            branches=(
                Branch(
                    id="regulated",
                    title="Regulated trade",
                    say="This sounds like a regulated trade, which needs a qualification we do not cover yet.",
                    when=_regulated,
                    next="regulated_stop",
                ),
                Branch(
                    id="free",
                    title="Free trade",
                    say="This can start as a free trade, with no qualification certificate.",
                    when=lambda facts: True,
                    next="ask_commitment",
                ),
            ),
        ),
        "regulated_stop": Info(
            id="regulated_stop",
            title="Needs a qualification",
            say=(
                "Explain that this activity looks like a regulated trade in Austria, so it needs a "
                "Befähigungsnachweis before registration. This demo continues with free trades only. "
                "Point them at the WKO Gründerservice to check the exact trade."
            ),
            help="End of the demo path for regulated trades.",
            sources=(
                {"title": "WKO Gründerservice", "url": "https://www.wko.at/gruendung"},
            ),
        ),
        "ask_commitment": Question(
            id="ask_commitment",
            title="Full-time or on the side",
            say="Ask whether they will run this full-time or keep a job beside it.",
            fact=FACT_COMMITMENT,
            value_type="choice",
            options=(
                {"id": "full_time", "label": "Full-time"},
                {"id": "side", "label": "On the side of a job"},
            ),
            help="Changes the social-insurance hint, not the registration path.",
            next="ask_revenue",
        ),
        "ask_revenue": Question(
            id="ask_revenue",
            title="Expected revenue",
            say=(
                "Ask how much revenue they expect in the first year, in euros, as a rough total "
                "of what customers will pay them."
            ),
            fact=FACT_REVENUE,
            value_type="number",
            help=(
                f"Compared with the Kleinunternehmer limit of EUR {KLEINUNTERNEHMER_LIMIT_EUR:,} gross."
            ),
            sources=(
                {"title": "USP Kleinunternehmen", "url": USP_KLEIN},
                {"title": "WKO Kleinunternehmerregelung", "url": WKO_KLEIN},
            ),
            next="route_vat",
        ),
        "route_vat": Decision(
            id="route_vat",
            branches=(
                Branch(
                    id="klein",
                    title="Small business (Kleinunternehmer)",
                    say=(
                        f"At or under EUR {KLEINUNTERNEHMER_LIMIT_EUR:,} gross they can start VAT-exempt "
                        "as a Kleinunternehmer, with no VAT on invoices and no input-VAT deduction."
                    ),
                    when=lambda facts: float(facts[FACT_REVENUE]) <= KLEINUNTERNEHMER_LIMIT_EUR,
                    next="ask_vat_option",
                ),
                Branch(
                    id="regular",
                    title="Regular VAT",
                    say=(
                        f"Above EUR {KLEINUNTERNEHMER_LIMIT_EUR:,} gross the Kleinunternehmer exemption "
                        "does not apply. They charge VAT and can deduct input VAT."
                    ),
                    when=lambda facts: True,
                    next="explain_regular",
                ),
            ),
        ),
        "ask_vat_option": Question(
            id="ask_vat_option",
            title="Stay exempt or charge VAT",
            say=(
                "Explain in one sentence that they may stay VAT-exempt or opt into charging VAT. "
                "Then ask which they want. Opting in is useful when their customers are businesses "
                "that can deduct the VAT."
            ),
            fact=FACT_VAT_OPTION,
            value_type="choice",
            options=(
                {"id": "stay_exempt", "label": "Stay VAT-exempt"},
                {"id": "opt_in", "label": "Opt into charging VAT"},
            ),
            help="The exemption applies automatically. Opting in is a choice.",
            sources=({"title": "USP Kleinunternehmen", "url": USP_KLEIN},),
            next="ask_name",
        ),
        "explain_regular": Info(
            id="explain_regular",
            title="VAT registration",
            say=(
                "Tell them they will need a VAT number (UID) and will file VAT returns. "
                "Keep it to two sentences, then move on to their name."
            ),
            help="Joined back into the shared tail of the path.",
            sources=({"title": "USP Kleinunternehmen", "url": USP_KLEIN},),
            next="ask_name",
        ),
        "ask_name": Question(
            id="ask_name",
            title="Your name",
            say="Ask for the full name the business will be registered under.",
            fact=FACT_NAME,
            value_type="text",
            help="Used on the draft checklist.",
            next="ask_address",
        ),
        "ask_address": Question(
            id="ask_address",
            title="Business address",
            say=(
                "Ask for the address the business will be registered at. "
                "Suggest they hold their Meldezettel up to the camera if they have it."
            ),
            fact=FACT_ADDRESS,
            value_type="text",
            help="Seat of the sole proprietorship.",
            next="checklist",
        ),
        "checklist": Info(
            id="checklist",
            title="Founding checklist",
            say=(
                "Give a short checklist, one item per sentence: register the free trade in GISA, "
                "file the NeuFöG form so the fees are waived, apply for a tax number with the Verf24 "
                "questionnaire in FinanzOnline, and register with the SVS social insurance. "
                "Then offer to prepare the draft documents."
            ),
            help="Demo ends here. The user files everything themselves.",
            sources=(
                {"title": "USP Unternehmensgründung", "url": "https://www.usp.gv.at/gruendung"},
                {"title": "GISA", "url": "https://www.gisa.gv.at/"},
            ),
        ),
    }


GRAPH: dict[str, Node] = _graph()
ROOT = "ask_activity"


def _parse_value(step: Question, raw: str) -> Any:
    text = raw.strip()
    if not text:
        raise EngineError("The answer was empty.")
    if step.value_type == "choice":
        options = step.options or ()
        by_id = {option["id"].lower(): option["id"] for option in options}
        by_label = {option["label"].lower(): option["id"] for option in options}
        key = text.lower()
        if key in by_id:
            return by_id[key]
        if key in by_label:
            return by_label[key]
        ids = ", ".join(option["id"] for option in options)
        raise EngineError(f"Use one of these option ids: {ids}.")
    if step.value_type == "number":
        return _parse_eur(text)
    return text


def _parse_eur(text: str) -> float:
    cleaned = text.lower().replace("eur", "").replace("€", "").replace(" ", "")
    if re.fullmatch(r"\d{1,3}(\.\d{3})+", cleaned):
        cleaned = cleaned.replace(".", "")
    elif re.fullmatch(r"\d{1,3}(,\d{3})+", cleaned):
        cleaned = cleaned.replace(",", "")
    else:
        cleaned = cleaned.replace(",", ".")
    try:
        value = float(cleaned)
    except ValueError as exc:
        raise EngineError("Send the amount as digits, for example 20000.") from exc
    if value < 0:
        raise EngineError("Revenue cannot be negative.")
    return value


class MockEngine:
    """Deterministic slice of the founding path, with backtracking.

    Answers stay in memory. Going back to a question makes it current again
    without deleting later answers. The walk reuses those answers when the
    new branch still contains their questions, and parks the rest as dormant
    nodes so the UI can show the abandoned branch.
    """

    def __init__(self) -> None:
        self.session_id = ""
        self.room_name = ""
        self.memory: dict[str, Any] = {}
        self.resume_at: str | None = None
        self._last_active: list[dict[str, Any]] = []
        self._dormant: list[dict[str, Any]] = []
        self._documents: list[dict[str, Any]] = []

    async def open(self, room_name: str) -> dict[str, Any]:
        self.session_id = f"s_{uuid4().hex[:8]}"
        self.room_name = room_name
        self.memory.clear()
        self.resume_at = None
        self._last_active = []
        self._dormant = []
        self._documents = []
        return self._snapshot()

    async def answer(self, fact: str, value: str) -> dict[str, Any]:
        step = self._current_question()
        if step is None or step.fact != fact:
            expected = step.fact if step else "nothing"
            raise EngineError(
                f"The current question records fact '{expected}', not '{fact}'."
            )
        self.memory[fact] = _parse_value(step, value)
        if self.resume_at == step.id:
            self.resume_at = None
        self._documents = []
        return self._snapshot()

    async def go_back(self, node_id: str) -> dict[str, Any]:
        questions = [node["id"] for node in self._last_active if node["kind"] == "question"]
        if node_id not in questions:
            listed = ", ".join(questions) or "(none yet)"
            raise EngineError(f"You can step back to one of: {listed}.")
        self.resume_at = node_id
        self._documents = []
        return self._snapshot()

    async def documents(self) -> dict[str, Any]:
        state = self._snapshot()
        if not state["done"]:
            raise EngineError("Finish the questions before preparing documents.")
        self._documents = _draft_documents(state["facts"])
        return self._snapshot()

    async def aclose(self) -> None:
        return None

    def _current_question(self) -> Question | None:
        active, current = self._walk()
        del active
        if isinstance(current, Question):
            return current
        return None

    def _snapshot(self) -> dict[str, Any]:
        active, current = self._walk()
        active_ids = {node["id"] for node in active}
        dormant: list[dict[str, Any]] = []
        seen: set[str] = set()
        for node in [*self._last_active, *self._dormant]:
            if node["id"] in active_ids or node["id"] in seen:
                continue
            parked = dict(node)
            parked["status"] = "dormant"
            dormant.append(parked)
            seen.add(node["id"])
        self._last_active = active
        self._dormant = dormant

        if current is None:
            step = None
            done = True
        else:
            step = _step_payload(current, self.memory if isinstance(current, Question) else None)
            done = isinstance(current, Info) and current.next is None

        facts = {
            node["fact"]: node["value"]
            for node in active
            if node.get("fact") and node["status"] == "answered"
        }
        return {
            "session_id": self.session_id,
            "done": done,
            "facts": facts,
            "current": step,
            "nodes": active,
            "dormant": dormant,
            "documents": list(self._documents),
        }

    def _walk(self) -> tuple[list[dict[str, Any]], Question | Info | None]:
        nodes: list[dict[str, Any]] = []
        current_id: str | None = ROOT
        parent: str | None = None
        while current_id is not None:
            node = GRAPH[current_id]
            if isinstance(node, Decision):
                facts = _facts_so_far(nodes)
                branch = next(item for item in node.branches if item.when(facts))
                taken_id = f"{node.id}:{branch.id}"
                nodes.append(
                    {
                        "id": taken_id,
                        "title": branch.title,
                        "kind": "decision",
                        "status": "answered",
                        "parent_id": parent,
                        "fact": None,
                        "value": branch.say,
                    }
                )
                parent = taken_id
                current_id = branch.next
                continue
            if isinstance(node, Question):
                answered = node.fact in self.memory and node.id != self.resume_at
                view = {
                    "id": node.id,
                    "title": node.title,
                    "kind": "question",
                    "status": "answered" if answered else "current",
                    "parent_id": parent,
                    "fact": node.fact,
                    "value": self.memory.get(node.fact),
                }
                nodes.append(view)
                if not answered:
                    return nodes, node
                parent = node.id
                current_id = node.next
                continue
            # An info node with a successor is part of the path, not the end of it.
            # explain_regular is the case that joins the regular-VAT branch back
            # onto ask_name. Only an info with next=None stops the walk.
            terminal = node.next is None
            view = {
                "id": node.id,
                "title": node.title,
                "kind": "info",
                "status": "current" if terminal else "answered",
                "parent_id": parent,
                "fact": None,
                "value": None,
            }
            nodes.append(view)
            if terminal:
                return nodes, node
            parent = node.id
            current_id = node.next
        return nodes, None


def _facts_so_far(nodes: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        node["fact"]: node["value"]
        for node in nodes
        if node.get("fact") and node["status"] == "answered"
    }


def _step_payload(node: Question | Info, memory: dict[str, Any] | None) -> dict[str, Any]:
    if isinstance(node, Info):
        return {
            "node_id": node.id,
            "kind": "info",
            "title": node.title,
            "say": node.say,
            "fact": None,
            "value_type": None,
            "options": None,
            "previous_value": None,
            "help": node.help,
            "sources": [dict(source) for source in node.sources],
        }
    previous = None
    if memory is not None and node.id and node.fact in memory:
        previous = memory[node.fact]
    return {
        "node_id": node.id,
        "kind": "question",
        "title": node.title,
        "say": node.say,
        "fact": node.fact,
        "value_type": node.value_type,
        "options": [dict(option) for option in node.options] if node.options else None,
        "previous_value": previous,
        "help": node.help,
        "sources": [dict(source) for source in node.sources],
    }


def _draft_documents(facts: dict[str, Any]) -> list[dict[str, Any]]:
    name = facts.get(FACT_NAME, "the founder")
    activity = facts.get(FACT_ACTIVITY, "the business")
    address = facts.get(FACT_ADDRESS, "the registered address")
    revenue = facts.get(FACT_REVENUE)
    vat = facts.get(FACT_VAT_OPTION)
    if vat == "stay_exempt":
        vat_line = "Start VAT-exempt as a Kleinunternehmer. Do not charge VAT."
    elif vat == "opt_in":
        vat_line = "Kleinunternehmer who opts into regular VAT. Apply for a UID number."
    elif revenue is not None and float(revenue) > KLEINUNTERNEHMER_LIMIT_EUR:
        vat_line = "Regular VAT. Apply for a UID number and plan on VAT returns."
    else:
        vat_line = "VAT treatment still open."
    commitment = facts.get(FACT_COMMITMENT)
    svs = (
        "SVS: on the side of employment, flag this so the insurance fund can split the contributions."
        if commitment == "side"
        else "SVS: register the sole proprietorship and budget for the quarterly contributions."
    )
    return [
        {
            "id": "checklist",
            "title": "Founding checklist",
            "summary": (
                f"{name} — {activity}, at {address}. "
                "1) Register the free trade in GISA. "
                "2) File NeuFöG to waive the founding fees. "
                "3) Submit Verf24 in FinanzOnline for a tax number. "
                f"4) {vat_line} "
                f"5) {svs} "
                "Draft only. The founder files these personally."
            ),
            "url": None,
        }
    ]


class HttpEngine:
    def __init__(self, base_url: str) -> None:
        self._base = base_url.rstrip("/")
        self._client = httpx.AsyncClient(timeout=10)
        self.session_id = ""

    async def open(self, room_name: str) -> dict[str, Any]:
        state = await self._send("POST", "/v1/sessions", {"room_name": room_name})
        self.session_id = state["session_id"]
        return state

    async def answer(self, fact: str, value: str) -> dict[str, Any]:
        return await self._send(
            "POST",
            f"/v1/sessions/{self.session_id}/answers",
            {"fact": fact, "value": value},
        )

    async def go_back(self, node_id: str) -> dict[str, Any]:
        return await self._send(
            "POST",
            f"/v1/sessions/{self.session_id}/back",
            {"node_id": node_id},
        )

    async def documents(self) -> dict[str, Any]:
        return await self._send("POST", f"/v1/sessions/{self.session_id}/documents", {})

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _send(self, method: str, path: str, body: dict[str, Any]) -> dict[str, Any]:
        try:
            response = await self._client.request(method, f"{self._base}{path}", json=body)
        except httpx.HTTPError as exc:
            raise EngineError(
                "The founding engine is not reachable. Continue the conversation and try the tool again."
            ) from exc
        if response.status_code == 400:
            message = "The engine rejected that."
            try:
                message = str(response.json().get("error", message))
            except ValueError:
                pass
            raise EngineError(message)
        try:
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise EngineError(f"The founding engine returned HTTP {response.status_code}.") from exc
        return response.json()


EngineFactory = Callable[[], Awaitable[Engine]]
