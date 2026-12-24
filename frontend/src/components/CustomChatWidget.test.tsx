import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { submitHeroPrompt } from "../lib/heroPrompt";
import { CustomChatWidget } from "./CustomChatWidget";

const { room, send, emit } = vi.hoisted(() => {
  const handlers = new Map<string, Set<() => void>>();
  return {
    send: vi.fn().mockResolvedValue(undefined),
    emit: (event: string) => {
      for (const handler of handlers.get(event) ?? []) handler();
    },
    room: {
      state: "disconnected",
      remoteParticipants: new Map<string, unknown>(),
      localParticipant: undefined,
      on: (event: string, handler: () => void) => {
        handlers.set(event, (handlers.get(event) ?? new Set()).add(handler));
      },
      off: (event: string, handler: () => void) => {
        handlers.get(event)?.delete(handler);
      },
    },
  };
});

vi.mock("@livekit/components-react", () => {
  const chat = { chatMessages: [], send, isSending: false };
  const transcriptions: unknown[] = [];
  return {
    useChat: () => chat,
    useRoomContext: () => room,
    useTranscriptions: () => transcriptions,
    useVoiceAssistant: () => ({ state: "disconnected", audioTrack: undefined }),
  };
});
vi.mock("../hooks/agents-ui/use-agent-control-bar", () => ({
  useInputControls: vi.fn(),
}));
vi.mock("./agents-ui/agent-audio-visualizer-wave", () => ({
  AgentAudioVisualizerWave: () => null,
}));
vi.mock("./ThemeProvider", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("./agents-ui/agent-track-control", () => ({ AgentTrackControl: () => null }));

const question = "What are Alexander's skills?";

describe("CustomChatWidget hero prompts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    room.remoteParticipants.clear();
  });

  it("delivers a message submitted before the widget loaded once the agent joins", async () => {
    submitHeroPrompt({ message: question });
    render(<CustomChatWidget shouldConnect />);

    expect(screen.getByText(question)).toBeTruthy();
    expect(screen.queryByText(/currently on standby/)).toBeNull();
    expect(send).not.toHaveBeenCalled();

    room.remoteParticipants.set("agent", {});
    await act(async () => emit("participantConnected"));

    expect(send).toHaveBeenCalledExactlyOnceWith(question);
  });

  it("shows the standby reply when the agent never joins", async () => {
    render(<CustomChatWidget shouldConnect />);
    await act(async () => submitHeroPrompt({ message: question }));
    expect(screen.queryByText(/currently on standby/)).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(20_000));

    expect(screen.getAllByText(question)).toHaveLength(1);
    expect(screen.getByText(/currently on standby/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });
});
