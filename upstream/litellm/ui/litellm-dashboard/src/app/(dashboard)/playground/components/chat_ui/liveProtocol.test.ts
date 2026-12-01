import { describe, expect, it } from "vitest";
import { delegationAnswer, liveUrl, muteEvent, readLiveEvent, sessionStart } from "./liveProtocol";

const read = (event: unknown) => readLiveEvent(JSON.stringify(event));

describe("liveUrl", () => {
  it.each([
    ["https://proxy.example.com", "wss://proxy.example.com/v1/live/sessions?model=voice%2Fone"],
    ["http://localhost:4000/", "ws://localhost:4000/v1/live/sessions?model=voice%2Fone"],
    ["https://proxy.example.com/root", "wss://proxy.example.com/root/v1/live/sessions?model=voice%2Fone"],
  ])("turns %s into the session address", (base, url) => {
    expect(liveUrl(base, "voice/one")).toBe(url);
  });
});

describe("client events", () => {
  it("starts with the public model, the voice and client delegation", () => {
    const { type, session } = JSON.parse(sessionStart("voice-one", "juni"));
    expect(type).toBe("session.start");
    expect(session).toMatchObject({
      model: "voice-one",
      audio: { output: { voice: "juni" } },
      delegation: { type: "client" },
    });
    expect(Object.keys(session).sort()).toEqual(["audio", "delegation", "instructions", "model"]);
  });

  it("answers a delegation by its ID", () => {
    expect(JSON.parse(delegationAnswer("item_1"))).toMatchObject({
      type: "session.commentary.append",
      delegation_id: "item_1",
    });
  });

  it("mutes and unmutes", () => {
    expect(JSON.parse(muteEvent(true))).toEqual({ type: "session.input_audio.mute" });
    expect(JSON.parse(muteEvent(false))).toEqual({ type: "session.input_audio.unmute" });
  });
});

describe("readLiveEvent", () => {
  it.each([
    [{ type: "session.started" }, { kind: "started" }],
    [
      { type: "session.output_audio.delta", delta: "AAA=" },
      { kind: "audio", data: "AAA=" },
    ],
    [
      { type: "session.input_transcript.delta", delta: "Hi" },
      { kind: "text", role: "user", delta: "Hi" },
    ],
    [
      { type: "session.output_transcript.delta", delta: "Yo" },
      { kind: "text", role: "assistant", delta: "Yo" },
    ],
    [
      { type: "session.delegation.created", delegation: { id: "d" } },
      { kind: "delegation", id: "d" },
    ],
    [
      { type: "session.closed", reason: "expired", usage: { seconds: 12 } },
      { kind: "closed", seconds: 12, reason: "expired" },
    ],
    [{ type: "session.closed" }, { kind: "closed", seconds: null, reason: null }],
    [
      { type: "error", error: { message: "no" } },
      { kind: "error", message: "no" },
    ],
    [{ type: "error" }, { kind: "error", message: "Unknown error" }],
    [{ type: "session.usage.updated" }, null],
    [{ type: "session.delegation.created" }, null],
    ["text", null],
    [null, null],
  ])("reads %j", (event, update) => {
    expect(read(event)).toEqual(update);
  });

  it("ignores frames that are not JSON text", () => {
    expect(readLiveEvent("{")).toBeNull();
    expect(readLiveEvent(new ArrayBuffer(2))).toBeNull();
  });
});
