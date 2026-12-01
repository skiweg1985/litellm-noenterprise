export const WIRE_SAMPLE_RATE = 24000;
const FRAME_SIZE = 4096;

/** Interpolates, so that 24 kHz reaches the wire whatever rate the device uses. */
export const resample = (input: Float32Array, fromRate: number, toRate: number): Float32Array => {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  return Float32Array.from({ length: Math.round(input.length / ratio) }, (_, index) => {
    const position = index * ratio;
    const left = Math.min(Math.floor(position), input.length - 1);
    const right = Math.min(left + 1, input.length - 1);
    return input[left] + (input[right] - input[left]) * (position - left);
  });
};

export const encodePcm16 = (samples: Float32Array): string => {
  const pcm = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    pcm.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  return btoa(Array.from(new Uint8Array(pcm.buffer), (byte) => String.fromCharCode(byte)).join(""));
};

export const decodePcm16 = (base64: string): Float32Array => {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Float32Array.from(
    { length: Math.floor(bytes.length / 2) },
    (_, index) => view.getInt16(index * 2, true) / 32768,
  );
};

export const silence = (milliseconds: number): string =>
  encodePcm16(new Float32Array(Math.round((WIRE_SAMPLE_RATE * milliseconds) / 1000)));

export type Player = Readonly<{ play: (base64: string) => void; close: () => void }>;

export const createPlayer = (): Player => {
  const context = new AudioContext();
  let nextStart = 0;
  return {
    play: (base64) => {
      const samples = decodePcm16(base64);
      if (samples.length === 0) return;
      const buffer = context.createBuffer(1, samples.length, WIRE_SAMPLE_RATE);
      buffer.getChannelData(0).set(samples);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const start = Math.max(context.currentTime, nextStart);
      source.start(start);
      nextStart = start + buffer.duration;
    },
    close: () => void context.close(),
  };
};

/** Browsers offer the microphone on HTTPS pages and on localhost only. */
export const microphoneAvailable = (): boolean => Boolean(navigator.mediaDevices?.getUserMedia);

export type Microphone = Readonly<{ stop: () => void }>;

/** Streams the microphone as base64 PCM16 at 24 kHz. The context keeps the device rate, because Firefox refuses others. */
export const captureMicrophone = (
  stream: MediaStream,
  onFrame: (base64: string, milliseconds: number) => void,
): Microphone => {
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(FRAME_SIZE, 1, 1);
  processor.onaudioprocess = (event) => {
    const samples = resample(event.inputBuffer.getChannelData(0), context.sampleRate, WIRE_SAMPLE_RATE);
    onFrame(encodePcm16(samples), (samples.length / WIRE_SAMPLE_RATE) * 1000);
  };
  source.connect(processor);
  processor.connect(context.destination);
  return {
    stop: () => {
      processor.disconnect();
      source.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
    },
  };
};
