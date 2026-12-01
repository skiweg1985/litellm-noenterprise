import { describe, expect, it } from "vitest";
import { GPT_LIVE_VOICES, NOVA_SONIC_VOICES, REALTIME_VOICES, realtimeProfile } from "./realtimeVoices";

const names = (voices: readonly { value: string }[]) => voices.map((voice) => voice.value).sort();

describe("voice lists", () => {
  it("offers Nova Sonic the voice IDs of Amazon's promptStart schema", () => {
    const documented =
      "matthew tiffany amy olivia lupe carlos ambre florian lennart beatrice lorenzo tina carolina leo kiara arjun";
    expect(names(NOVA_SONIC_VOICES)).toEqual(documented.split(" ").sort());
  });

  it("offers GPT-Live the voice enum of the Live API reference", () => {
    const documented =
      "alloy ash ballad beacon bossa brise calandria cedar cinder compas coral delta destello echo flitz gleam halo " +
      "harema hornero juni luciernaga marin meridian nira noeul nuri pearl quartz ripple sage shida shimmer sillage " +
      "stone tempo verse vesper willow";
    expect(names(GPT_LIVE_VOICES)).toEqual(documented.split(" ").sort());
  });

  it("offers Realtime no voice that exists for speech synthesis only", () => {
    expect(names(REALTIME_VOICES)).toEqual("alloy ash ballad cedar coral echo marin sage shimmer verse".split(" "));
  });
});

describe("realtimeProfile", () => {
  it.each([[["bedrock"]], [["bedrock_converse"]]])("speaks to %j as Nova Sonic", (providers) => {
    const profile = realtimeProfile(providers);
    expect(profile.defaultVoice).toBe("tiffany");
    expect(profile.sessionExtras).toEqual({ input_sample_rate_hertz: 24000 });
    expect(profile.continuousAudio).toBe(true);
  });

  it.each([[undefined], [[]], [["azure"]], [["openai"]], [["azure", "bedrock"]]])(
    "keeps the Realtime protocol for %j",
    (providers) => {
      const profile = realtimeProfile(providers);
      expect(profile.defaultVoice).toBe("alloy");
      expect(profile.sessionExtras).toEqual({});
      expect(profile.continuousAudio).toBe(false);
    },
  );
});
