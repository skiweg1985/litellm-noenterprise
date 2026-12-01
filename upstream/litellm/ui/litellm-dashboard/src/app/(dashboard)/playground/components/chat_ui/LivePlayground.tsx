"use client";

import { useTerminology } from "@/contexts/TerminologyContext";
import { CircleX, Mic, MicOff, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getGatewayBaseUrl } from "@/components/networking";
import {
  DEFAULT_LIVE_VOICE,
  audioAppend,
  delegationAnswer,
  liveUrl,
  muteEvent,
  readLiveEvent,
  sessionClose,
  sessionStart,
  type LiveUpdate,
} from "./liveProtocol";
import {
  captureMicrophone,
  createPlayer,
  microphoneAvailable,
  silence,
  type Microphone,
  type Player,
} from "./realtimeAudio";
import { GPT_LIVE_VOICES } from "./realtimeVoices";

type Entry = Readonly<{ role: "user" | "assistant" | "status"; content: string }>;

type Phase = "idle" | "connecting" | "connected" | "closing";

type Session = {
  socket: WebSocket | null;
  player: Player;
  stream: MediaStream | null;
  microphone: Microphone | null;
  muted: boolean;
  started: boolean;
};

const CLOSE_TIMEOUT_MILLISECONDS = 5000;

const PHASE_LABEL: Readonly<Record<Phase, string>> = {
  idle: "Disconnected",
  connecting: "Connecting...",
  connected: "Connected",
  closing: "Disconnecting...",
};

const release = (session: Session) => {
  if (session.microphone) session.microphone.stop();
  else session.stream?.getTracks().forEach((track) => track.stop());
  session.microphone = null;
  session.stream = null;
  session.player.close();
};

const withDelta = (entries: readonly Entry[], role: "user" | "assistant", delta: string): readonly Entry[] => {
  const last = entries.at(-1);
  if (last?.role !== role) return [...entries, { role, content: delta }];
  return [...entries.slice(0, -1), { role, content: last.content + delta }];
};

const closedMessage = (update: Extract<LiveUpdate, { kind: "closed" }>): string => {
  const duration = update.seconds === null ? "" : ` after ${Math.round(update.seconds)} seconds`;
  const reason = update.reason && update.reason !== "close_requested" ? ` (${update.reason})` : "";
  return `Session ended${duration}${reason}`;
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export default function LivePlayground({
  accessToken,
  selectedModel,
  customProxyBaseUrl,
}: {
  accessToken: string;
  selectedModel: string;
  customProxyBaseUrl?: string;
}) {
  const term = useTerminology();
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [muted, setMuted] = useState(false);
  const [voice, setVoice] = useState(DEFAULT_LIVE_VOICE);
  const sessionRef = useRef<Session | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entries]);

  useEffect(
    () => () => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session) return;
      release(session);
      session.socket?.close();
    },
    [],
  );

  const addStatus = (content: string) => setEntries((current) => [...current, { role: "status", content }]);

  const send = (session: Session, frame: string) => {
    if (session.socket?.readyState === WebSocket.OPEN) session.socket.send(frame);
  };

  const start = (session: Session) => {
    if (!session.stream || session.started) return;
    session.started = true;
    session.microphone = captureMicrophone(session.stream, (audio, milliseconds) =>
      send(session, audioAppend(session.muted ? silence(milliseconds) : audio)),
    );
    setPhase("connected");
    addStatus("Connected. Speak into your microphone.");
  };

  const apply = (session: Session, update: LiveUpdate) => {
    switch (update.kind) {
      case "started":
        return start(session);
      case "audio":
        return session.player.play(update.data);
      case "text":
        return setEntries((current) => withDelta(current, update.role, update.delta));
      case "delegation":
        return send(session, delegationAnswer(update.id));
      case "closed":
        addStatus(closedMessage(update));
        return session.socket?.close();
      case "error":
        return addStatus(`Error: ${update.message}`);
    }
  };

  const finish = (session: Session) => {
    if (sessionRef.current !== session) return;
    sessionRef.current = null;
    release(session);
    setPhase("idle");
    setMuted(false);
  };

  const open = (session: Session) => {
    const socket = new WebSocket(liveUrl(customProxyBaseUrl || getGatewayBaseUrl(), selectedModel), [
      "realtime",
      `openai-insecure-api-key.${accessToken}`,
    ]);
    session.socket = socket;
    socket.onopen = () => send(session, sessionStart(selectedModel, voice));
    socket.onmessage = (event: MessageEvent) => {
      const update = sessionRef.current === session ? readLiveEvent(event.data) : null;
      if (update) apply(session, update);
    };
    socket.onclose = (event: CloseEvent) => {
      if (sessionRef.current !== session) return;
      if (!session.started && !event.reason) addStatus("The proxy refused the connection");
      else addStatus(event.reason ? `Disconnected: ${event.reason}` : "Disconnected");
      finish(session);
    };
  };

  const connect = async () => {
    if (sessionRef.current) return;
    if (!selectedModel) return addStatus("Please select a model first");
    if (!microphoneAvailable()) {
      return addStatus("The browser allows microphone access only on HTTPS pages and on localhost");
    }
    const session: Session = {
      socket: null,
      player: createPlayer(),
      stream: null,
      microphone: null,
      muted: false,
      started: false,
    };
    sessionRef.current = session;
    setPhase("connecting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      if (sessionRef.current !== session) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      session.stream = stream;
    } catch (error) {
      addStatus(`Microphone error: ${errorText(error)}`);
      return finish(session);
    }
    try {
      open(session);
    } catch (error) {
      addStatus(`Connection failed: ${errorText(error)}`);
      finish(session);
    }
  };

  const disconnect = () => {
    const session = sessionRef.current;
    if (!session) return;
    if (!session.started) {
      session.socket?.close();
      return finish(session);
    }
    release(session);
    setPhase("closing");
    send(session, sessionClose());
    setTimeout(() => session.socket?.close(), CLOSE_TIMEOUT_MILLISECONDS);
  };

  const toggleMute = () => {
    const session = sessionRef.current;
    if (!session) return;
    session.muted = !session.muted;
    setMuted(session.muted);
    send(session, muteEvent(session.muted));
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border bg-muted px-4 py-3">
        <div className="flex items-center gap-3">
          <Volume2 className="size-5 text-info" />
          <span className="font-semibold text-foreground">Live Voice Chat</span>
          <span className={`inline-block h-2 w-2 rounded-full ${phase === "connected" ? "bg-success" : "bg-border"}`} />
          <span className="text-xs text-muted-foreground">{PHASE_LABEL[phase]}</span>
        </div>
        <div className="flex items-center gap-2">
          <Select value={voice} onValueChange={(next) => setVoice(next ?? voice)} disabled={phase !== "idle"}>
            <SelectTrigger size="sm" className="w-[220px]" aria-label="Voice">
              <SelectValue>{GPT_LIVE_VOICES.find((option) => option.value === voice)?.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {GPT_LIVE_VOICES.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {phase === "idle" ? (
            <Button onClick={() => void connect()} size="sm">
              Connect
            </Button>
          ) : (
            <Button variant="destructive" onClick={disconnect} disabled={phase === "closing"} size="sm">
              <CircleX />
              Disconnect
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {entries.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
            <Volume2 className="size-12" />
            <p className="max-w-md text-center text-sm">
              Click <b>Connect</b> and speak. {term("The AI listens and talks at the same time.")}
            </p>
          </div>
        )}
        {entries.map((entry, index) =>
          entry.role === "status" ? (
            <div key={index} className="text-center text-xs text-muted-foreground italic">
              {entry.content}
            </div>
          ) : (
            <div key={index} className={`flex ${entry.role === "user" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[75%] rounded-2xl px-4 py-2.5 ${
                  entry.role === "user"
                    ? "rounded-br-md bg-info text-info-foreground"
                    : "rounded-bl-md bg-muted text-foreground"
                }`}
              >
                <div className="mb-0.5 text-xs font-medium opacity-70">
                  {entry.role === "user" ? "You" : term("AI")}
                </div>
                <div className="text-sm whitespace-pre-wrap">{entry.content}</div>
              </div>
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>

      {phase === "connected" && (
        <div className="flex justify-center border-t border-border bg-card p-3">
          <Button variant={muted ? "destructive" : "outline"} onClick={toggleMute} aria-pressed={muted}>
            {muted ? <MicOff /> : <Mic />}
            {muted ? "Unmute" : "Mute"}
          </Button>
        </div>
      )}
    </div>
  );
}
