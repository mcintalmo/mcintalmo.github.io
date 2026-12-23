import {
  type AgentState,
  type TrackReferenceOrPlaceholder,
  useChat,
  useRoomContext,
  useTranscriptions,
  useVoiceAssistant,
} from "@livekit/components-react";
import {
  AlertCircle,
  AudioLines,
  Bot,
  Check,
  Loader2,
  Maximize2,
  MessageSquareText,
  Mic,
  Minimize2,
  X,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { useInputControls } from "../hooks/agents-ui/use-agent-control-bar";
import { useDictation } from "../hooks/useDictation";
import { subscribeToHeroPrompts } from "../lib/heroPrompt";
import { mdToHtml } from "../lib/markdown";
import { AgentAudioVisualizerWave } from "./agents-ui/agent-audio-visualizer-wave";
import { AgentTrackControl } from "./agents-ui/agent-track-control";
import { useTheme } from "./ThemeProvider";
import { Button } from "./ui/button";

type UnifiedMessage = {
  id: string;
  sender: "user" | "assistant";
  text: string;
  timestamp: number;
};

import type { SuggestedQuestion } from "../lib/types";

// How long to wait for the agent before treating it as unavailable
const CONNECT_TIMEOUT_MS = 20_000;

interface CustomChatWidgetProps {
  shouldConnect?: boolean;
  onStartInteraction?: () => void;
  recommendedQuestions?: SuggestedQuestion[];
}

interface VoicePanelInnerProps {
  state: AgentState;
  audioTrack: TrackReferenceOrPlaceholder | undefined;
  chatMode: "text" | "voice";
  enableTextMode: () => void;
  enableVoiceMode: () => void;
}

function VoicePanelInner({
  state,
  audioTrack,
  chatMode,
  enableTextMode,
  enableVoiceMode,
}: VoicePanelInnerProps) {
  const {
    microphoneTrack,
    microphoneToggle,
    handleAudioDeviceChange,
    handleMicrophoneDeviceSelectError,
  } = useInputControls();

  const { theme } = useTheme();
  const visualizerColor = theme === "dark" ? "#22d3ee" : "#0284c7";

  const getStatusText = () => {
    switch (state) {
      case "connecting":
        return "Connecting to Voice Agent...";
      case "listening":
        return "Listening... Speak now";
      case "thinking":
        return "Thinking...";
      case "speaking":
        return "Agent is speaking...";
      default:
        return "Voice chat ready";
    }
  };

  return (
    <div className="p-4 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] border-t bg-background flex flex-col items-center gap-4 w-full">
      <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/80 animate-pulse h-4 flex items-center justify-center">
        {getStatusText()}
      </div>
      {state !== "disconnected" && (
        <div className="h-24 w-full flex items-center justify-center bg-muted/30 rounded-xl overflow-hidden relative">
          <AgentAudioVisualizerWave
            state={state}
            audioTrack={audioTrack}
            size="sm"
            color={visualizerColor}
            className="w-full h-full !aspect-auto"
          />
        </div>
      )}
      <div className="flex items-center gap-4 w-full justify-between">
        {/* Bottom Toggle in Voice Mode */}
        <div className="relative flex bg-muted/60 p-0.5 rounded-full border border-border/10 w-22 h-9 items-center cursor-pointer select-none shrink-0">
          <div
            className={`absolute top-0.5 bottom-0.5 w-[calc(50%-2px)] bg-background rounded-full shadow-sm border border-border/10 transition-all duration-300 ease-out ${
              chatMode === "text" ? "left-0.5" : "left-[calc(50%)]"
            }`}
          />
          <button
            type="button"
            onClick={enableTextMode}
            className={`flex-1 flex justify-center items-center h-full relative z-10 transition-colors duration-300 rounded-full focus:outline-hidden ${
              chatMode === "text"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
            title="Text Chat"
          >
            <MessageSquareText className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={enableVoiceMode}
            className={`flex-1 flex justify-center items-center h-full relative z-10 transition-colors duration-300 rounded-full focus:outline-hidden ${
              chatMode === "voice"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
            title="Voice Chat"
          >
            <AudioLines className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          id="voice-assistant-control-bar"
          className="flex-1 flex justify-end items-center gap-2"
        >
          <AgentTrackControl
            kind="audioinput"
            source="microphone"
            variant="outline"
            pressed={microphoneToggle.enabled}
            disabled={microphoneToggle.pending}
            audioTrack={microphoneTrack}
            onPressedChange={microphoneToggle.toggle}
            onActiveDeviceChange={handleAudioDeviceChange}
            onMediaDeviceError={handleMicrophoneDeviceSelectError}
            className="rounded-full bg-background border border-border/10 [&_button:first-child]:rounded-l-full [&_button:last-child]:rounded-r-full hover:bg-muted/30"
          />
        </div>
      </div>
    </div>
  );
}

interface ToolCall {
  callId: string;
  toolName: string;
  arguments: string;
  status: "running" | "completed" | "failed";
  timestamp: number;
}

type TimelineItem =
  | { type: "message"; data: UnifiedMessage }
  | { type: "tool_call"; data: ToolCall };

const formatToolCall = (name: string, argsStr: string): string => {
  try {
    const args = JSON.parse(argsStr);
    switch (name) {
      case "navigate_to":
        return `Navigating to ${args.target || "section"}`;
      case "get_work_experience_details":
        return args.company
          ? `Retrieving work experience details for ${args.company}`
          : "Retrieving all work experience details";
      case "get_education_details":
        return args.institution
          ? `Retrieving education details for ${args.institution}`
          : "Retrieving all education details";
      case "get_certificates_details":
        return args.name
          ? `Retrieving certification details for ${args.name}`
          : "Retrieving all certification details";
      case "get_project_details":
        return args.name
          ? `Retrieving project details for ${args.name}`
          : "Retrieving all project details";
      case "highlight_text":
        return `Highlighting "${args.text || ""}" on page`;
      case "expand_experience_card":
        return `Expanding work experience card for ${args.company || "company"}`;
      default: {
        // Format camelCase or snake_case tool name to Title Case
        const formattedName = name
          .replace(/_/g, " ")
          .replace(/([A-Z])/g, " $1")
          .trim();
        return `Executing ${formattedName}`;
      }
    }
  } catch {
    return `Executing ${name}`;
  }
};

export function CustomChatWidget({
  shouldConnect = false,
  onStartInteraction,
  recommendedQuestions,
}: CustomChatWidgetProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [isExpanded, setIsExpanded] = React.useState(false);
  const [chatMode, setChatMode] = React.useState<"text" | "voice">(() => {
    if (typeof window !== "undefined") {
      const pending = (window as unknown as Record<string, unknown>).pendingChatMode;
      if (pending === "voice" || pending === "text") {
        delete (window as unknown as Record<string, unknown>).pendingChatMode;
        return pending;
      }
    }
    return "text";
  });
  const sidebarRef = React.useRef<HTMLDivElement>(null);

  const room = useRoomContext();
  React.useEffect(() => {
    if (typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).room = room;
    }
  }, [room]);
  const { chatMessages, send, isSending } = useChat();
  const transcriptions = useTranscriptions();
  const { state, audioTrack } = useVoiceAssistant();
  const [pendingMessage, setPendingMessage] = React.useState<string | null>(null);
  const [isAgentOnline, setIsAgentOnline] = React.useState(false);

  const [unifiedMessages, setUnifiedMessages] = React.useState<UnifiedMessage[]>([]);
  const hasUserMessages = React.useMemo(() => {
    return unifiedMessages.some((msg) => msg.sender === "user");
  }, [unifiedMessages]);
  const [followups, setFollowups] = React.useState<SuggestedQuestion[]>([]);
  const [toolCalls, setToolCalls] = React.useState<ToolCall[]>([]);
  const messagesEndRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const handleDataReceived = (
      payload: Uint8Array,
      _participant?: unknown,
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic === "portfolio.followups") {
        try {
          const text = new TextDecoder().decode(payload);
          const data = JSON.parse(text);
          if (data && Array.isArray(data.questions)) {
            const normalized = data.questions.map((q: unknown) => {
              if (typeof q === "string") return { title: q, prompt: q };
              const obj = q as { title?: string; prompt?: string };
              return {
                title: obj?.title || obj?.prompt || "",
                prompt: obj?.prompt || obj?.title || "",
              };
            });
            setFollowups(normalized);
          }
        } catch (e) {
          console.error("Failed to parse followups:", e);
        }
      } else {
        try {
          const text = new TextDecoder().decode(payload);
          const event = JSON.parse(text);
          if (event && event.type === "tool_call_started") {
            setToolCalls((prev) => {
              if (prev.some((tc) => tc.callId === event.call_id)) {
                return prev;
              }
              return [
                ...prev,
                {
                  callId: event.call_id,
                  toolName: event.tool_name,
                  arguments: event.arguments,
                  status: "running",
                  timestamp: event.timestamp || Date.now(),
                },
              ];
            });
          } else if (event && event.type === "tool_call_completed") {
            setToolCalls((prev) => {
              const status = event.result.startsWith("Error:") ? "failed" : "completed";
              return prev.map((tc) =>
                tc.callId === event.call_id ? { ...tc, status } : tc,
              );
            });
          }
        } catch {
          // Ignore non-JSON or unrelated events
        }
      }
    };

    room.on("dataReceived", handleDataReceived);
    return () => {
      room.off("dataReceived", handleDataReceived);
    };
  }, [room]);

  const [roomState, setRoomState] = React.useState(room.state);

  React.useEffect(() => {
    if (roomState === "connecting") {
      setToolCalls([]);
      setFollowups([]);
    }
  }, [roomState]);
  const textInputRef = React.useRef<HTMLInputElement>(null);
  const { isDictating, toggleDictation, stopDictation } = useDictation({
    inputRef: textInputRef,
  });

  React.useEffect(() => {
    if (!isOpen && isDictating) {
      stopDictation();
    }
  }, [isOpen, isDictating, stopDictation]);

  const [connectTimedOut, setConnectTimedOut] = React.useState(false);
  const isConnecting = shouldConnect && !isAgentOnline && !connectTimedOut;

  React.useEffect(() => {
    if (!shouldConnect || isAgentOnline) return;
    setConnectTimedOut(false);
    const timeoutId = setTimeout(() => setConnectTimedOut(true), CONNECT_TIMEOUT_MS);
    return () => clearTimeout(timeoutId);
  }, [shouldConnect, isAgentOnline]);

  React.useEffect(() => {
    const updateStatus = () => {
      setIsAgentOnline(room.remoteParticipants.size > 0);
      setRoomState(room.state);
    };

    updateStatus();
    room.on("participantConnected", updateStatus);
    room.on("participantDisconnected", updateStatus);
    room.on("connectionStateChanged", updateStatus);

    return () => {
      room.off("participantConnected", updateStatus);
      room.off("participantDisconnected", updateStatus);
      room.off("connectionStateChanged", updateStatus);
    };
  }, [room]);

  const enableVoiceMode = React.useCallback(async () => {
    try {
      stopDictation();

      // LiveKit cancels a microphone started mid-connection. If the room isn't
      // connected yet, the effect below starts it once it is.
      if (room.state === "connected") {
        await room.localParticipant.setMicrophoneEnabled(true);
      }
      setChatMode("voice");
    } catch (e) {
      console.error("Failed to enable voice mode:", e);
      toast.error("Microphone Access Blocked", {
        description:
          "Microphone access is required for voice mode. Please click the lock/settings icon in the browser address bar, allow microphone access, and try again.",
      });
      setChatMode("text");
    }
  }, [room, stopDictation]);

  const enableTextMode = React.useCallback(async () => {
    try {
      if (room.localParticipant) {
        await room.localParticipant.setMicrophoneEnabled(false);
      }
      setChatMode("text");
    } catch (e) {
      console.error("Error disabling microphone", e);
      setChatMode("text");
    }
  }, [room]);

  // Ensure microphone is enabled when the room is connected and we are in voice mode
  React.useEffect(() => {
    if (
      chatMode === "voice" &&
      roomState === "connected" &&
      room.localParticipant &&
      !room.localParticipant.isMicrophoneEnabled
    ) {
      room.localParticipant.setMicrophoneEnabled(true).catch((e) => {
        console.error("Failed to enable mic on room connection:", e);
        toast.error("Microphone Access Blocked", {
          description:
            "Please click the lock/settings icon in the browser address bar, set 'Microphone' to 'Allow', and reload.",
        });
        setChatMode("text");
      });
    }
  }, [chatMode, roomState, room.localParticipant]);

  // Sync chat mode with backend agent via RPC
  React.useEffect(() => {
    let active = true;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const syncChatMode = async (retries = 5, delay = 500) => {
      if (!active) return;
      const agentParticipant = Array.from(room.remoteParticipants.values())[0];
      if (agentParticipant && room.localParticipant) {
        try {
          await room.localParticipant.performRpc({
            destinationIdentity: agentParticipant.identity,
            method: "set_chat_mode",
            payload: JSON.stringify({ mode: chatMode }),
          });
          console.log(`Successfully sync'd chat mode ${chatMode} to agent`);
        } catch (e) {
          console.warn(
            `RPC sync chat mode failed, sending fallback data packet (retries left: ${retries}):`,
            e,
          );
          try {
            const encoder = new TextEncoder();
            await room.localParticipant.publishData(
              encoder.encode(JSON.stringify({ type: "set_chat_mode", mode: chatMode })),
              { reliable: true, topic: "lk-chat-topic" },
            );
          } catch (pubErr) {
            console.error("Data packet mode sync failed:", pubErr);
          }
          if (retries > 0 && active) {
            timeoutId = setTimeout(() => {
              syncChatMode(retries - 1, delay * 1.5);
            }, delay);
          }
        }
      } else if (retries > 0 && active) {
        // Agent or local participant not yet present, retry shortly
        timeoutId = setTimeout(() => {
          syncChatMode(retries - 1, delay);
        }, delay);
      }
    };

    syncChatMode();

    const handleParticipantConnected = () => {
      syncChatMode();
    };

    room.on("participantConnected", handleParticipantConnected);
    return () => {
      active = false;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      room.off("participantConnected", handleParticipantConnected);
    };
  }, [room, chatMode]);

  // Unify and de-duplicate chatMessages and transcriptions
  React.useEffect(() => {
    setUnifiedMessages((prev) => {
      const msgMap = new Map<string, UnifiedMessage>();
      for (const m of prev) {
        msgMap.set(m.id, m);
      }

      // 1. Process chatMessages (text chat)
      for (const msg of chatMessages) {
        const id = msg.id || `${msg.timestamp}-${msg.message}`;
        const isLocal = msg.from?.isLocal ?? false;

        // In voice mode, we ignore assistant chat messages because they will be covered by transcriptions
        if (chatMode === "voice" && !isLocal) {
          continue;
        }

        const isDuplicate = Array.from(msgMap.values()).some(
          (m) => m.text.trim() === msg.message.trim(),
        );
        if (isDuplicate) {
          continue;
        }

        msgMap.set(id, {
          id,
          sender: isLocal ? "user" : "assistant",
          text: msg.message,
          timestamp: msg.timestamp,
        });
      }

      // 2. Process transcriptions (voice chat)
      for (const trans of transcriptions) {
        const segmentId =
          trans.streamInfo?.attributes?.["lk.segment_id"] ||
          trans.streamInfo?.id ||
          Math.random().toString();
        const isLocal =
          trans.participantInfo?.identity === room.localParticipant?.identity;

        if (!trans.text.trim()) {
          continue;
        }

        const isDuplicate = Array.from(msgMap.values()).some(
          (m) => m.id !== segmentId && m.text.trim() === trans.text.trim(),
        );
        if (isDuplicate) {
          const dup = Array.from(msgMap.values()).find(
            (m) => m.id !== segmentId && m.text.trim() === trans.text.trim(),
          );
          if (dup) {
            msgMap.delete(dup.id);
          }
        }

        msgMap.set(segmentId, {
          id: segmentId,
          sender: isLocal ? "user" : "assistant",
          text: trans.text,
          timestamp: msgMap.get(segmentId)?.timestamp || Date.now(),
        });
      }

      return Array.from(msgMap.values()).sort((a, b) => a.timestamp - b.timestamp);
    });
  }, [chatMessages, transcriptions, room.localParticipant?.identity, chatMode]);

  const timeline = React.useMemo(() => {
    const items: TimelineItem[] = [];
    for (const msg of unifiedMessages) {
      items.push({ type: "message", data: msg });
    }
    for (const tc of toolCalls) {
      items.push({ type: "tool_call", data: tc });
    }
    return items.sort((a, b) => {
      const timeA = a.type === "message" ? a.data.timestamp : a.data.timestamp;
      const timeB = b.type === "message" ? b.data.timestamp : b.data.timestamp;
      return timeA - timeB;
    });
  }, [unifiedMessages, toolCalls]);

  // Scroll to bottom on new messages
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on changes
  React.useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [timeline, state]);

  const handleSuggestedQuestionClick = React.useCallback(
    async (question: string) => {
      stopDictation();
      setFollowups([]);
      if (isAgentOnline && send) {
        if (isSending || isConnecting) return;
        await send(question);
      } else {
        const now = Date.now();
        const userMsg: UnifiedMessage = {
          id: `user-${now}`,
          sender: "user",
          text: question,
          timestamp: now,
        };
        const assistantMsg: UnifiedMessage = {
          id: `assistant-${now + 1}`,
          sender: "assistant",
          text: "The real-time conversational agent daemon is currently on standby. Alexander specializes in multi-agent architectures, streaming voice pipelines, and MLOps platforms. You can reach out directly via the [Contact Form](#contact) or email [mcintalmo@gmail.com](mailto:mcintalmo@gmail.com) to discuss your project.",
          timestamp: now + 1,
        };
        setUnifiedMessages((prev) => [...prev, userMsg, assistantMsg]);
      }
    },
    [send, isSending, isConnecting, isAgentOnline, stopDictation],
  );

  // Handle manual text sending
  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    stopDictation();
    const inputEl = textInputRef.current;
    if (inputEl?.value.trim()) {
      const text = inputEl.value.trim();
      inputEl.value = "";
      setFollowups([]);
      if (isAgentOnline && send) {
        await send(text);
      } else {
        const now = Date.now();
        const userMsg: UnifiedMessage = {
          id: `user-${now}`,
          sender: "user",
          text,
          timestamp: now,
        };
        const assistantMsg: UnifiedMessage = {
          id: `assistant-${now + 1}`,
          sender: "assistant",
          text: "The real-time conversational agent daemon is currently on standby. Alexander is available for AI engineering and consulting contracts. Reach out directly at [mcintalmo@gmail.com](mailto:mcintalmo@gmail.com) or submit a message below.",
          timestamp: now + 1,
        };
        setUnifiedMessages((prev) => [...prev, userMsg, assistantMsg]);
      }
      inputEl.focus();
    }
  };

  React.useEffect(() => {
    if (isOpen && pendingMessage) {
      if (isAgentOnline && send) {
        send(pendingMessage).catch(console.error);
        setPendingMessage(null);
      } else if (!isConnecting && !isAgentOnline) {
        const now = Date.now();
        const assistantMsg: UnifiedMessage = {
          id: `assistant-${now + 1}`,
          sender: "assistant",
          text: "The real-time conversational agent daemon is currently on standby. Alexander specializes in multi-agent architectures, streaming voice AI, and MLOps. To discuss your project or request a proposal, reach out at [mcintalmo@gmail.com](mailto:mcintalmo@gmail.com) or scroll to the [Contact Section](#contact).",
          timestamp: now + 1,
        };
        setUnifiedMessages((prev) => [...prev, assistantMsg]);
        setPendingMessage(null);
      }
    }
  }, [isOpen, pendingMessage, isAgentOnline, isConnecting, send]);

  const openChat = React.useCallback(() => {
    setIsOpen(true);
    onStartInteraction?.();
  }, [onStartInteraction]);

  React.useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get("open-chat") === "true" || urlParams.get("expand") === "true") {
      openChat();
      if (urlParams.get("expand") === "true") setIsExpanded(true);
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    return subscribeToHeroPrompts((request) => {
      openChat();

      if ("mode" in request) {
        enableVoiceMode();
      } else {
        enableTextMode();
        setPendingMessage(request.message);
        // Show the message right away; it is sent once the agent is online
        const now = Date.now();
        setUnifiedMessages((prev) => [
          ...prev,
          { id: `user-${now}`, sender: "user", text: request.message, timestamp: now },
        ]);
      }
    });
  }, [enableVoiceMode, enableTextMode, openChat]);

  React.useEffect(() => {
    if (isOpen) document.body.classList.add("chat-open");
    else document.body.classList.remove("chat-open");
    if (isExpanded) document.body.classList.add("chat-expanded");
    else document.body.classList.remove("chat-expanded");

    return () => {
      document.body.classList.remove("chat-open");
      document.body.classList.remove("chat-expanded");
    };
  }, [isOpen, isExpanded]);

  const showFab = !isOpen;

  return (
    <>
      <div
        ref={sidebarRef}
        className={`transition-all duration-500 ease-in-out bg-background shrink-0 fixed top-0 right-0 h-[100dvh] z-[70] md:z-40 border-l border-border ${
          isOpen
            ? isExpanded
              ? "w-full !z-[80] md:!z-[60] translate-x-0 opacity-100 pointer-events-auto"
              : "w-full md:w-[400px] opacity-100 translate-x-0 pointer-events-auto"
            : "w-full md:w-[400px] opacity-0 translate-x-full pointer-events-none"
        }`}
      >
        <div
          className={`h-full flex flex-col shadow-2xl glass-panel w-full ${isExpanded ? "md:w-full" : "md:w-[400px]"}`}
        >
          <div className="p-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] sm:p-4 md:pt-[4.5rem] border-b flex justify-between items-center z-10 bg-background/95 backdrop-blur">
            <h2 className="font-semibold flex items-center gap-2 font-sans text-base sm:text-lg min-w-0">
              <Bot className="h-5 w-5 sm:h-6 sm:w-6 text-accent-cyan animate-pulse shrink-0" />
              <span className="truncate">Alexander's AI Agent</span>
              <span
                id="agent-status"
                className={`text-xs ml-1 sm:ml-2 shrink-0 ${
                  isAgentOnline
                    ? "text-green-500 font-medium"
                    : isConnecting
                      ? "text-yellow-500 font-medium animate-pulse"
                      : "text-muted-foreground"
                }`}
              >
                {isAgentOnline
                  ? "(Online)"
                  : isConnecting
                    ? "(Connecting...)"
                    : "(Offline)"}
              </span>
              {state === "speaking" && (
                <AudioLines className="h-4 w-4 text-green-500 animate-pulse ml-1 shrink-0" />
              )}
            </h2>
            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              <Button
                variant="ghost"
                size="icon"
                className="hidden md:inline-flex h-9 w-9"
                onClick={() => setIsExpanded(!isExpanded)}
                title={isExpanded ? "Collapse" : "Expand"}
                aria-label={
                  isExpanded ? "Collapse sidebar" : "Expand sidebar to full screen"
                }
              >
                {isExpanded ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </Button>
              <Button
                id="chat-close-btn"
                variant="ghost"
                size="icon"
                className="h-12 w-12 sm:h-9 sm:w-9"
                onClick={() => setIsOpen(false)}
                title="Close"
                aria-label="Close chat panel"
              >
                <X className="h-5 w-5" />
              </Button>
            </div>
          </div>

          <div className="flex-1 flex flex-col min-h-0">
            <div className="flex-grow overflow-y-auto overscroll-y-contain p-4">
              <div className="flex flex-col justify-end min-h-full space-y-4">
                {unifiedMessages.length === 0 && (
                  <div className="flex flex-col items-center justify-center text-center p-4 space-y-6 my-auto">
                    <div className="p-4 rounded-full bg-accent-indigo/10 border border-accent-indigo/20 text-accent-indigo">
                      <Bot className="h-8 w-8 text-accent-cyan" />
                    </div>
                    <div className="space-y-2 max-w-sm">
                      <h3 className="text-base font-semibold font-sans text-foreground">
                        Ask Alexander's AI Assistant
                      </h3>
                      <p className="text-xs text-muted-foreground leading-relaxed font-sans">
                        I can tell you about Alexander's professional experience,
                        educational background, or skills. Try selecting one of the
                        questions below or typing your own.
                      </p>
                    </div>
                  </div>
                )}
                {timeline.map((item) => {
                  if (item.type === "message") {
                    const msg = item.data;
                    const isUser = msg.sender === "user";
                    return (
                      <div
                        key={msg.id}
                        className={`lk-chat-entry flex w-full ${isUser ? "justify-end" : "justify-start"}`}
                        data-lk-message-origin={isUser ? "local" : "remote"}
                      >
                        <div
                          className={`lk-message-body rounded-2xl px-4 py-2.5 max-w-[85%] text-sm shadow-sm border ${
                            isUser
                              ? "bg-gradient-to-r from-accent-indigo to-primary text-white rounded-br-none border-primary/20"
                              : "bg-card text-foreground rounded-bl-none border-border/30"
                          }`}
                        >
                          <div
                            className="[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:mb-1 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_a]:underline"
                            // biome-ignore lint/security/noDangerouslySetInnerHtml: mdToHtml is strictly sanitized via rehype-sanitize
                            dangerouslySetInnerHTML={{ __html: mdToHtml(msg.text) }}
                          />
                        </div>
                      </div>
                    );
                  }
                  const call = item.data;
                  const isRunning = call.status === "running";
                  const isFailed = call.status === "failed";
                  return (
                    <div
                      key={call.callId}
                      className="flex w-full justify-start lk-chat-entry"
                      data-lk-message-origin="system"
                    >
                      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-muted/30 border border-border/10 text-xs text-muted-foreground font-sans max-w-[85%] select-none">
                        {isRunning ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-cyan shrink-0" />
                        ) : isFailed ? (
                          <AlertCircle className="h-3.5 w-3.5 text-destructive shrink-0" />
                        ) : (
                          <Check className="h-3.5 w-3.5 text-green-500 shrink-0" />
                        )}
                        <span>{formatToolCall(call.toolName, call.arguments)}</span>
                      </div>
                    </div>
                  );
                })}
                {!hasUserMessages &&
                  recommendedQuestions &&
                  recommendedQuestions.length > 0 && (
                    <div className="w-full space-y-2 pt-2">
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground/80 font-medium text-left px-1 font-sans">
                        Suggested Questions
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {recommendedQuestions.map((q) => (
                          <button
                            key={q.prompt}
                            type="button"
                            onClick={() => handleSuggestedQuestionClick(q.prompt)}
                            disabled={isSending || isConnecting}
                            className="w-full text-left p-3 text-xs rounded-xl border border-border/40 bg-card/50 hover:bg-accent-indigo/5 hover:border-accent-indigo/20 transition-all duration-200 text-foreground/80 hover:text-foreground font-medium flex items-center justify-between group cursor-pointer shadow-xs disabled:opacity-50 disabled:pointer-events-none font-sans"
                          >
                            <span className="truncate">{q.title}</span>
                            <span className="text-muted-foreground group-hover:text-accent-indigo transition-colors duration-200 shrink-0 ml-1 text-[10px]">
                              →
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                {hasUserMessages && followups && followups.length > 0 && (
                  <div className="w-full space-y-2 pt-2">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground/80 font-medium text-left px-1 font-sans">
                      Suggested Follow-ups
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {followups.map((q) => (
                        <button
                          key={q.prompt}
                          type="button"
                          onClick={() => handleSuggestedQuestionClick(q.prompt)}
                          disabled={isSending || isConnecting || !isAgentOnline}
                          className="px-3 py-1.5 text-[11px] rounded-full border border-border/40 bg-card/60 hover:bg-accent-indigo/5 hover:border-accent-indigo/20 transition-all duration-200 text-foreground/80 hover:text-foreground font-medium cursor-pointer shadow-xs active:scale-95 disabled:opacity-50 disabled:pointer-events-none font-sans"
                        >
                          {q.title}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {state === "thinking" && (
                  <div className="flex justify-start">
                    <div className="bg-card text-muted-foreground rounded-2xl px-4 py-2.5 max-w-[85%] text-sm rounded-bl-none flex items-center gap-1.5 shadow-sm border border-border/30">
                      <span className="w-1.5 h-1.5 bg-accent-cyan rounded-full animate-pulse duration-1000"></span>
                      <span className="w-1.5 h-1.5 bg-accent-cyan rounded-full animate-pulse duration-1000 delay-150"></span>
                      <span className="w-1.5 h-1.5 bg-accent-cyan rounded-full animate-pulse duration-1000 delay-300"></span>
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>

            {chatMode === "text" && (
              <form
                onSubmit={handleSend}
                className="p-3 sm:p-4 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] border-t bg-background flex gap-2 items-center"
              >
                {/* Bottom Toggle in Text Mode */}
                <div className="relative flex bg-muted/60 p-0.5 rounded-full border border-border/10 w-22 h-9 items-center cursor-pointer select-none shrink-0">
                  <div className="absolute top-0.5 bottom-0.5 w-[calc(50%-2px)] bg-background rounded-full shadow-sm border border-border/10 transition-all duration-300 ease-out left-0.5" />
                  <button
                    type="button"
                    onClick={enableTextMode}
                    className="flex-1 flex justify-center items-center h-full relative z-10 transition-colors duration-300 rounded-full focus:outline-hidden text-foreground"
                    title="Text Chat"
                  >
                    <MessageSquareText className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={enableVoiceMode}
                    className="flex-1 flex justify-center items-center h-full relative z-10 transition-colors duration-300 rounded-full focus:outline-hidden text-muted-foreground hover:text-foreground"
                    title="Voice Chat"
                  >
                    <AudioLines className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Input Field wrapper for Dictation */}
                <div className="relative flex-1 min-w-0 flex items-center">
                  <input
                    id="chat-message-input"
                    name="message"
                    ref={textInputRef}
                    type="text"
                    placeholder={
                      isConnecting
                        ? "Connecting to agent..."
                        : !isAgentOnline
                          ? "Agent standby. Send a message..."
                          : "Type a message..."
                    }
                    disabled={isSending || isConnecting}
                    className="lk-chat-form-input w-full pr-10 rounded-md border border-input bg-background px-3 py-2 h-12 sm:h-9 text-base sm:text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                    onInput={(ev) => ev.stopPropagation()}
                    onKeyDown={(ev) => ev.stopPropagation()}
                    onKeyUp={(ev) => ev.stopPropagation()}
                  />
                  <button
                    type="button"
                    onClick={toggleDictation}
                    disabled={isSending || isConnecting}
                    className={`absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 sm:w-8 sm:h-8 flex items-center justify-center rounded-full hover:bg-muted transition-colors ${
                      isDictating
                        ? "text-red-500 animate-pulse bg-red-500/10"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    title={isDictating ? "Stop Dictation" : "Dictate text"}
                  >
                    <Mic className="h-4 w-4" />
                  </button>
                </div>

                <Button
                  type="submit"
                  className="shrink-0 px-3.5 sm:px-4 h-12 sm:h-9 min-h-[48px] sm:min-h-0 text-base sm:text-sm"
                  disabled={isSending || isConnecting}
                >
                  {isConnecting ? "Connecting" : "Send"}
                </Button>
              </form>
            )}

            {chatMode === "voice" && roomState !== "disconnected" && (
              <VoicePanelInner
                state={state}
                audioTrack={audioTrack}
                chatMode={chatMode}
                enableTextMode={enableTextMode}
                enableVoiceMode={enableVoiceMode}
              />
            )}
          </div>
        </div>
      </div>

      {showFab && (
        <Button
          id="chat-fab"
          onClick={openChat}
          className="fixed bottom-5 right-5 md:bottom-6 md:right-6 h-14 w-14 rounded-full shadow-2xl z-40 md:z-50 flex items-center justify-center p-0 hover:scale-105 active:scale-95 transition-transform bg-gradient-to-r from-accent-indigo to-accent-cyan text-white touch-manipulation cursor-pointer"
          aria-label="Open AI chat panel"
        >
          <Bot className="h-6 w-6" />
        </Button>
      )}
    </>
  );
}
