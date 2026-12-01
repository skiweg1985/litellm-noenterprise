"""Replaces only Bedrock's network client in the proxy under test.

LiteLLM's Bedrock Realtime code runs unchanged. The stand-in refuses what Bedrock
refuses and writes every input event to BEDROCK_FIXTURE_LOG.
"""
import asyncio
import base64
import json
import os
import time
from types import SimpleNamespace

VOICES = set(
    "matthew tiffany amy olivia lupe carlos ambre florian lennart beatrice lorenzo tina carolina leo kiara arjun".split()
)


WARM_UP_FRAMES = 20
MEASURED_FRAMES = 20


class ValidationException(Exception):
    pass


class Stream:
    def __init__(self, log):
        self.log = log
        self.output = asyncio.Queue()
        self.input_stream = self
        self.rate = None
        self.samples = 0
        self.started = 0.0
        self.spoken = False
        self.frames = 0

    def note(self, **entry):
        with open(self.log, "a") as file:
            file.write(json.dumps(entry) + "\n")

    def emit(self, name, **body):
        self.output.put_nowait({"event": {name: body}})

    def reply(self, text):
        details = {"completionId": "c", "contentId": "t", "role": "ASSISTANT"}
        self.emit("contentStart", **details, type="TEXT", additionalModelFields='{"generationStage":"SPECULATIVE"}')
        self.emit("textOutput", content=text, role="ASSISTANT", contentId="t")
        self.emit("contentEnd", contentId="t", stopReason="END_TURN", type="TEXT")

    async def send(self, chunk):
        ((name, body),) = json.loads(chunk.value.bytes_)["event"].items()
        if name == "promptStart":
            audio = body["audioOutputConfiguration"]
            self.note(event=name, voice=audio["voiceId"], rate=audio["sampleRateHertz"])
            if audio["voiceId"] not in VOICES:
                self.output.put_nowait(ValidationException("Invalid voiceId"))
        elif name == "contentStart" and body["type"] == "AUDIO":
            self.rate = body["audioInputConfiguration"]["sampleRateHertz"]
            self.samples, self.frames, self.started = 0, 0, time.monotonic()
            self.note(event="audioStart", rate=self.rate)
        elif name == "audioInput":
            pcm = base64.b64decode(body["content"])
            self.samples += len(pcm) // 2
            self.frames += 1
            if any(pcm):
                self.spoken = True
            elif self.spoken:
                self.spoken = False
                self.note(event="silenceAfterSpeech")
            # The first frames arrive in a burst, so the rate is measured once the stream runs.
            if self.frames == WARM_UP_FRAMES:
                self.samples, self.started = 0, time.monotonic()
                self.reply("Hello from Nova")
            elif self.frames == WARM_UP_FRAMES + MEASURED_FRAMES:
                elapsed = time.monotonic() - self.started
                self.note(event="audio", declared=self.rate, measured=self.samples / elapsed)
        elif name == "textInput" and body["content"] == "Typed for Nova":
            self.note(event="text")
        elif name == "sessionEnd":
            self.note(event="sessionEnd")
            self.output.put_nowait(None)

    async def close(self):
        pass

    async def await_output(self):
        return None, self

    async def receive(self):
        item = await self.output.get()
        if isinstance(item, Exception):
            raise item
        return None if item is None else SimpleNamespace(value=SimpleNamespace(bytes_=json.dumps(item).encode()))


if os.environ.get("BEDROCK_FIXTURE_LOG"):
    import aws_sdk_bedrock_runtime.client as client

    async def open_stream(self, *args, **kwargs):
        return Stream(os.environ["BEDROCK_FIXTURE_LOG"])

    client.AsyncBedrockRuntimeClient.invoke_model_with_bidirectional_stream = open_stream
