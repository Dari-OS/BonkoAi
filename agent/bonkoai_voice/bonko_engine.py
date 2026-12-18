"""Adapter from the Python LiveKit voice worker to `bonko-server` (/ws + /auth)."""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import Awaitable, Callable
from typing import Any

import aiohttp

from bonkoai_voice.engine import EngineError

ProgressCallback = Callable[[dict[str, Any], str], Awaitable[None]]

PHASES: tuple[tuple[int, str, str], ...] = (
    (0, "Preparation & ID Austria", "s0_"),
    (1, "Activity & Trade Licence", "s1_"),
    (2, "Social Insurance (SVS)", "s2_"),
    (3, "Tax Office (Finanzamt)", "s3_"),
    (4, "Optional Modules & Checklist", "s4_"),
)

_TOOL_LABELS: dict[str, str] = {
    "web_search": "Searching official Austrian sources…",
    "browser": "Reading official portal page…",
    "run_js": "Calculating figures…",
    "read_file": "Reading workspace reference…",
    "update_company_profile": "Saving facts to your company profile…",
    "ask_user": "Preparing next question…",
    "next_step": "Advancing workflow…",
    "reenter_step": "Re-evaluating earlier step…",
}


def _normalize_graph(graph: str | None) -> str | None:
    if graph is None:
        return None
    cleaned = graph.strip()
    if not cleaned or cleaned.lower() == "auto":
        return None
    return cleaned


def humanize_tool_name(name: str) -> str:
    return _TOOL_LABELS.get(name, f"Running {name}…")


def _phase_for_step(step_id: str | None) -> int:
    if not step_id:
        return 0
    for idx, _, prefix in PHASES:
        if step_id.startswith(prefix):
            return idx
    return 0


def _project_phases(
    path: list[str],
    current_id: str | None,
    current_title: str,
    done: bool,
) -> tuple[int, list[dict[str, Any]]]:
    active_phase = _phase_for_step(current_id or (path[-1] if path else None))
    visited_phases = {_phase_for_step(step) for step in path}

    nodes: list[dict[str, Any]] = []
    for idx, title, _ in PHASES:
        visited = idx in visited_phases
        is_current = (idx == active_phase) and not done
        if done and (visited or idx <= active_phase):
            status = "answered"
        elif is_current:
            status = "current"
        elif visited or idx < active_phase:
            status = "answered"
        else:
            status = "pending"
        nodes.append(
            {
                "id": f"phase-{idx}",
                "title": title,
                "kind": "info",
                "status": status,
                "parent_id": f"phase-{idx - 1}" if idx > 0 else None,
                "fact": None,
                "value": current_title if is_current and current_title else None,
            }
        )
    return active_phase, nodes


def _to_ws_url(base_url: str) -> str:
    cleaned = base_url.rstrip("/")
    if cleaned.startswith("https://"):
        return "wss://" + cleaned[len("https://") :] + "/ws"
    if cleaned.startswith("http://"):
        return "ws://" + cleaned[len("http://") :] + "/ws"
    return cleaned + "/ws"


class BonkoServerEngine:
    """Engine speaking `bonko-server` Protocol v4 over WebSocket."""

    def __init__(
        self,
        base_url: str,
        *,
        graph_id: str | None = "auto",
        token: str | None = None,
        username: str | None = None,
        password: str | None = None,
        auto_register: bool = True,
        turn_timeout_s: float = 180.0,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._ws_url = _to_ws_url(self._base_url)
        self.graph_id: str | None = _normalize_graph(graph_id)
        self.auto_mode: bool = self.graph_id is None
        self.token = token.strip() if token and token.strip() else None
        self._username = username.strip() if username and username.strip() else None
        self._password = password if password else None
        self._auto_register = auto_register
        self._turn_timeout_s = turn_timeout_s

        self.session_id = ""
        self.company: dict[str, Any] = {}
        self.path: list[str] = []
        self.active_step_id: str | None = None
        self.active_step_title = ""
        self.question: str | None = None
        self.confirm = False
        self.requested_documents: list[str] = []
        self.last_answer: str | None = None
        self.done = False
        self.running = False
        self.active_tool: str | None = None
        self.awaiting_auth = False

        self._http: aiohttp.ClientSession | None = None
        self._ws: aiohttp.ClientWebSocketResponse | None = None

    @classmethod
    def from_env(cls) -> BonkoServerEngine:
        base = (
            os.environ.get("BONKO_URL")
            or os.environ.get("ENGINE_URL")
            or "http://127.0.0.1:8787"
        )
        graph_id = os.environ.get("BONKO_GRAPH", "auto")
        token = os.environ.get("BONKO_TOKEN")
        username = os.environ.get("BONKO_USERNAME")
        password = os.environ.get("BONKO_PASSWORD")
        auto_register = os.environ.get("BONKO_AUTO_REGISTER", "1").strip() != "0"
        try:
            turn_timeout_s = float(os.environ.get("BONKO_TURN_TIMEOUT", "180"))
        except ValueError:
            turn_timeout_s = 180.0
        return cls(
            base,
            graph_id=graph_id,
            token=token,
            username=username,
            password=password,
            auto_register=auto_register,
            turn_timeout_s=turn_timeout_s,
        )

    async def _ensure_http(self) -> aiohttp.ClientSession:
        if self._http is None or self._http.closed:
            self._http = aiohttp.ClientSession()
        return self._http

    async def _close_ws(self) -> None:
        if self._ws is not None and not self._ws.closed:
            await self._ws.close()
        self._ws = None

    async def _login_with_env(self) -> None:
        if self.token:
            return
        if not self._username or not self._password:
            raise EngineError("No bonko-server credentials configured.")
        http = await self._ensure_http()
        creds = {"username": self._username, "password": self._password}
        try:
            async with http.post(f"{self._base_url}/auth/login", json=creds) as resp:
                if resp.status == 401 and self._auto_register:
                    async with http.post(
                        f"{self._base_url}/auth/register", json=creds
                    ) as reg:
                        data = await reg.json(content_type=None)
                        if reg.status >= 400:
                            raise EngineError(
                                str(data.get("message") or f"Auth error HTTP {reg.status}")
                            )
                        self.token = str(data["token"])
                        return
                data = await resp.json(content_type=None)
                if resp.status >= 400:
                    raise EngineError(
                        str(data.get("message") or f"Auth error HTTP {resp.status}")
                    )
                self.token = str(data["token"])
        except aiohttp.ClientError as exc:
            raise EngineError(
                "Could not reach bonko-server to sign in."
            ) from exc

    async def _connect_and_start(self, graph_id: str | None = None) -> dict[str, Any]:
        target_graph = self.graph_id if graph_id is None else _normalize_graph(graph_id)

        if not self.token:
            raise EngineError("Sign in to bonko-server before starting a session.")
        await self._close_ws()
        http = await self._ensure_http()
        try:
            ws = await http.ws_connect(
                self._ws_url,
                headers={"Authorization": f"Bearer {self.token}"},
            )
        except (aiohttp.ClientError, aiohttp.WSServerHandshakeError) as exc:
            raise EngineError(f"Could not connect to bonko-server WebSocket: {exc}") from exc

        self._ws = ws
        start_frame: dict[str, Any] = {"type": "start"}
        if target_graph:
            start_frame["graph"] = target_graph
        await ws.send_json(start_frame)
        while True:
            msg = await asyncio.wait_for(ws.receive(), timeout=30.0)
            if msg.type == aiohttp.WSMsgType.TEXT:
                frame = json.loads(msg.data)
                ftype = frame.get("type")
                if ftype == "ready":
                    self.graph_id = _normalize_graph(frame.get("graph"))
                    self.auto_mode = bool(frame.get("auto", target_graph is None))
                    self.company = dict(frame.get("company") or {})
                    self.path = []
                    self.active_step_id = None
                    self.active_step_title = ""
                    self.question = None
                    self.confirm = False
                    self.requested_documents = []
                    self.last_answer = None
                    self.done = False
                    self.running = False
                    self.active_tool = None
                    self.awaiting_auth = False
                    return self._snapshot()
                if ftype == "error":
                    await self._close_ws()
                    raise EngineError(
                        str(frame.get("message") or "bonko-server rejected start.")
                    )
            elif msg.type in (
                aiohttp.WSMsgType.CLOSE,
                aiohttp.WSMsgType.CLOSED,
                aiohttp.WSMsgType.ERROR,
            ):
                await self._close_ws()
                raise EngineError("bonko-server closed the connection while starting.")

    def _snapshot(self) -> dict[str, Any]:
        active_phase, nodes = _project_phases(
            self.path, self.active_step_id, self.active_step_title, self.done
        )
        phase_title = PHASES[active_phase][1]
        facts = {k: v for k, v in self.company.items() if v is not None}

        if self.awaiting_auth:
            current: dict[str, Any] | None = {
                "node_id": "auth",
                "kind": "info",
                "title": "Sign in to Bonkoai",
                "say": "Please sign in to connect with your Austrian founding advisor.",
                "fact": None,
                "value_type": None,
                "options": None,
                "confirm": False,
                "requested_documents": [],
            }
        elif self.done:
            current = None
        else:
            current = {
                "node_id": f"phase-{active_phase}",
                "kind": "question",
                "title": self.active_step_title or phase_title,
                "say": self.question
                or "Tell me briefly about your planned business so we can start.",
                "fact": "response",
                "value_type": "text",
                "options": None,
                "confirm": self.confirm,
                "requested_documents": list(self.requested_documents),
            }

        documents: list[dict[str, Any]] = []
        if self.done and self.last_answer:
            documents.append(
                {
                    "id": "bonko-result",
                    "title": "Personal Guide & Checklist",
                    "summary": self.last_answer,
                    "url": None,
                }
            )

        return {
            "session_id": self.session_id,
            "engine": "bonko",
            "graph_id": self.graph_id or "auto",
            "done": self.done,
            "facts": facts,
            "company": dict(self.company),
            "active_phase": active_phase,
            "active_step_title": self.active_step_title or phase_title,
            "running": self.running,
            "active_tool": self.active_tool,
            "last_answer": self.last_answer,
            "awaiting_auth": self.awaiting_auth,
            "current": current,
            "nodes": nodes,
            "dormant": [],
            "documents": documents,
        }

    async def open(self, room_name: str) -> dict[str, Any]:
        self.session_id = room_name
        if not self.token and not (self._username and self._password):
            self.awaiting_auth = True
            return self._snapshot()
        await self._login_with_env()
        return await self._connect_and_start()

    async def authenticate(
        self,
        token: str,
        *,
        graph: str | None = None,
        initial_prompt: str | None = None,
        on_progress: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        cleaned = token.strip()
        if not cleaned:
            raise EngineError("Session token is required.")
        self.token = cleaned
        # Persist UI/session graph selection for this voice room (all topics, not just founding).
        if graph is not None:
            self.graph_id = _normalize_graph(graph)
            self.auto_mode = self.graph_id is None
        state = await self._connect_and_start(graph)
        if initial_prompt and initial_prompt.strip():
            return await self.send_message(
                initial_prompt.strip(), on_progress=on_progress
            )
        return state

    async def send_message(
        self,
        text: str,
        documents: list[str] | None = None,
        *,
        approve: bool = False,
        on_progress: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        cleaned = text.strip()
        if not cleaned:
            raise EngineError("Message text cannot be empty.")
        if self._ws is None or self._ws.closed:
            if self.token:
                await self._connect_and_start()
            else:
                raise EngineError("Please sign in to bonko-server first.")

        ws = self._ws
        assert ws is not None
        payload: dict[str, Any] = {"type": "message", "text": cleaned}
        if documents:
            payload["documents"] = list(documents)
        if approve:
            payload["approve"] = True

        self.running = True
        self.active_tool = None
        if on_progress:
            await on_progress(self._snapshot(), "Thinking…")

        try:
            await ws.send_json(payload)
            while True:
                msg = await asyncio.wait_for(ws.receive(), timeout=self._turn_timeout_s)
                if msg.type != aiohttp.WSMsgType.TEXT:
                    if msg.type in (
                        aiohttp.WSMsgType.CLOSE,
                        aiohttp.WSMsgType.CLOSED,
                        aiohttp.WSMsgType.ERROR,
                    ):
                        raise EngineError("Connection to bonko-server closed.")
                    continue

                frame = json.loads(msg.data)
                ftype = frame.get("type")

                if ftype == "graph_chosen":
                    self.graph_id = _normalize_graph(frame.get("graph")) or self.graph_id
                    self.path = []
                    self.active_step_id = None
                    self.active_step_title = str(
                        frame.get("title") or frame.get("reason") or ""
                    )
                    if on_progress:
                        await on_progress(
                            self._snapshot(),
                            str(
                                frame.get("reason")
                                or self.active_step_title
                                or "Opening workflow…"
                            ),
                        )
                elif ftype == "step":
                    self.active_step_id = frame.get("id")
                    self.active_step_title = str(frame.get("title") or "")
                    self.path = [str(s) for s in (frame.get("path") or [])]
                    if on_progress:
                        await on_progress(
                            self._snapshot(),
                            self.active_step_title or "Working on your request…",
                        )
                elif ftype == "tool_start":
                    name = str(frame.get("name") or "")
                    if name not in ("next_step", "reenter_step", "ask_user"):
                        label = humanize_tool_name(name)
                        self.active_tool = label
                        if on_progress:
                            await on_progress(self._snapshot(), label)
                elif ftype == "tool_end":
                    self.active_tool = None
                    if on_progress:
                        await on_progress(
                            self._snapshot(),
                            self.active_step_title or "Working…",
                        )
                elif ftype == "company_updated":
                    self.company = dict(frame.get("company") or {})
                    if on_progress:
                        await on_progress(
                            self._snapshot(), "Saved facts to your company profile."
                        )
                elif ftype == "run_paused":
                    self.running = False
                    self.active_tool = None
                    self.done = False
                    self.question = str(frame.get("question") or "")
                    self.confirm = bool(frame.get("confirm", False))
                    if frame.get("path"):
                        self.path = [str(s) for s in frame["path"]]
                    self.requested_documents = [
                        str(d) for d in (frame.get("requested_documents") or [])
                    ]
                    return self._snapshot()
                elif ftype == "run_finished":
                    self.running = False
                    self.active_tool = None
                    self.done = True
                    self.question = None
                    self.confirm = False
                    self.requested_documents = []
                    self.last_answer = str(frame.get("answer") or "")
                    if frame.get("path"):
                        self.path = [str(s) for s in frame["path"]]
                    return self._snapshot()
                elif ftype in ("run_failed", "error"):
                    self.running = False
                    self.active_tool = None
                    raise EngineError(
                        str(frame.get("message") or "The advisor run did not finish.")
                    )
        except TimeoutError as exc:
            self.running = False
            self.active_tool = None
            await self.cancel()
            raise EngineError(
                "The advisor took too long to reply. Please try again."
            ) from exc
        except aiohttp.ClientError as exc:
            self.running = False
            self.active_tool = None
            raise EngineError(f"Lost connection to bonko-server: {exc}") from exc

    async def cancel(self) -> None:
        if self._ws is not None and not self._ws.closed and self.running:
            try:
                await self._ws.send_json({"type": "cancel"})
            except aiohttp.ClientError:
                pass

    async def answer(self, fact: str, value: str) -> dict[str, Any]:
        del fact
        return await self.send_message(value)

    async def go_back(self, node_id: str) -> dict[str, Any]:
        return await self.send_message(f"Please go back and revisit: {node_id}")

    async def documents(self) -> dict[str, Any]:
        if self.done and self.last_answer:
            return self._snapshot()
        return await self.send_message(
            "Please summarize the current checklist and next steps."
        )

    async def aclose(self) -> None:
        await self._close_ws()
        if self._http is not None and not self._http.closed:
            await self._http.close()
        self._http = None
