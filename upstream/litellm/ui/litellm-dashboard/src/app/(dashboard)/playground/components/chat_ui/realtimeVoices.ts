// Voices each voice protocol documents. An unknown voice ends the session, so nothing else is offered.

export type VoiceOption = Readonly<{ value: string; label: string }>;

const voice = (value: string, description?: string): VoiceOption => {
  const name = `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
  return { value, label: description ? `${name} - ${description}` : name };
};

// https://developers.openai.com/api/docs/guides/realtime-conversations ("Current voice options")
export const REALTIME_VOICES: readonly VoiceOption[] = [
  voice("alloy", "Professional and confident"),
  voice("ash", "Casual and relaxed"),
  voice("ballad", "Smooth and melodic"),
  voice("cedar", "Recommended by OpenAI"),
  voice("coral", "Warm and engaging"),
  voice("echo", "Friendly and conversational"),
  voice("marin", "Recommended by OpenAI"),
  voice("sage", "Wise and measured"),
  voice("shimmer", "Bright and cheerful"),
  voice("verse"),
];

// https://docs.aws.amazon.com/nova/latest/nova2-userguide/sonic-language-support.html
// Nova 2.5 Sonic has the same voices: https://docs.aws.amazon.com/ai/responsible-ai/nova-2-5-sonic/overview.html
export const NOVA_SONIC_VOICES: readonly VoiceOption[] = [
  voice("tiffany", "All languages, feminine"),
  voice("matthew", "All languages, masculine"),
  voice("amy", "English (UK), feminine"),
  voice("olivia", "English (Australia), feminine"),
  voice("kiara", "English (India) and Hindi, feminine"),
  voice("arjun", "English (India) and Hindi, masculine"),
  voice("tina", "German, feminine"),
  voice("lennart", "German, masculine"),
  voice("ambre", "French, feminine"),
  voice("florian", "French, masculine"),
  voice("beatrice", "Italian, feminine"),
  voice("lorenzo", "Italian, masculine"),
  voice("lupe", "Spanish (US), feminine"),
  voice("carlos", "Spanish (US), masculine"),
  voice("carolina", "Portuguese, feminine"),
  voice("leo", "Portuguese, masculine"),
];

// Voice enum of https://developers.openai.com/api/reference/resources/live, languages from
// https://developers.openai.com/api/docs/guides/live-conversations. Azure documents only the default, marin.
export const GPT_LIVE_VOICES: readonly VoiceOption[] = [
  voice("marin", "Default"),
  voice("alloy"),
  voice("ash"),
  voice("ballad"),
  voice("cedar"),
  voice("coral"),
  voice("echo"),
  voice("sage"),
  voice("shimmer"),
  voice("verse"),
  voice("juni", "German, feminine"),
  voice("nuri", "German, feminine"),
  voice("flitz", "German, masculine"),
  voice("pearl", "English (Australia), feminine"),
  voice("quartz", "English (Australia), feminine"),
  voice("ripple", "English (Australia), masculine"),
  voice("halo", "English (UK), feminine"),
  voice("vesper", "English (UK), masculine"),
  voice("willow", "English (Ireland), feminine"),
  voice("stone", "English (Ireland), masculine"),
  voice("gleam", "English (North America), feminine"),
  voice("meridian", "English (North America), masculine"),
  voice("delta", "English (Southern US), feminine"),
  voice("cinder", "English (Southern US), masculine"),
  voice("beacon", "English (Philippines), masculine"),
  voice("brise", "French, feminine"),
  voice("sillage", "French, masculine"),
  voice("calandria", "Spanish (Argentina), feminine"),
  voice("compas", "Spanish (Argentina), masculine"),
  voice("hornero", "Spanish (Argentina), masculine"),
  voice("luciernaga", "Spanish (Mexico), feminine"),
  voice("destello", "Spanish (Mexico), masculine"),
  voice("bossa", "Portuguese (Brazil), feminine"),
  voice("tempo", "Portuguese (Brazil), masculine"),
  voice("nira", "Hindi, feminine"),
  voice("harema", "Japanese, feminine"),
  voice("shida", "Japanese, masculine"),
  voice("noeul", "Korean, feminine"),
];

export type RealtimeProfile = Readonly<{
  voices: readonly VoiceOption[];
  defaultVoice: string;
  sessionExtras: Readonly<Record<string, unknown>>;
  // Nova needs the audio stream to continue while the microphone is off, and it
  // sends speech faster than it plays, so queued speech is dropped on interruption.
  continuousAudio: boolean;
}>;

const OPENAI_REALTIME: RealtimeProfile = {
  voices: REALTIME_VOICES,
  defaultVoice: "alloy",
  sessionExtras: {},
  continuousAudio: false,
};

// The page sends 24 kHz audio. Without the rate the proxy declares pcm16 input to Bedrock as 16 kHz.
const NOVA_SONIC: RealtimeProfile = {
  voices: NOVA_SONIC_VOICES,
  defaultVoice: "tiffany",
  sessionExtras: { input_sample_rate_hertz: 24000 },
  continuousAudio: true,
};

export const realtimeProfile = (providers: readonly string[] | undefined): RealtimeProfile =>
  providers?.length && providers.every((provider) => provider.startsWith("bedrock")) ? NOVA_SONIC : OPENAI_REALTIME;
