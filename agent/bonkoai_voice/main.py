"""LiveKit worker: Percept-1 voice + founding MockEngine/HttpEngine."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from uuid import uuid4
from urllib.parse import urlparse
from pathlib import Path
from typing import Any
from collections.abc import Awaitable, Callable

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import AgentServer, JobContext, cli, function_tool, llm
from livekit.plugins import mazed

from bonkoai_voice.contract import COMMAND_TOPIC, STATUS_TOPIC, TREE_TOPIC
from bonkoai_voice.engine import Engine, EngineError, from_env
from bonkoai_voice.email_drafts import DraftError, EmailDrafts
from bonkoai_voice.gmail import GmailError, configured as gmail_configured
from bonkoai_voice.gmail import send_email as gmail_send

logger = logging.getLogger("bonkoai")

INSTRUCTIONS = """
You are Bonkoai, a concise guide for registering an Austrian sole proprietorship.
Offer guidance and draft checklists only; you are not a licensed tax adviser.
The founder files GISA, NeuFöG, Verf24/FinanzOnline and SVS themselves.
Speak English only. Open with one short question: What will your business do?

The founding engine owns all decisions. Ask only the current question.
Call record_answer once for the current question. It stages a five-second review.
Immediately repeat the answer aloud in one short English sentence when the tool
returns REVIEW. Then stop speaking. Never claim it was saved, ask the next question,
or make another tool call until the app confirms the save or the founder speaks again.
For a spoken correction during review, call record_answer again for the same fact.
For a previously saved answer, use go_back first. Only stage one fact at a time.
Use the exact fact and option ids from CURRENT STEP. Pass numbers as digits.
Never read internal ids, JSON or tool names aloud.
Use get_current_step if unsure where you are. On a tool error, correct the call;
do not say it succeeded. When done, call prepare_documents and briefly offer the
checklist. EMAIL: On an email request, call draft_email first. Read the recipient,
subject and body to the founder and ask whether to send THIS exact draft.
Wait for a new explicit user confirmation before calling confirm_send_email.
Never treat the original email request as confirmation of an unseen draft.
If the founder changes anything, create a new draft and ask again. Never invent
confirmation or send without it. Do not claim email was sent before tool success.
""".strip()


def _step_context(state: dict[str, Any]) -> str:
    current = state.get("current") or {}
    return json.dumps({
        "done": bool(state.get("done")),
        "node_id": current.get("node_id"),
        "fact": current.get("fact"),
        "question": current.get("say"),
        "options": current.get("options"),
        "facts": state.get("facts", {}),
    }, ensure_ascii=False, default=str)


def _instructions(state: dict[str, Any]) -> str:
    return f"{INSTRUCTIONS}\n\nCURRENT STEP: {_step_context(state)}"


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


async def _review_command(engine: Engine, state: dict[str, Any], command: dict[str, Any]) -> dict[str, Any] | None:
    """Only the currently displayed proposal can be confirmed or dismissed."""
    review = state.get("voice_review")
    if "review_id" in command or command["type"] == "cancel_review":
        if not review or command.get("review_id") != review["id"]:
            return None
    if command["type"] == "cancel_review":
        return {key: value for key, value in state.items() if key != "voice_review"}
    return await engine.answer(str(command.get("fact", "")), str(command.get("value", "")))


def _build_tools(
    engine: Engine,
    room: rtc.Room,
    *,
    lock: asyncio.Lock | None = None,
    on_state: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    get_state: Callable[[], dict[str, Any]] | None = None,
) -> list[Any]:
    tool_lock = lock or asyncio.Lock()
    email_drafts = EmailDrafts()
    email_lock = asyncio.Lock()

    async def apply(operation: Awaitable[dict[str, Any]]) -> dict[str, Any]:
        try:
            state = await operation
        except EngineError as exc:
            raise llm.ToolError(str(exc)) from exc
        if on_state:
            await on_state(state)
        await _publish_tree(room, state)
        return state

    @function_tool
    async def record_answer(value: str, fact: str = "") -> str:
        """Stage one spoken answer for review and read it back without advancing.

        Args:
            value: Answer string. Numbers must use digits; choices use option ids.
            fact: Exact current fact id from CURRENT STEP; omit to use current fact.
        """
        async with tool_lock:
            current = get_state() if get_state else {}
            selected_fact = fact or (current.get("current") or {}).get("fact")
            if not selected_fact:
                raise llm.ToolError("No current fact. Call get_current_step first.")
            step = current.get("current") or {}
            value = value.strip()
            if selected_fact != step.get("fact") or not value:
                raise llm.ToolError("Provide a non-empty answer for the current fact.")
            options = {o["id"]: o["label"] for o in step.get("options") or []}
            if options and value not in options:
                raise llm.ToolError("Use an option id from CURRENT STEP.")
            if step.get("value_type") == "number" and not value.isdigit():
                raise llm.ToolError("Use digits for this numeric answer.")
            proposal = {**current, "voice_review": {"id": uuid4().hex, "value": value}}
            if on_state:
                await on_state(proposal)
            await _publish_tree(room, proposal)
            spoken = json.dumps(options.get(value, value), ensure_ascii=False)
            return f"REVIEW. Repeat this answer in English now, then wait. Answer data: {spoken}"

    @function_tool
    async def get_current_step() -> str:
        """Read the exact current question, fact id, options and collected facts."""
        if get_state:
            return _step_context(get_state())
        raise llm.ToolError("Current state is unavailable.")

    @function_tool
    async def prepare_documents() -> str:
        """Draft the founding checklist once all engine questions are answered."""
        async with tool_lock:
            state = await apply(engine.documents())
        docs = state.get("documents") or []
        if not docs:
            return "No documents yet."
        return docs[0].get("summary") or "Checklist drafted. Show the documents panel."

    @function_tool
    async def go_back(node_id: str) -> str:
        """Return to an earlier question before correcting its answer.

        Args:
            node_id: Question node id, e.g. ask_revenue, ask_activity, ask_commitment.
        """
        async with tool_lock:
            state = await apply(engine.go_back(node_id))
        return f"Stepped back. CURRENT STEP: {_step_context(state)}"

    @function_tool
    async def draft_email(to: str, subject: str, body: str) -> str:
        """Prepare and show an email draft WITHOUT sending it.

        Args:
            to: Single recipient address the founder provided.
            subject: Draft subject.
            body: Exact proposed plain-text email; identify founding guidance as a draft.
        """
        async with email_lock:
            try:
                draft = email_drafts.create(to, subject, body)
            except DraftError as exc:
                raise llm.ToolError(str(exc)) from exc
            await room.local_participant.send_text(
                json.dumps(draft.preview(), ensure_ascii=False), topic="bonkoai.email",
            )
        return json.dumps({
            **draft.preview(), "sent": False,
            "next": "Read this exact draft, ask whether to send it, then WAIT for explicit user confirmation in a new turn.",
        }, ensure_ascii=False)

    @function_tool
    async def confirm_send_email(draft_id: str, user_confirmation: str) -> str:
        """Send the previously displayed immutable draft AFTER explicit user approval.

        Args:
            draft_id: Id of the draft already shown to this founder in this session.
            user_confirmation: Verbatim explicit user approval given AFTER reading the draft,
                e.g. 'yes, send it' or 'ja, bitte senden'. Never infer or invent this.
        """
        async with email_lock:
            if not gmail_configured():
                raise llm.ToolError("Gmail sending is not configured. The draft has not been sent.")
            try:
                draft = email_drafts.consume(draft_id, user_confirmation)
            except DraftError as exc:
                raise llm.ToolError(str(exc)) from exc
            try:
                result = await gmail_send(draft.to, draft.subject, draft.body)
            except GmailError as exc:
                raise llm.ToolError(
                    f"Send did not complete successfully: {exc}. Do not retry automatically; "
                    "check delivery before creating another draft."
                ) from exc
            await room.local_participant.send_text(json.dumps({
                "type": "sent", "draft_id": draft.draft_id, "to": draft.to,
            }), topic="bonkoai.email")
        return f"Email sent to {result['to']} ({result['via']})."

    return [record_answer, get_current_step, prepare_documents, go_back,
            draft_email, confirm_send_email]


server = AgentServer(num_idle_processes=1)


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

    lock = asyncio.Lock()

    async def cache_state(new_state: dict[str, Any]) -> None:
        nonlocal state
        state = new_state

    tools = _build_tools(
        engine, ctx.room, lock=lock, on_state=cache_state, get_state=lambda: state,
    )
    stopped = asyncio.Event()
    command_tasks: set[asyncio.Task[Any]] = set()
    voice_status = "Connecting voice..."
    voice_ready = False

    async def publish_status(message: str) -> None:
        nonlocal voice_status
        voice_status = message
        try:
            await ctx.room.local_participant.send_text(message, topic=STATUS_TOPIC)
        except Exception:
            logger.warning("could not publish voice status")

    async def sync_voice(ask_next: bool) -> None:
        # Called under the command lock so two fast answers stay in engine order.
        if ask_next:
            try:
                await percept.interrupt()
            except Exception:
                logger.warning("could not interrupt previous question")
        try:
            await percept.update_instructions(_instructions(state))
            if ask_next:
                await percept.generate_reply(
                    "Answer saved. Call prepare_documents now." if state.get("done")
                    else "Answer saved. Ask only the new CURRENT STEP question in English. "
                    + _step_context(state)
                )
        except Exception:
            logger.warning("could not refresh voice instructions or request the next question")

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
        if kind == "interrupt":
            if voice_ready:
                try:
                    await percept.interrupt()
                except Exception:
                    logger.warning("could not interrupt voice playback")
            return
        async with lock:
            try:
                if kind == "back":
                    new_state = await engine.go_back(str(command.get("node_id", "")))
                elif kind in ("answer", "cancel_review"):
                    new_state = await _review_command(engine, state, command)
                    if new_state is None:
                        return
                elif kind == "documents":
                    new_state = await engine.documents()
                else:
                    logger.warning("unknown command type: %s", kind)
                    return
            except EngineError as exc:
                logger.info("command rejected: %s", exc)
                if kind == "answer":
                    state = {k: v for k, v in state.items() if k != "voice_review"}
                    await _publish_tree(ctx.room, state)
                    await publish_status("Answer not saved. Please check the value and try again.")
                return
            state = new_state
            await _publish_tree(ctx.room, state)
            if voice_ready:
                await sync_voice(ask_next=kind == "answer")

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

    async def close_empty_session() -> None:
        # A brief reconnect grace avoids killing a call on a transient reconnect.
        await asyncio.sleep(3)
        if not any(
            participant.kind == rtc.ParticipantKind.PARTICIPANT_KIND_STANDARD
            for participant in ctx.room.remote_participants.values()
        ):
            stopped.set()
            ctx.shutdown(reason="Founder left the room")

    def on_participant_left(participant: rtc.RemoteParticipant) -> None:
        if participant.kind != rtc.ParticipantKind.PARTICIPANT_KIND_STANDARD:
            return
        task = asyncio.create_task(close_empty_session())
        command_tasks.add(task)
        task.add_done_callback(command_tasks.discard)

    ctx.room.register_text_stream_handler(COMMAND_TOPIC, on_command)
    ctx.room.on("participant_connected", on_participant)
    ctx.room.on("participant_disconnected", on_participant_left)

    initial_state = state
    instructions = _instructions(state)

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
        ctx.room.off("participant_disconnected", on_participant_left)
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
            async with lock:
                voice_ready = True
                # A typed answer may arrive during the initial Percept handshake.
                if state is not initial_state and state.get("facts") != initial_state.get("facts"):
                    await sync_voice(ask_next=True)
            await publish_status("Voice connected. Please speak English.")
            await percept.wait_closed()
            await publish_status("Voice disconnected. You can continue using the tree controls.")
        except Exception as exc:
            logger.warning("voice unavailable (%s): %s", type(exc).__name__, exc)
            await publish_status(_voice_unavailable_message(exc))
    # Do not let a remote voice outage tear down the deterministic tree session.
    await stopped.wait()


def main() -> None:
    # LiveKit Agents 1.9 uses a 2s control socket deadline. Short Wi-Fi
    # stalls were repeatedly deregistering this worker during the demo.
    from livekit.agents import worker
    if getattr(worker, "WORKER_PONG_TIMEOUT", None) == 2.0:
        worker.WORKER_PONG_TIMEOUT = 8.0
    cli.run_app(server)


if __name__ == "__main__":
    main()
