# Opening and closing markers of Gemma's thought and tool call blocks
_BLOCKS = {"<|channel>": "<channel|>", "<|tool_call>": "<tool_call|>"}


class MarkupFilter:
    """Removes Gemma control blocks that leak into a streamed reply."""

    def __init__(self) -> None:
        self._buffer = ""
        self._end_marker: str | None = None

    def feed(self, text: str) -> str:
        """Add streamed text and return the part that is safe to show."""
        self._buffer += text
        visible = ""
        while True:
            if self._end_marker:
                _, found, after = self._buffer.partition(self._end_marker)
                if not found:
                    return visible
                self._buffer = after
                self._end_marker = None

            starts = [m for m in _BLOCKS if m in self._buffer]
            if not starts:
                break
            start = min(starts, key=self._buffer.index)
            before, _, self._buffer = self._buffer.partition(start)
            visible += before
            self._end_marker = _BLOCKS[start]

        # Hold back a trailing partial marker until the next chunk arrives
        tail = self._buffer.rfind("<")
        if tail == -1 or not any(m.startswith(self._buffer[tail:]) for m in _BLOCKS):
            tail = len(self._buffer)
        visible += self._buffer[:tail]
        self._buffer = self._buffer[tail:]
        return visible

    def flush(self) -> str:
        """Return held-back text at the end of the stream, minus any open block."""
        return "" if self._end_marker else self._buffer
