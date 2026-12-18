"""LiveKit worker: Percept-1 voice + founding MockEngine/HttpEngine."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from uuid import uuid4
from urllib.parse import urlparse
from pathlib import Path
from typing import Any
from collections.abc import Awaitable, Callable

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import AgentServer, JobContext, cli, function_tool, llm
from livekit.plugins import mazed

from bonkoai_voice.bonko_engine import BonkoServerEngine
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
do not say it succeeded. When done, ask once whether the founder wants the
founding checklist. Wait for their reply. On acceptance call prepare_documents
immediately, before acknowledging. Only after success say the checklist is ready
to download and briefly summarize it. Never offer it again once prepared.
EMAIL: On an email request, call draft_email first. Read the recipient,
subject and body to the founder and ask whether to send THIS exact draft.
Wait for a new explicit user confirmation before calling confirm_send_email.
Never treat the original email request as confirmation of an unseen draft.
If the founder changes anything, create a new draft and ask again. Never invent
confirmation or send without it. Do not claim email was sent before tool success.
""".strip()


CHECKLIST_OFFER = "Would you like me to prepare your founding checklist?"


def _accepts_checklist(text: str) -> bool:
    # Only for the local draft. Never interpret this as an email confirmation.
    words = " ".join(re.findall(r"[a-z]+", text.lower()))
    return words in {
        "yes", "yes please", "sure", "please do", "go ahead", "yes go ahead",
        "yes please do", "please prepare it", "yes please go ahead",
        "prepare my founding checklist", "yes please prepare the checklist",
    }


def _step_context(state: dict[str, Any]) -> str:
    current = state.get("current") or {}
    question = current.get("say")
    if state.get("done"):
        question = None if state.get("documents") else CHECKLIST_OFFER
    return json.dumps({
        "checklist_ready": bool(state.get("documents")),
        "done": bool(state.get("done")),
        "node_id": current.get("node_id"),
        "fact": current.get("fact"),
        "question": question,
        "options": current.get("options"),
        "facts": state.get("facts", {}),
    }, ensure_ascii=False, default=str)


def _instructions(state: dict[str, Any]) -> str:
    return f"{INSTRUCTIONS}\n\nCURRENT STEP: {_step_context(state)}"


BONKO_INSTRUCTIONS = """
You are Bonkoai, a concise voice guide for Austrian business workflows
(founding, hiring, tax changes, trade updates, and related topics).
Offer guidance and draft checklists only; you are not a licensed tax adviser.
Speak English unless the user clearly speaks German.

CURRENT STATE.graph_id names the active workflow. Stay on that topic; do not
steer the founder into a different graph unless they ask to switch.

The backend advisor owns all legal rules and workflow steps.
On every user answer or request, IMMEDIATELY call send_to_advisor with a concise summary of what the founder said.
Never claim something was saved or advance the workflow without calling send_to_advisor.
Only pass approve=True when CURRENT STATE.confirm is true AND the founder explicitly approves the listed action.
After send_to_advisor returns:
- Speak the question or guidance back clearly and concisely in 1-3 short sentences.
- If confirm is true, list the proposed action clearly and ask for explicit approval before proceeding.
- If requested_documents is non-empty, explicitly ask the founder to upload those documents using the upload card on screen.
- Never read internal step IDs, JSON, or tool names aloud.
If awaiting_auth is true, politely tell the founder to sign in on screen so the session can begin.
EMAIL: On an email request, call draft_email first. Read recipient, subject and body and ask whether to send THIS exact draft. Wait for explicit confirmation before confirm_send_email.
""".strip()


def _bonko_step_context(state: dict[str, Any]) -> str:
    current = state.get("current") or {}
    return json.dumps({
        "done": bool(state.get("done")),
        "awaiting_auth": bool(state.get("awaiting_auth")),
        "graph_id": state.get("graph_id"),
        "phase_title": state.get("active_step_title"),
        "question": current.get("say"),
        "confirm": bool(current.get("confirm", False)),
        "requested_documents": current.get("requested_documents") or [],
        "company": state.get("company") or {},
        "last_answer": state.get("last_answer"),
    }, ensure_ascii=False, default=str)


def _bonko_instructions(state: dict[str, Any]) -> str:
    return f"{BONKO_INSTRUCTIONS}\n\nCURRENT STATE: {_bonko_step_context(state)}"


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
    on_progress: Callable[[dict[str, Any], str], Awaitable[None]] | None = None,
) -> list[Any]:
    tool_lock = lock or asyncio.Lock()
    email_drafts = EmailDrafts()
    email_lock = asyncio.Lock()
    is_bonko = isinstance(engine, BonkoServerEngine)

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
    async def send_to_advisor(message: str, approve: bool = False) -> str:
        """Forward the founder's spoken message or answer to the backend advisor.

        Args:
            message: The founder's answer, question, or request in plain text.
            approve: Set true only when CURRENT STATE.confirm is true and the founder explicitly approved.
        """
        if not isinstance(engine, BonkoServerEngine):
            return await record_answer(value=message)
        async with tool_lock:
            current = get_state() if get_state else {}
            confirm_pending = bool((current.get("current") or {}).get("confirm", False))
            state = await apply(
                engine.send_message(
                    message,
                    approve=bool(approve and confirm_pending),
                    on_progress=on_progress,
                )
            )
        current = state.get("current") or {}
        if state.get("done"):
            return json.dumps({
                "done": True,
                "summary": state.get("last_answer") or "",
                "company": state.get("company") or {},
            }, ensure_ascii=False, default=str)
        return json.dumps({
            "done": False,
            "phase_title": state.get("active_step_title"),
            "question": current.get("say") or "",
            "confirm": bool(current.get("confirm", False)),
            "requested_documents": current.get("requested_documents") or [],
            "company": state.get("company") or {},
        }, ensure_ascii=False, default=str)

    @function_tool
    async def record_answer(value: str, fact: str = "") -> str:
        """Stage one spoken answer for review and read it back without advancing.

        Args:
            value: Answer string. Numbers must use digits; choices use option ids.
            fact: Exact current fact id from CURRENT STEP; omit to use current fact.
        """
        if isinstance(engine, BonkoServerEngine):
            return await send_to_advisor(value)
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
            current_state = get_state()
            return (
                _bonko_step_context(current_state)
                if is_bonko
                else _step_context(current_state)
            )
        raise llm.ToolError("Current state is unavailable.")

    @function_tool
    async def prepare_documents() -> str:
        """Draft the founding checklist once all engine questions are answered."""
        async with tool_lock:
            state = get_state() if get_state else {}
            if state.get("documents"):
                await _publish_tree(room, state)
            else:
                state = await apply(engine.documents())
        docs = state.get("documents") or []
        if not docs:
            raise llm.ToolError("Checklist unavailable. Please try Prepare checklist again.")
        return ("Checklist ready. Tell the founder to click Download checklist, then summarize "
                "the first steps. Do not offer to prepare it again. " + docs[0].get("summary", ""))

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

    tools = [record_answer, get_current_step, prepare_documents, go_back,
             draft_email, confirm_send_email]
    if is_bonko:
        tools.insert(0, send_to_advisor)
    return tools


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

    is_bonko = isinstance(engine, BonkoServerEngine)
    render_instructions = _bonko_instructions if is_bonko else _instructions

    lock = asyncio.Lock()

    async def cache_state(new_state: dict[str, Any]) -> None:
        nonlocal state
        state = new_state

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

    async def publish_progress(progress_state: dict[str, Any], message: str) -> None:
        nonlocal state
        state = progress_state
        try:
            await _publish_tree(ctx.room, progress_state)
        except Exception:
            logger.warning("could not publish progress state")
        await publish_status(message)

    tools = _build_tools(
        engine,
        ctx.room,
        lock=lock,
        on_state=cache_state,
        get_state=lambda: state,
        on_progress=publish_progress if is_bonko else None,
    )

    async def sync_voice(ask_next: bool) -> None:
        # Called under the command lock so two fast answers stay in engine order.
        # Keep instruction refresh and reply generation independent: a schema-heavy
        # CURRENT STEP must not prevent speaking the next engine question.
        if ask_next:
            try:
                await percept.interrupt()
            except Exception:
                logger.warning("could not interrupt previous question")
        try:
            await percept.update_instructions(render_instructions(state))
        except Exception:
            logger.warning("could not refresh voice instructions", exc_info=True)
        if not ask_next:
            return
        current = state.get("current") or {}
        if is_bonko:
            prompt = (
                "Summarize the advisor update for the founder in English, then ask only "
                "the CURRENT STATE question (or confirmation / document request). "
                + _bonko_step_context(state)
            )
        elif state.get("done") and not state.get("documents"):
            prompt = (
                "Answer saved. Ask only this question and wait for the user: "
                + CHECKLIST_OFFER
            )
        else:
            question = (current.get("say") or "").strip()
            if not question:
                logger.warning(
                    "no engine question to speak; current=%s done=%s",
                    current.get("node_id"),
                    state.get("done"),
                )
                return
            prompt = (
                "Answer saved. Ask the founder this next question in English now, "
                "then wait for their reply. Do not skip ahead.\n"
                f"Question: {question}"
            )
            if current.get("options"):
                prompt += "\nOptions: " + json.dumps(current.get("options"), ensure_ascii=False)
        try:
            await percept.generate_reply(prompt)
            logger.info(
                "queued next voice question node=%s fact=%s graph=%s",
                current.get("node_id"),
                current.get("fact"),
                state.get("graph_id"),
            )
        except Exception:
            logger.warning("could not request the next voice question", exc_info=True)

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
            if isinstance(engine, BonkoServerEngine):
                await engine.cancel()
            if voice_ready:
                try:
                    await percept.interrupt()
                except Exception:
                    logger.warning("could not interrupt voice playback")
            return
        if kind == "cancel" and isinstance(engine, BonkoServerEngine):
            await engine.cancel()
            return
        # Free-text for the deterministic Http/Mock path (Bonko handles `message` below).
        if kind == "message" and not isinstance(engine, BonkoServerEngine):
            text = str(command.get("text", "")).strip()
            if not text or not voice_ready:
                return
            async with lock:
                try:
                    await percept.interrupt()
                except Exception:
                    logger.warning("could not interrupt before free-text reply")
                try:
                    await percept.update_instructions(_instructions(state))
                    await percept.generate_reply(
                        "The founder typed a free message (not a graph answer button). "
                        "Respond in English. If they confirm sending the email draft, "
                        "call confirm_send_email only after that explicit confirmation. "
                        "If they are answering the CURRENT STEP question, call record_answer. "
                        f"Founder message: {text}"
                    )
                    logger.info("queued free-text voice reply (%s chars)", len(text))
                except Exception:
                    logger.warning("could not handle free-text message", exc_info=True)
            return
        async with lock:
            try:
                if isinstance(engine, BonkoServerEngine):
                    if kind == "auth":
                        new_state = await engine.authenticate(
                            str(command.get("token", "")),
                            graph=str(command["graph"]) if "graph" in command and command.get("graph") is not None else None,
                            initial_prompt=(
                                str(command["initial_prompt"])
                                if command.get("initial_prompt")
                                else None
                            ),
                            on_progress=publish_progress,
                        )
                    elif kind == "start_graph":
                        new_state = await engine.authenticate(
                            engine.token or "",
                            graph=str(command.get("graph") or "auto"),
                            initial_prompt=(
                                str(command["initial_prompt"])
                                if command.get("initial_prompt")
                                else None
                            ),
                            on_progress=publish_progress,
                        )
                    elif kind == "message":
                        docs = [str(d) for d in (command.get("documents") or []) if d]
                        new_state = await engine.send_message(
                            str(command.get("text", "")),
                            documents=docs,
                            approve=bool(command.get("approve", False)),
                            on_progress=publish_progress,
                        )
                    elif kind == "answer":
                        new_state = await engine.send_message(
                            str(command.get("value", "")),
                            on_progress=publish_progress,
                        )
                    elif kind == "back":
                        new_state = await engine.go_back(str(command.get("node_id", "")))
                    elif kind == "documents":
                        new_state = await engine.documents()
                    else:
                        logger.warning("unknown command type: %s", kind)
                        return
                elif kind == "back":
                    new_state = await engine.go_back(str(command.get("node_id", "")))
                elif kind in ("answer", "cancel_review"):
                    new_state = await _review_command(engine, state, command)
                    if new_state is None:
                        return
                elif kind == "documents":
                    new_state = state if state.get("documents") else await engine.documents()
                else:
                    logger.warning("unknown command type: %s", kind)
                    return
            except EngineError as exc:
                logger.info("command rejected: %s", exc)
                if is_bonko:
                    await publish_status(str(exc))
                elif kind == "documents":
                    await publish_status("Checklist unavailable. Select Prepare checklist to retry.")
                elif kind == "answer":
                    state = {k: v for k, v in state.items() if k != "voice_review"}
                    await _publish_tree(ctx.room, state)
                    await publish_status("Answer not saved. Please check the value and try again.")
                return
            state = new_state
            await _publish_tree(ctx.room, state)
            if is_bonko and kind in ("auth", "message", "start_graph", "answer"):
                if state.get("done"):
                    await publish_status("Checklist ready.")
                elif (state.get("current") or {}).get("confirm"):
                    await publish_status("Confirmation required before taking action.")
                elif (state.get("current") or {}).get("requested_documents"):
                    await publish_status("Waiting for requested documents or your answer.")
                else:
                    graph_label = state.get("graph_id") or "advisor"
                    await publish_status(f"Advisor ready ({graph_label}).")
            elif kind == "documents":
                await publish_status("Your draft checklist is ready to download.")
            # UI edits change the question the voice model must ask next.
            if voice_ready:
                if is_bonko:
                    # Speak after auth / topic switch / advisor turns unless FE opts out.
                    default_speak = kind in ("auth", "start_graph", "message", "answer")
                    want_speak = (
                        default_speak
                        if "speak" not in command
                        else bool(command.get("speak"))
                    )
                    ask_next = want_speak and bool(
                        state.get("current") or state.get("last_answer")
                    )
                else:
                    ask_next = kind == "answer"
                await sync_voice(ask_next=ask_next)

    # Percept sometimes acknowledges a clear yes without invoking a tool.
    # Limit the fallback to the next final utterance after its checklist offer.
    offer_track: str | None = None

    async def read_confirmation(reader: rtc.TextStreamReader) -> None:
        nonlocal state, offer_track
        snapshot = state
        text = await reader.read_all()
        attrs = reader.info.attributes
        track = attrs.get("lk.transcribed_track_id")
        if not track or attrs.get("lk.transcription_final") != "true":
            return
        async with lock:
            if state is not snapshot or not state.get("done") or state.get("documents"):
                offer_track = None
                return
            previous, offer_track = offer_track, None
            if CHECKLIST_OFFER.lower() in text.lower():
                offer_track = track
            elif previous and previous != track and _accepts_checklist(text):
                try:
                    state = await engine.documents()
                except EngineError:
                    await publish_status("Checklist unavailable. Select Prepare checklist to retry.")
                    return
                await _publish_tree(ctx.room, state)
                if voice_ready:
                    await sync_voice(ask_next=False)

    def on_transcript(reader: rtc.TextStreamReader, _identity: str) -> None:
        task = asyncio.create_task(read_confirmation(reader))
        command_tasks.add(task)
        task.add_done_callback(command_tasks.discard)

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
    ctx.room.register_text_stream_handler("lk.transcription", on_transcript)
    ctx.room.on("participant_connected", on_participant)
    ctx.room.on("participant_disconnected", on_participant_left)

    initial_state = state
    instructions = render_instructions(state)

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
            ctx.room.unregister_text_stream_handler("lk.transcription")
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
