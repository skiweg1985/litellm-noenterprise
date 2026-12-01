import { describe, expect, it } from "vitest";
import { decodePcm16, encodePcm16, resample, silence } from "./realtimeAudio";

describe("resample", () => {
  it("halves 48 kHz to 24 kHz and keeps the signal", () => {
    const input = Float32Array.from({ length: 480 }, (_, index) => index / 480);
    const output = resample(input, 48000, 24000);
    expect(output).toHaveLength(240);
    expect(output[120]).toBeCloseTo(0.5, 2);
  });

  it("raises 16 kHz to 24 kHz without reading past the end", () => {
    const output = resample(new Float32Array(160).fill(0.25), 16000, 24000);
    expect(output).toHaveLength(240);
    expect([...output].every((sample) => Math.abs(sample - 0.25) < 1e-6)).toBe(true);
  });

  it("leaves audio at the wire rate alone", () => {
    const input = new Float32Array([0.1, 0.2]);
    expect(resample(input, 24000, 24000)).toBe(input);
  });
});

describe("PCM16", () => {
  it("is little-endian and clamps", () => {
    const bytes = Array.from(atob(encodePcm16(new Float32Array([0, 1, -1, 2]))), (char) => char.charCodeAt(0));
    expect(bytes).toEqual([0, 0, 0xff, 0x7f, 0, 0x80, 0xff, 0x7f]);
  });

  it("survives a round trip", () => {
    const decoded = decodePcm16(encodePcm16(new Float32Array([0.5, -0.5])));
    expect(decoded[0]).toBeCloseTo(0.5, 3);
    expect(decoded[1]).toBeCloseTo(-0.5, 3);
  });

  it("drops a trailing odd byte", () => {
    expect(decodePcm16(btoa("\x00\x00\x00"))).toHaveLength(1);
  });

  it("encodes silence at 24 kHz", () => {
    expect(atob(silence(100))).toBe("\x00".repeat(4800));
  });
});
