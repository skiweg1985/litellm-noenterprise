import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LivePlayground from "./LivePlayground";
import { encodePcm16, silence } from "./realtimeAudio";

vi.mock("@/components/networking", () => ({ getGatewayBaseUrl: () => "https://gateway.example.com" }));

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;

  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { reason: string }) => void) | null = null;

  constructor(
    public url: string,
    public protocols: string[],
  ) {
    FakeSocket.instances.push(this);
  }

  send(frame: string) {
    this.sent.push(JSON.parse(frame));
  }

  close(reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ reason });
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

type Processor = {
  onaudioprocess: ((event: unknown) => void) | null;
  connect: () => void;
  disconnect: () => void;
};

const processors: Processor[] = [];
const played: number[] = [];
const stopTrack = vi.fn();
const getUserMedia = vi.fn();

class FakeAudioContext {
  currentTime = 0;
  sampleRate = 24000;
  destination = {};
  close = vi.fn();
  createBuffer = (_channels: number, length: number) => {
    played.push(length);
    return { getChannelData: () => new Float32Array(length), duration: 0 };
  };
  createBufferSource = () => ({ connect: vi.fn(), start: vi.fn(), buffer: null });
  createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  createScriptProcessor = () => {
    const processor: Processor = { onaudioprocess: null, connect: vi.fn(), disconnect: vi.fn() };
    processors.push(processor);
    return processor;
  };
}

const socket = () => FakeSocket.instances[FakeSocket.instances.length - 1];

const speak = (samples: Float32Array) =>
  act(async () => processors.at(-1)?.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } }));

const emit = (event: Record<string, unknown>) => act(async () => socket().emit(event));

const sentTypes = () => socket().sent.map((event) => event.type);

const connect = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Connect" }));
  await act(async () => socket().open());
};

const start = async (user: ReturnType<typeof userEvent.setup>) => {
  await connect(user);
  await emit({ type: "session.started" });
};

const page = () => <LivePlayground accessToken="sk-live" selectedModel="voice-one" />;

beforeEach(() => {
  FakeSocket.instances = [];
  processors.length = 0;
  played.length = 0;
  stopTrack.mockReset();
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LivePlayground", () => {
  it("dials the GPT-Live path with the key as a protocol and starts the session", async () => {
    const user = userEvent.setup();
    render(page());

    await connect(user);

    expect(socket().url).toBe("wss://gateway.example.com/v1/live/sessions?model=voice-one");
    expect(socket().protocols).toEqual(["realtime", "openai-insecure-api-key.sk-live"]);
    expect(socket().sent).toHaveLength(1);
    expect(socket().sent[0]).toMatchObject({
      type: "session.start",
      session: { model: "voice-one", audio: { output: { voice: "marin" } } },
    });
  });

  it("sends microphone audio only after the session has started", async () => {
    const user = userEvent.setup();
    render(page());

    await connect(user);
    expect(processors).toHaveLength(0);
    await emit({ type: "session.started" });
    const samples = new Float32Array(240).fill(0.5);
    await speak(samples);

    expect(socket().sent.at(-1)).toEqual({ type: "session.input_audio.append", audio: encodePcm16(samples) });
    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  it("keeps the stream running with silence while muted", async () => {
    const user = userEvent.setup();
    render(page());

    await start(user);
    await user.click(screen.getByRole("button", { name: "Mute" }));
    await speak(new Float32Array(240).fill(0.5));
    expect(socket().sent.at(-1)).toEqual({ type: "session.input_audio.append", audio: silence(10) });
    await user.click(screen.getByRole("button", { name: "Unmute" }));

    expect(sentTypes()).toEqual([
      "session.start",
      "session.input_audio.mute",
      "session.input_audio.append",
      "session.input_audio.unmute",
    ]);
  });

  it("joins transcript deltas per speaker and plays the audio", async () => {
    const user = userEvent.setup();
    render(page());

    await start(user);
    await emit({ type: "session.input_transcript.delta", delta: "Good " });
    await emit({ type: "session.input_transcript.delta", delta: "morning" });
    await emit({ type: "session.output_transcript.delta", delta: "Hel" });
    await emit({ type: "session.output_transcript.delta", delta: "lo" });
    await emit({ type: "session.output_audio.delta", delta: silence(10) });

    expect(screen.getByText("Good morning")).toBeInTheDocument();
    expect(screen.getByText("Hello")).toBeInTheDocument();
    expect(played).toEqual([240]);
  });

  it("answers a delegation so the conversation does not wait for tools", async () => {
    const user = userEvent.setup();
    render(page());

    await start(user);
    await emit({ type: "session.delegation.created", delegation: { id: "item_1", target: "client" } });

    expect(socket().sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "item_1" });
  });

  it("closes through the protocol, reports the duration and frees the microphone", async () => {
    const user = userEvent.setup();
    render(page());

    await start(user);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(socket().sent.at(-1)).toEqual({ type: "session.close" });
    expect(stopTrack).toHaveBeenCalled();
    await emit({ type: "session.closed", reason: "close_requested", usage: { seconds: 12.4 } });

    expect(screen.getByText("Session ended after 12 seconds")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  it("shows why the proxy ended the session", async () => {
    const user = userEvent.setup();
    render(page());

    await connect(user);
    await emit({ type: "error", error: { message: "voice-one is not an Azure GPT-Live model." } });
    await act(async () => socket().close("voice-one is not an Azure GPT-Live model."));

    expect(screen.getByText("Error: voice-one is not an Azure GPT-Live model.")).toBeInTheDocument();
    expect(screen.getByText("Disconnected: voice-one is not an Azure GPT-Live model.")).toBeInTheDocument();
    expect(stopTrack).toHaveBeenCalled();
  });

  it("says so when the connection was refused without a reason", async () => {
    const user = userEvent.setup();
    render(page());

    await user.click(screen.getByRole("button", { name: "Connect" }));
    await act(async () => socket().close());

    expect(screen.getByText("The proxy refused the connection")).toBeInTheDocument();
  });

  it("explains a page without microphone access and does not dial", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    const user = userEvent.setup();
    render(page());

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(FakeSocket.instances).toHaveLength(0);
    expect(screen.getByText(/only on HTTPS pages and on localhost/)).toBeInTheDocument();
  });

  it("does not dial when the microphone is refused", async () => {
    getUserMedia.mockRejectedValue(new Error("Permission denied"));
    const user = userEvent.setup();
    render(page());

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByText("Microphone error: Permission denied")).toBeInTheDocument();
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("needs a model", async () => {
    const user = userEvent.setup();
    render(<LivePlayground accessToken="sk-live" selectedModel="" />);

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(screen.getByText("Please select a model first")).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("ends the session and frees the microphone when the page goes away", async () => {
    const user = userEvent.setup();
    const { unmount } = render(page());

    await start(user);
    const open = socket();
    unmount();

    expect(open.readyState).toBe(3);
    expect(stopTrack).toHaveBeenCalled();
  });
});
