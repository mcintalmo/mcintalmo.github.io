# ruff: noqa: E402
import os

# Initialize OpenTelemetry programmatic auto-instrumentation if endpoint is configured
# This MUST happen before importing any instrumented modules.
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    print(
        "[OTel Diagnostic] Initializing programmatic auto-instrumentation for agent..."
    )
    try:
        from opentelemetry.instrumentation.auto_instrumentation import initialize

        initialize()
        print(
            "[OTel Diagnostic] Programmatic auto-instrumentation for agent "
            "initialized successfully."
        )
    except Exception as e:
        print(
            f"[OTel Diagnostic] Programmatic auto-instrumentation for agent failed: {e}"
        )


import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator
from typing import Any

import aiohttp
import httpx2
from livekit import rtc
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    ChatMessage,
    ConversationItemAddedEvent,
    ErrorEvent,
    JobContext,
    JobProcess,
    ModelSettings,
    TurnHandlingOptions,
    cli,
    llm,
    room_io,
    stt,
)
from livekit.agents.types import APIConnectOptions, FlushSentinel
from livekit.agents.voice.agent_session import SessionConnectOptions
from livekit.agents.voice.turn import EndpointingOptions
from livekit.plugins import cartesia, openai, silero
from livekit.plugins.openai.tts import AUDIO_STREAM_MODELS

from agent.config import AgentSessionSettings, LlmSettings
from agent.markup_filter import MarkupFilter
from agent.prompt import get_portfolio_assistant_instructions
from agent.tools import make_portfolio_tools
from agent.whisper_stt import WhisperSTT

__all__ = ["Assistant", "LlmSettings"]

AUDIO_STREAM_MODELS.add("kokoro")

# Patch Python 3.14 multiprocessing ValueError in livekit.agents IPC health check
try:
    from livekit.agents.ipc import inference_proc_executor

    _orig_is_alive = inference_proc_executor.InferenceProcExecutor.is_alive

    def _safe_is_alive(self: Any) -> bool:
        try:
            return _orig_is_alive(self)
        except (ValueError, AttributeError):
            return False

    setattr(inference_proc_executor.InferenceProcExecutor, "is_alive", _safe_is_alive)
except Exception:
    pass

# Patch livekit.agents utils.ConnectionPool and cartesia.TTS to prevent
# stale/closed WebSocket reuse
try:
    from livekit.agents import utils as agent_utils
    from livekit.plugins.cartesia.constants import API_AUTH_HEADER, USER_AGENT

    _orig_pool_get = agent_utils.ConnectionPool.get

    async def _safe_pool_get(self: Any, *, timeout: float) -> Any:
        # Purge dead connections from the pool before acquiring
        for conn in list(self._available):
            if getattr(conn, "closed", False):
                self.remove(conn)
        conn = await _orig_pool_get(self, timeout=timeout)
        if getattr(conn, "closed", False):
            self.remove(conn)
            conn = await _orig_pool_get(self, timeout=timeout)
        return conn

    agent_utils.ConnectionPool.get = _safe_pool_get  # type: ignore[method-assign]

    _orig_cartesia_connect_ws = cartesia.TTS._connect_ws

    async def _safe_cartesia_connect_ws(
        self: Any, timeout: float
    ) -> aiohttp.ClientWebSocketResponse:
        session = self._ensure_session()
        url = self._opts.get_ws_url(
            f"/tts/websocket?cartesia_version={self._opts.api_version}"
        )
        try:
            return await asyncio.wait_for(
                session.ws_connect(
                    url,
                    headers={
                        "User-Agent": USER_AGENT,
                        API_AUTH_HEADER: self._opts.api_key,
                    },
                    heartbeat=15.0,
                ),
                timeout,
            )
        except Exception:
            return await _orig_cartesia_connect_ws(self, timeout)

    cartesia.TTS._connect_ws = _safe_cartesia_connect_ws  # type: ignore[method-assign]
except Exception:
    pass

logger = logging.getLogger("agent")

UNAVAILABLE_MESSAGE = (
    "Sorry, I can't answer right now. I may have reached my daily limit. "
    "Please try again later, or use the contact details on this page to reach "
    "Alexander directly."
)

ANSWER_AFTER_TOOLS_PROMPT = (
    "The tools have already run. Reply to the visitor now in plain words. "
    "Do not write tool calls."
)


class Assistant(Agent):
    def __init__(self, is_voice: bool = True) -> None:
        super().__init__(instructions=get_portfolio_assistant_instructions())

    async def llm_node(
        self,
        chat_ctx: llm.ChatContext,
        tools: list[llm.Tool],
        model_settings: ModelSettings,
    ) -> AsyncIterator[llm.ChatChunk | str | FlushSentinel]:
        # Right after a tool result, Gemma often writes out raw control tokens or tool
        # calls instead of an answer, so withhold tools and ask for plain words.
        if chat_ctx.items and chat_ctx.items[-1].type == "function_call_output":
            tools = []
            chat_ctx = chat_ctx.copy()
            chat_ctx.add_message(role="system", content=ANSWER_AFTER_TOOLS_PROMPT)
            model_settings = ModelSettings()

        # Retry once if the model produced nothing but leaked markup
        for _ in range(2):
            markup_filter = MarkupFilter()
            has_output = False
            async for chunk in Agent.default.llm_node(
                self, chat_ctx, tools, model_settings
            ):
                if isinstance(chunk, llm.ChatChunk) and chunk.delta:
                    if chunk.delta.content:
                        chunk.delta.content = markup_filter.feed(chunk.delta.content)
                        has_output |= bool(chunk.delta.content.strip())
                    has_output |= bool(chunk.delta.tool_calls)
                yield chunk
            if remainder := markup_filter.flush():
                has_output = True
                yield remainder
            if has_output:
                return
            logger.warning("LLM returned no visible output")


def prewarm(proc: JobProcess) -> None:
    proc.userdata["vad"] = silero.VAD.load(
        min_speech_duration=0.1,
        min_silence_duration=0.5,
        activation_threshold=0.5,
    )


server = AgentServer(setup_fnc=prewarm, num_idle_processes=6)
app = server


@server.rtc_session(agent_name="portfolio-agent")
async def portfolio_agent(ctx: JobContext) -> None:
    # Logging setup
    # Add any other context you want in all log entries here
    settings = AgentSessionSettings()
    ctx.log_context_fields = {
        "room": ctx.room.name,
    }
    if settings.tts_provider == "cartesia" and settings.cartesia_tts.api_key:
        tts = cartesia.TTS(
            model=settings.cartesia_tts.model,
            voice=settings.cartesia_tts.voice,
            language=settings.cartesia_tts.language,
            api_key=settings.cartesia_tts.api_key,
        )
        logger.info("Using Cartesia TTS (model=%s)", settings.cartesia_tts.model)
    else:
        tts = openai.TTS(
            model=settings.tts.model,
            base_url=settings.tts.base_url,
            api_key=settings.tts.api_key,
            voice=settings.tts.voice,
            response_format=settings.tts.response_format,
        )
        logger.info("Using self-hosted TTS (model=%s)", settings.tts.model)

    turn_handling = TurnHandlingOptions(
        turn_detection="vad",
        endpointing=EndpointingOptions(
            mode="fixed",
            min_delay=0.5,
            max_delay=1.5,
        ),
        preemptive_generation={
            "enabled": True,
            "preemptive_tts": True,
        },
    )

    if settings.stt_provider == "whisper-stream":
        logger.info(
            "Initializing Whisper streaming STT (with Silero VAD) at %s",
            settings.stt.ws_url,
        )
        stt_instance: stt.STT = WhisperSTT(
            ws_url=settings.stt.ws_url,
            base_url=settings.stt.base_url,
            model=settings.stt.model,
            vad=ctx.proc.userdata["vad"],
        )
    else:
        logger.info("Initializing batch Whisper STT (StreamAdapter)")
        stt_instance = stt.StreamAdapter(
            stt=openai.STT(
                model=settings.stt.model,
                base_url=settings.stt.base_url,
                api_key=settings.stt.api_key,
            ),
            vad=ctx.proc.userdata["vad"],
        )

    session: AgentSession[Any] = AgentSession(
        vad=ctx.proc.userdata["vad"],
        stt=stt_instance,
        llm=openai.LLM(
            model=settings.llm.model,
            base_url=settings.llm.base_url,
            api_key=settings.llm.api_key,
            timeout=httpx2.Timeout(60.0),
        ),
        tts=tts,
        turn_handling=turn_handling,
        tools=make_portfolio_tools(),
        max_tool_steps=1,
        conn_options=SessionConnectOptions(
            llm_conn_options=APIConnectOptions(max_retry=0, timeout=60.0)
        ),
    )

    followup_task: asyncio.Task[None] | None = None
    background_tasks: set[asyncio.Task[Any]] = set()

    @session.on("close")
    def on_session_close() -> None:
        nonlocal followup_task
        if followup_task is not None and not followup_task.done():
            followup_task.cancel()
        for t in background_tasks:
            if not t.done():
                t.cancel()
        logger.debug("AgentSession closed, shutting down JobContext")
        ctx.shutdown(reason="session closed")

    @session.on("error")
    def on_session_error(ev: ErrorEvent) -> None:
        # Follow-up suggestions share this LLM, so only speak up when a reply failed.
        if (
            isinstance(ev.error, llm.LLMError)
            and not ev.error.recoverable
            and session.agent_state == "thinking"
        ):
            session.say(UNAVAILABLE_MESSAGE)

    @session.on("conversation_item_added")
    def on_conversation_item_added(ev: ConversationItemAddedEvent) -> None:
        nonlocal followup_task
        item = ev.item
        if isinstance(item, ChatMessage) and item.role == "assistant":
            text = item.text_content
            if text:

                async def send_chat() -> None:
                    try:
                        # 1. Send via native text stream (topic="lk-chat-topic")
                        await ctx.room.local_participant.send_text(
                            text,
                            topic="lk-chat-topic",
                        )
                        # 2. Publish JSON data packet for LiveKit useChat hook
                        chat_pkt = json.dumps(
                            {
                                "id": f"asst-{time.time()}",
                                "message": text,
                                "timestamp": int(time.time() * 1000),
                            }
                        )
                        await ctx.room.local_participant.publish_data(
                            chat_pkt.encode("utf-8"),
                            reliable=True,
                            topic="lk-chat-topic",
                        )
                    except Exception as e:
                        logger.error(f"Failed to send text to lk-chat-topic: {e}")

                send_task = asyncio.create_task(send_chat())
                background_tasks.add(send_task)
                send_task.add_done_callback(background_tasks.discard)

                if followup_task is not None and not followup_task.done():
                    followup_task.cancel()

                if text == UNAVAILABLE_MESSAGE:
                    return

                async def generate_and_send_followups() -> None:
                    try:
                        # Brief debounce to coalesce rapid successive turns
                        await asyncio.sleep(1.0)

                        # Construct a temporary ChatContext containing history
                        llm_ctx = llm.ChatContext.empty()
                        system_prompt = (
                            "You are a helpful assistant. Based on the "
                            "conversation history below, generate exactly "
                            "three follow-up questions that the user might "
                            "want to ask next. The questions should be "
                            "natural, brief, and highly relevant to Alexander "
                            "McIntosh's professional background. Respond "
                            "ONLY with a JSON object containing a "
                            "'questions' key with a list of objects, each "
                            "containing 'title' (a short 2-4 word "
                            "abbreviation/label for a button, e.g., "
                            "'ML Experience') and 'prompt' (the full "
                            "question to send, e.g., 'What is Alexander's "
                            "ML experience?'), for example:\n"
                            '{"questions": [{"title": "ML Experience", '
                            '"prompt": "What is Alexander\'s ML experience?"}, '
                            '{"title": "Contact info", "prompt": '
                            '"How can I contact Alexander?"}, {"title": '
                            '"Education", "prompt": "Where did Alexander study?"}]}'
                            "\nDo not include any other markdown formatting, "
                            "code block ticks, or commentary."
                        )
                        llm_ctx.add_message(
                            role="system",
                            content=system_prompt,
                        )
                        if not isinstance(session.llm, llm.LLM):
                            logger.error(
                                "session.llm is not a standard LLM instance, "
                                "cannot generate followups"
                            )
                            return

                        # Add last few messages for context
                        messages = session.history.messages()
                        for msg in messages[-6:]:
                            if msg.role == "system" or not msg.text_content:
                                continue
                            llm_ctx.add_message(role=msg.role, content=msg.text_content)

                        # Call LLM manually using session.llm
                        chat_response = await session.llm.chat(
                            chat_ctx=llm_ctx
                        ).collect()
                        content = chat_response.text
                        if content:
                            clean_content = content.strip()
                            if clean_content.startswith("```"):
                                lines = clean_content.splitlines()
                                if len(lines) > 2:
                                    clean_content = "\n".join(lines[1:-1]).strip()

                            parsed = json.loads(clean_content)
                            if isinstance(parsed, dict) and "questions" in parsed:
                                # Publish via data channel using publish_data
                                await ctx.room.local_participant.publish_data(
                                    json.dumps(parsed).encode("utf-8"),
                                    reliable=True,
                                    topic="portfolio.followups",
                                )
                                logger.debug("Published followups: %s", clean_content)
                    except asyncio.CancelledError:
                        logger.debug("Followup generation task cancelled")
                        return
                    except Exception as e:
                        logger.error(f"Failed to generate or send followups: {e}")

                followup_task = asyncio.create_task(generate_and_send_followups())

    _recent_messages: set[str] = set()

    def _process_user_message(text: str, source: str) -> None:
        clean_text = text.strip()
        if not clean_text:
            return
        # Deduplication key within 2-second window
        msg_key = f"{clean_text}:{int(time.time() / 2)}"
        if msg_key in _recent_messages:
            logger.debug(
                "Skipping duplicate user message from %s: %s", source, clean_text
            )
            return
        _recent_messages.add(msg_key)
        if len(_recent_messages) > 100:
            _recent_messages.clear()

        logger.info("Processing user message from %s: %s", source, clean_text)
        session.interrupt()
        session.generate_reply(user_input=clean_text)

    async def on_text_input(
        session: AgentSession[Any], event: room_io.TextInputEvent
    ) -> None:
        _process_user_message(event.text, source="text_stream")

    @ctx.room.on("data_received")
    def on_data_received(dp: rtc.DataPacket) -> None:
        try:
            payload = dp.data.decode("utf-8")
            text = payload
            try:
                msg_data = json.loads(payload)
                if isinstance(msg_data, dict):
                    if msg_data.get("type") == "set_chat_mode":
                        mode = msg_data.get("mode", "text")
                        is_voice = mode == "voice"
                        logger.info("Setting chat mode via data packet: mode=%s", mode)
                        session.input.set_audio_enabled(is_voice)
                        session.output.set_audio_enabled(is_voice)
                        return
                    if "message" in msg_data and msg_data["message"]:
                        text = msg_data["message"]
                    elif "text" in msg_data and msg_data["text"]:
                        text = msg_data["text"]
            except Exception:
                pass

            if dp.topic in ("lk.chat", "lk-chat-topic", ""):
                _process_user_message(text, source="data_packet")
        except Exception as e:
            logger.error(f"Failed to process incoming chat data packet: {e}")

    @ctx.room.on("track_published")
    def on_track_published(
        pub: rtc.RemoteTrackPublication, participant: rtc.RemoteParticipant
    ) -> None:
        if pub.kind == rtc.TrackKind.KIND_AUDIO:
            logger.info(
                "Audio track published by %s, enabling audio input for STT",
                participant.identity,
            )
            session.input.set_audio_enabled(True)
            session.output.set_audio_enabled(True)

    await session.start(
        agent=Assistant(),
        room=ctx.room,
        room_options=room_io.RoomOptions(
            text_input=room_io.TextInputOptions(
                text_input_cb=on_text_input,
            ),
        ),
    )

    # Enable audio input & output after session initialization
    if session.input:
        session.input.set_audio_enabled(True)
    if session.output:
        session.output.set_audio_enabled(True)

    # Join the room and connect to the user
    await ctx.connect()

    @ctx.room.local_participant.register_rpc_method("set_chat_mode")
    async def on_set_chat_mode(data: rtc.RpcInvocationData) -> str:
        try:
            payload = json.loads(data.payload)
            mode = payload.get("mode", "text")
            logger.debug("Setting chat mode to %s", mode)
            is_voice = mode == "voice"
            session.input.set_audio_enabled(is_voice)
            session.output.set_audio_enabled(is_voice)
            return json.dumps({"success": True})
        except Exception as e:
            logger.error("Failed to set chat mode: %s", e)
            return json.dumps({"success": False, "error": str(e)})


if __name__ == "__main__":
    cli.run_app(server)
