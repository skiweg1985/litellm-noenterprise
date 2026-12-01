import { GPT_LIVE_VOICES } from "./realtimeVoices";

export const DEFAULT_LIVE_VOICE = GPT_LIVE_VOICES[0].value;

const INSTRUCTIONS =
  "You are a friendly voice assistant. Answer briefly in the language of the user. " +
  "No background tools are available, so answer from your own knowledge.";

const NO_TOOLS = "No background tools are available here. Answer from your own knowledge.";

export type LiveUpdate =
  | Readonly<{ kind: "started" }>
  | Readonly<{ kind: "audio"; data: string }>
  | Readonly<{ kind: "text"; role: "user" | "assistant"; delta: string }>
  | Readonly<{ kind: "delegation"; id: string }>
  | Readonly<{ kind: "closed"; seconds: number | null; reason: string | null }>
  | Readonly<{ kind: "error"; message: string }>;

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export const liveUrl = (baseUrl: string, model: string): string =>
  `${baseUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/v1/live/sessions?model=${encodeURIComponent(model)}`;

export const sessionStart = (model: string, voice: string): string =>
  JSON.stringify({
    type: "session.start",
    session: {
      model,
      instructions: INSTRUCTIONS,
      audio: { output: { voice } },
      delegation: { type: "client" },
    },
  });

export const audioAppend = (audio: string): string => JSON.stringify({ type: "session.input_audio.append", audio });

export const muteEvent = (muted: boolean): string =>
  JSON.stringify({ type: muted ? "session.input_audio.mute" : "session.input_audio.unmute" });

export const sessionClose = (): string => JSON.stringify({ type: "session.close" });

export const delegationAnswer = (id: string): string =>
  JSON.stringify({ type: "session.commentary.append", delegation_id: id, content: NO_TOOLS });

export const readLiveEvent = (raw: unknown): LiveUpdate | null => {
  let event: Readonly<Record<string, unknown>>;
  try {
    event = record(JSON.parse(text(raw)));
  } catch {
    return null;
  }
  switch (event.type) {
    case "session.started":
      return { kind: "started" };
    case "session.output_audio.delta":
      return { kind: "audio", data: text(event.delta) };
    case "session.input_transcript.delta":
      return { kind: "text", role: "user", delta: text(event.delta) };
    case "session.output_transcript.delta":
      return { kind: "text", role: "assistant", delta: text(event.delta) };
    case "session.delegation.created": {
      const id = text(record(event.delegation).id);
      return id ? { kind: "delegation", id } : null;
    }
    case "session.closed": {
      const seconds = record(event.usage).seconds;
      return {
        kind: "closed",
        seconds: typeof seconds === "number" ? seconds : null,
        reason: text(event.reason) || null,
      };
    }
    case "error":
      return { kind: "error", message: text(record(event.error).message) || "Unknown error" };
    default:
      return null;
  }
};
