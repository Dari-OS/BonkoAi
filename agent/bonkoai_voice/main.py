"""LiveKit worker: Percept-1 voice + founding MockEngine/HttpEngine."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from urllib.parse import urlparse
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import AgentServer, JobContext, cli, function_tool
from livekit.plugins import mazed

from bonkoai_voice.contract import COMMAND_TOPIC, STATUS_TOPIC, TREE_TOPIC
from bonkoai_voice.engine import Engine, EngineError, from_env
from bonkoai_voice.gmail import GmailError, configured as gmail_configured
from bonkoai_voice.gmail import send_email as gmail_send

logger = logging.getLogger("bonkoai")

INSTRUCTIONS = """
You are Bonkoai, an English-speaking guide for registering an Austrian sole
proprietorship (Einzelunternehmen, freies Gewerbe). You are not a Steuerberater.
Offer guidance and draft checklists only. The founder files GISA, NeuFöG,
Verf24/FinanzOnline, and SVS themselves.

Follow the current step from the founding engine. Use record_answer for facts,
prepare_documents when the path is done, and go_back only if the founder wants
to change an earlier answer. When they give an email address, use send_email to
mail the checklist draft or a short next-step reminder. Keep answers short.
Speak English only.
""".strip()

_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(_ROOT / ".env.cloud.local")
load_dotenv(_ROOT / ".env.local")
load_dotenv(_ROOT / ".env")

AGENT_NAME = os.environ.get("AGENT_NAME", "bonkoai").strip() or "bonkoai"

KEYTERMS = [
    "GISA",
    "NeuFöG",
    "Verf24",
    "FinanzOnline",
    "SVS",
    "Kleinunternehmer",
    "Einzelunternehmen",
    "Meldezettel",
    "Bonkoai",
]


async def _publish_tree(room: rtc.Room, state: dict[str, Any]) -> None:
    payload = json.dumps(state, default=str)
    await room.local_participant.send_text(payload, topic=TREE_TOPIC)


def _voice_unavailable_message(error: Exception) -> str:
    detail = str(error).lower()
    if any(word in detail for word in ("capacity", "overload", "429", "503", "busy")):
        return "Voice is at capacity right now. You can continue using the tree controls."
    return "Voice is unavailable right now. You can continue using the tree controls."


def _local_livekit_url() -> bool:
    host = urlparse(os.environ.get("LIVEKIT_URL", "")).hostname
    return host in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}


def _build_tools(engine: Engine, room: rtc.Room) -> list[Any]:
    @function_tool
    async def record_answer(fact: str, value: str) -> str:
        """Record the founder's answer for the current question.

        Args:
            fact: Fact id for the current step (activity, commitment,
                annual_revenue_eur, vat_option, full_name, business_address).
            value: Spoken or typed answer as a string. For choices, prefer the
                option id (full_time, side, stay_exempt, opt_in).
        """
        try:
            state = await engine.answer(fact, value)
        except EngineError as exc:
            return f"Could not record that: {exc}"
        await _publish_tree(room, state)
        current = state.get("current") or {}
        if state.get("done"):
            return (
                "Path complete. Tell them briefly what comes next and offer "
                "prepare_documents for the checklist draft."
            )
        say = current.get("say") or "Continue with the next question."
        title = current.get("title") or ""
        options = current.get("options")
        extra = f" Options: {json.dumps(options)}." if options else ""
        return f"Recorded. Next step ({title}): {say}{extra}"

    @function_tool
    async def prepare_documents() -> str:
        """Draft the founding checklist once the path is finished."""
        try:
            state = await engine.documents()
        except EngineError as exc:
            return f"Documents not ready: {exc}"
        await _publish_tree(room, state)
        docs = state.get("documents") or []
        if not docs:
            return "No documents yet."
        return docs[0].get("summary") or "Checklist drafted. Show the documents panel."

    @function_tool
    async def go_back(node_id: str) -> str:
        """Step back to an earlier answered question so the founder can change it.

        Args:
            node_id: Question node id on the active path (for example ask_revenue).
        """
        try:
            state = await engine.go_back(node_id)
        except EngineError as exc:
            return f"Cannot go back: {exc}"
        await _publish_tree(room, state)
        current = state.get("current") or {}
        say = current.get("say") or "Ask the question again."
        return f"Stepped back to {current.get('title', node_id)}. {say}"

    @function_tool
    async def send_email(to: str, subject: str, body: str) -> str:
        """Email the founder a checklist draft or a short next-step reminder.

        Args:
            to: Recipient email address the founder provided.
            subject: Short subject line.
            body: Plain-text checklist or reminder. Include that this is a draft
                and not tax advice.
        """
        if not gmail_configured():
            return (
                "Gmail is not configured on this worker. Tell them the checklist "
                "is in the documents panel, and that email send needs GMAIL_* env."
            )
        try:
            result = await gmail_send(to, subject, body)
        except GmailError as exc:
            return f"Could not send email: {exc}"
        return f"Email sent to {result['to']} ({result['via']})."

    return [record_answer, prepare_documents, go_back, send_email]


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    await ctx.connect()
    engine = from_env()
    room_name = ctx.room.name or "bonkoai"
    try:
        state = await engine.open(room_name)
        await _publish_tree(ctx.room, state)
    except EngineError as exc:
        logger.error("engine open failed: %s", exc)
        await engine.aclose()
        raise

    tools = _build_tools(engine, ctx.room)
    lock = asyncio.Lock()
    stopped = asyncio.Event()
    command_tasks: set[asyncio.Task[Any]] = set()
    voice_status = "Connecting voice..."

    async def publish_status(message: str) -> None:
        nonlocal voice_status
        voice_status = message
        try:
            await ctx.room.local_participant.send_text(message, topic=STATUS_TOPIC)
        except Exception:
            logger.warning("could not publish voice status")

    async def handle_command(reader: rtc.TextStreamReader, _identity: str) -> None:
        nonlocal state
        raw = await reader.read_all()
        try:
            command = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("bad command payload: %s", raw[:200])
            return
        if not isinstance(command, dict):
            logger.warning("command must be a JSON object")
            return
        kind = command.get("type")
        async with lock:
            try:
                if kind == "back":
                    new_state = await engine.go_back(str(command.get("node_id", "")))
                elif kind == "answer":
                    new_state = await engine.answer(
                        str(command.get("fact", "")),
                        str(command.get("value", "")),
                    )
                elif kind == "documents":
                    new_state = await engine.documents()
                else:
                    logger.warning("unknown command type: %s", kind)
                    return
            except EngineError as exc:
                logger.info("command rejected: %s", exc)
                return
            await _publish_tree(ctx.room, new_state)
            state = new_state

    def on_command(reader: rtc.TextStreamReader, participant_identity: str) -> None:
        task = asyncio.create_task(handle_command(reader, participant_identity))
        command_tasks.add(task)
        task.add_done_callback(command_tasks.discard)

    async def greet_participant(identity: str) -> None:
        await ctx.room.local_participant.send_text(
            voice_status, topic=STATUS_TOPIC, destination_identities=[identity]
        )
        await ctx.room.local_participant.send_text(
            json.dumps(state, default=str), topic=TREE_TOPIC,
            destination_identities=[identity],
        )

    def on_participant(participant: rtc.RemoteParticipant) -> None:
        task = asyncio.create_task(greet_participant(participant.identity))
        command_tasks.add(task)
        task.add_done_callback(command_tasks.discard)

    ctx.room.register_text_stream_handler(COMMAND_TOPIC, on_command)
    ctx.room.on("participant_connected", on_participant)

    current = state.get("current") or {}
    first = current.get("say") or "Ask what the business will do."
    instructions = f"{INSTRUCTIONS}\n\nFirst step: {first}"

    percept = mazed.PerceptSession(
        instructions=instructions,
        tools=tools,
        voice="sophie",
        greet=True,
        keyterms=KEYTERMS,
    )

    async def _shutdown() -> None:
        stopped.set()
        ctx.room.off("participant_connected", on_participant)
        try:
            ctx.room.unregister_text_stream_handler(COMMAND_TOPIC)
        except Exception:
            pass
        for task in command_tasks:
            task.cancel()
        await asyncio.gather(*command_tasks, return_exceptions=True)
        try:
            await percept.aclose()
        finally:
            await engine.aclose()

    ctx.add_shutdown_callback(_shutdown)

    ctx.room.on("disconnected", lambda *_: stopped.set())
    await publish_status(voice_status)
    if _local_livekit_url():
        await publish_status(
            "Voice needs a publicly reachable LiveKit server. "
            "The tree controls work with this local server."
        )
    else:
        try:
            await percept.start(ctx.room)
            await publish_status("Voice connected. You can speak now.")
            await percept.wait_closed()
            await publish_status("Voice disconnected. You can continue using the tree controls.")
        except Exception as exc:
            logger.warning("voice unavailable (%s): %s", type(exc).__name__, exc)
            await publish_status(_voice_unavailable_message(exc))
    # Do not let a remote voice outage tear down the deterministic tree session.
    await stopped.wait()


def main() -> None:
    cli.run_app(server)


if __name__ == "__main__":
    main()
