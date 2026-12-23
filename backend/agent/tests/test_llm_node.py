from collections.abc import AsyncIterator
from typing import Any

import pytest
from livekit.agents import Agent, ModelSettings, llm

from agent.main import Assistant

LEAKED_THOUGHT = "<|channel>thought<tool_call|>"


class FakeLlm:
    """Replaces the default LLM node with scripted replies."""

    def __init__(self, *replies: list[str]) -> None:
        self.replies = list(replies)
        self.offered_tools: list[list[Any]] = []

    async def __call__(
        self, agent: Agent, chat_ctx: llm.ChatContext, tools: list[Any], settings: Any
    ) -> AsyncIterator[llm.ChatChunk]:
        self.offered_tools.append(tools)
        for text in self.replies.pop(0):
            yield llm.ChatChunk(
                id="1", delta=llm.ChoiceDelta(role="assistant", content=text)
            )


async def run_node(
    monkeypatch: pytest.MonkeyPatch, fake: FakeLlm, *, after_tool_result: bool = False
) -> str:
    monkeypatch.setattr(Agent.default, "llm_node", fake)
    chat_ctx = llm.ChatContext.empty()
    chat_ctx.add_message(role="user", content="What are Alexander's skills?")
    if after_tool_result:
        chat_ctx.items.append(
            llm.FunctionCallOutput(
                call_id="1", name="navigate_to", output="ok", is_error=False
            )
        )
    tools: Any = ["a tool"]
    text = ""
    async for chunk in Assistant().llm_node(chat_ctx, tools, ModelSettings()):
        if isinstance(chunk, str):
            text += chunk
        elif isinstance(chunk, llm.ChatChunk) and chunk.delta:
            text += chunk.delta.content or ""
    return text


@pytest.mark.asyncio
@pytest.mark.parametrize("after_tool_result", [False, True])
async def test_tools_are_withheld_after_a_tool_result(
    monkeypatch: pytest.MonkeyPatch, after_tool_result: bool
) -> None:
    fake = FakeLlm(["answer"])
    await run_node(monkeypatch, fake, after_tool_result=after_tool_result)
    assert fake.offered_tools == [[] if after_tool_result else ["a tool"]]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("chunks", "expected"),
    [
        (["Python", " and SQL"], "Python and SQL"),
        (["<|channel>thought\n<channel|>Python"], "Python"),
        (["<|chan", "nel>thou", "ght<chan", "nel|>Pyth", "on"], "Python"),
        (["<|tool_call>call:highlight_text{}<tool_", "call|>Python"], "Python"),
        (["<|channel>a<channel|><|tool_call>b<tool_call|>Python"], "Python"),
        (["R <", "- c(1, 2) <"], "R <- c(1, 2) <"),
    ],
)
async def test_leaked_markup_is_removed(
    monkeypatch: pytest.MonkeyPatch, chunks: list[str], expected: str
) -> None:
    assert await run_node(monkeypatch, FakeLlm(chunks)) == expected


@pytest.mark.asyncio
async def test_retries_once_when_only_markup_is_returned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert (
        await run_node(monkeypatch, FakeLlm([LEAKED_THOUGHT], ["Python"])) == "Python"
    )
