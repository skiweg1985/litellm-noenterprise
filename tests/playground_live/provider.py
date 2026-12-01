"""Strict synthetic Azure voice endpoints; never forwards external requests.

It answers like Azure does: an unknown voice, a wrong path or a session without
the expected first event is refused, so a page that speaks the wrong protocol
cannot pass.
"""
import asyncio
import base64
import json
import ssl
import sys
import time
from http import HTTPStatus

from websockets.asyncio.server import serve

KEY = "fixture-voice-provider-sentinel"
LIVE_VOICES = set(
    "alloy ash ballad beacon bossa brise calandria cedar cinder compas coral delta destello echo flitz gleam halo "
    "harema hornero juni luciernaga marin meridian nira noeul nuri pearl quartz ripple sage shida shimmer sillage "
    "stone tempo verse vesper willow".split()
)
REALTIME_VOICES = set("alloy ash ballad coral echo sage shimmer verse marin cedar".split())
PCM = base64.b64encode(b"\x00\x10" * 2400).decode()
seen = []


def note(**entry):
    seen.append(entry)


async def live(socket):
    async def send(**event):
        await socket.send(json.dumps(event))

    first = json.loads(await socket.recv())
    session = first.get("session") or {}
    voice = ((session.get("audio") or {}).get("output") or {}).get("voice")
    note(kind="live.start", type=first.get("type"), model=session.get("model"), voice=voice,
         delegation=session.get("delegation"), fields=sorted(session))
    if first.get("type") != "session.start" or voice not in LIVE_VOICES:
        await send(type="error", error={"type": "invalid_request_error", "message": "Invalid session.start"})
        await socket.close(1008, "Invalid session.start")
        return
    await send(type="session.started", session={"id": "sess_fixture", "model": session["model"]})
    received = 0
    started = time.monotonic()
    async for raw in socket:
        event = json.loads(raw)
        kind = event.get("type")
        if kind == "session.input_audio.append":
            chunk = base64.b64decode(event["audio"], validate=True)
            assert len(chunk) % 2 == 0, "PCM16 audio must contain an even number of bytes"
            received += 1
            # The first frames arrive in a burst, so the rate is measured once the stream runs.
            if received == 20:
                started = time.monotonic()
            elif received == 40:
                note(kind="live.audio", rate=20 * len(chunk) / 2 / (time.monotonic() - started))
            if received == 10:
                await send(type="session.input_transcript.delta", delta="Good ", start_ms=0, end_ms=100)
                await send(type="session.input_transcript.delta", delta="morning", start_ms=100, end_ms=200)
                await send(type="session.output_transcript.delta", delta="Hello ", start_ms=200, end_ms=300)
                await send(type="session.output_transcript.delta", delta="from Live", start_ms=300, end_ms=400)
                await send(type="session.output_audio.delta", delta=PCM, start_ms=200, end_ms=300)
                await send(type="session.delegation.created", offset_ms=400,
                           delegation={"id": "item_fixture", "type": "delegation", "target": "client"})
        elif kind == "session.close":
            note(kind="live.close")
            await send(type="session.closed", reason="close_requested", usage={"seconds": 7})
            return
        else:
            note(kind="live.event", event=event)


async def realtime(socket):
    async def send(**event):
        await socket.send(json.dumps(event))

    await send(type="session.created", session={"type": "realtime"})
    heard = 0
    async for raw in socket:
        event = json.loads(raw)
        kind = event.get("type")
        if kind == "session.update":
            voice = event["session"].get("audio", {}).get("output", {}).get("voice")
            note(kind="realtime.update", session=event["session"])
            if voice not in REALTIME_VOICES:
                await send(type="error", error={"message": f"Invalid value: '{voice}'"})
            else:
                await send(type="session.updated", session=event["session"])
        elif kind == "input_audio_buffer.append":
            heard += 1
            if heard == 5:
                note(kind="realtime.audio")
                await send(type="conversation.item.input_audio_transcription.completed", transcript="Realtime heard")
        elif kind == "response.create":
            note(kind="realtime.response")
            await send(type="response.output_audio_transcript.delta", delta="Hello from Realtime")
            await send(type="response.output_audio.delta", delta=PCM)
        else:
            note(kind="realtime.event", type=kind)


async def handle(socket):
    if socket.request.path.split("?")[0] == "/openai/v1/live/sessions":
        await live(socket)
    else:
        await realtime(socket)


def check(connection, request):
    path = request.path
    if path == "/control":
        response = connection.respond(HTTPStatus.OK, json.dumps(seen))
        return response
    if request.headers.get("api-key") != KEY:
        return connection.respond(HTTPStatus.UNAUTHORIZED, "named credential missing")
    # GPT-Live is not served on the Realtime path, as on Azure.
    if path not in ("/openai/v1/live/sessions", "/openai/v1/realtime?model=fixture-realtime-deployment"):
        note(kind="refused", path=path)
        return connection.respond(HTTPStatus.NOT_FOUND, "unknown path")
    return None


async def main():
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(sys.argv[1], sys.argv[2])
    async with serve(handle, "0.0.0.0", 443, ssl=context, process_request=check):
        await asyncio.get_running_loop().create_future()


asyncio.run(main())
