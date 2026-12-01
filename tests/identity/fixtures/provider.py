"""Synthetic model provider. The model name selects the behavior."""

import asyncio
import json
import uuid

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

app = FastAPI()


@app.get("/v1/models")
async def models():
    return {"object": "list", "data": []}


@app.post("/v1/chat/completions")
async def chat(request: Request):
    body = await request.json()
    model, identifier = body["model"], "chat-" + uuid.uuid4().hex
    if "failing" in model:
        return JSONResponse({"error": {"message": "Synthetic failure"}}, status_code=400)
    cost = {"cost": 0.0125} if "withcost" in model else {"cost": 0} if "zerocost" in model else {}
    usage = {"prompt_tokens": 100, "completion_tokens": 10, "total_tokens": 110, **cost}
    if not body.get("stream"):
        message = {"role": "assistant", "content": "Synthetic"}
        return {
            "id": identifier, "object": "chat.completion", "created": 1, "model": model,
            "choices": [{"index": 0, "message": message, "finish_reason": "stop"}], "usage": usage,
        }

    async def events():
        def event(delta, finish=None):
            choice = {"index": 0, "delta": delta, "finish_reason": finish}
            chunk = {"id": identifier, "object": "chat.completion.chunk", "created": 1, "model": model, "choices": [choice]}
            return f"data: {json.dumps(chunk)}\n\n"

        yield event({"role": "assistant", "content": "Synthetic"})
        # Long enough for the client to disconnect before the usage arrives.
        for _ in range(40):
            await asyncio.sleep(0.25)
            yield event({"content": " text"})
        yield event({}, "stop")
        yield "data: [DONE]\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


@app.post("/v1/embeddings")
async def embeddings(request: Request):
    body = await request.json()
    return {
        "object": "list", "model": body["model"], "data": [{"object": "embedding", "index": 0, "embedding": [0.1]}],
        "usage": {"prompt_tokens": 50, "total_tokens": 50, "cost": 0.0125},
    }


@app.post("/v1/audio/speech")
async def speech():
    return Response(b"ID3synthetic", media_type="audio/mpeg")


@app.post("/v1/audio/transcriptions")
async def transcription():
    return {"text": "Synthetic"}


@app.post("/v1/images/generations")
async def images():
    return {"created": 1, "data": [{"b64_json": "aGk="}]}


@app.post("/v1/systemone")
async def systemone(request: Request):
    body = await request.json()
    return {
        "id": "decision-" + uuid.uuid4().hex, "model": body["model"],
        "answers": {name: {"type": "noul", "noul": 0.9} for name in body["questions"]},
        "usage": {"input_tokens": 1000, "output_tokens": 10},
    }


uvicorn.run(app, host="0.0.0.0", port=8092, log_level="warning")
