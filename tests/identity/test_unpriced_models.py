"""Unpriced requests through the real proxy, its spend logs and a controlled provider."""

import asyncio
import io
import os
import time
import unittest
import uuid
import wave
from datetime import datetime, timedelta, timezone

import httpx

PROVIDER = "http://provider:8092/v1"
PATH = "/unpriced-models/prtg"
MONITORING = {"X-Monitoring-Key": "fixture-monitoring-key"}
TOKEN = {"input_cost_per_token": 1e-6, "output_cost_per_token": 2e-6}


def audio():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(8000)
        file.writeframes(b"\0\0" * 16000)
    return buffer.getvalue()


async def database(action):
    from prisma import Prisma

    db = Prisma()
    await db.connect()
    try:
        return await action(db)
    finally:
        await db.disconnect()


@unittest.skipUnless(os.getenv("UNPRICED_MODELS_CHECKS") == "true", "Runs with its own database and provider")
class UnpricedModelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = httpx.Client(
            base_url="http://proxy:4000",
            headers={"Authorization": "Bearer " + os.environ["EXPECTED_MASTER_KEY"]},
            timeout=60,
        )
        cls.ids = {}
        cls.addClassCleanup(cls.client.close)

    def create(self, name, model, info=None, **params):
        response = self.client.post(
            "/model/new",
            json={
                "model_name": name,
                "litellm_params": {"model": model, "api_key": "fixture-secret", "api_base": PROVIDER, **params},
                "model_info": info or {},
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.ids[name] = response.json()["model_info"]["id"]

    def chat(self, name, **body):
        return self.client.post(
            "/v1/chat/completions",
            json={"model": name, "messages": [{"role": "user", "content": uuid.uuid4().hex}], **body},
        )

    def ready(self, *names):
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            known = {m["id"] for m in self.client.get("/v1/models").json()["data"]}
            if known.issuperset(names):
                return
            time.sleep(1)
        self.fail("Models were not loaded")

    def rows(self, *names, count=1):
        """Waits until the spend logs hold the requests of these models."""

        async def query(db):
            return await db.query_raw(
                'SELECT model_group, COUNT(*)::int AS n FROM "LiteLLM_SpendLogs" '
                "WHERE model_group = ANY($1::text[]) GROUP BY 1",
                list(names),
            )

        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            found = {r["model_group"]: r["n"] for r in asyncio.run(database(query))}
            if all(found.get(name, 0) >= count for name in names):
                return
            time.sleep(2)
        self.fail(f"Spend logs are incomplete: {found}")

    def seed(self, *rows):
        async def insert(db):
            from prisma import Json

            now = datetime.now(timezone.utc)
            for row in rows:
                data = {
                    "request_id": str(uuid.uuid4()), "api_key": "fixture", "status": "success", "spend": 0,
                    "startTime": now, "endTime": now, "call_type": "acompletion", "cache_hit": "None", **row,
                }
                await db.litellm_spendlogs.create(
                    data={**data, "metadata": Json(data.get("metadata", {})), "request_tags": Json(data.get("request_tags", []))}
                )

        asyncio.run(database(insert))

    def get(self):
        response = self.client.get(PATH, headers=MONITORING)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()["prtg"]
        return {c["channel"]: c["value"] for c in body["result"]}, body["text"]

    def fresh(self):
        """The result after the cache of one minute has expired."""
        time.sleep(62)
        return self.get()

    def section(self, text, title):
        part = next((s for s in text.split(" | ") if s.startswith(title + ": ")), None)
        return {} if part is None else dict(e.rsplit(": ", 1) for e in part[len(title) + 2 :].split(", "))

    def test_1_requests_are_told_apart(self):
        image = {"mode": "image_generation"}
        self.create("unpriced-chat", "openai/fixture-unpriced")
        self.create("priced-chat", "openai/fixture-priced", **TOKEN)
        self.create("free-chat", "openai/fixture-free", input_cost_per_token=0, output_cost_per_token=0)
        self.create("failing-chat", "openai/fixture-failing")
        self.create("cached-chat", "openai/fixture-cached", **TOKEN)
        self.create("router-withcost", "openrouter/fixture/withcost")
        self.create("router-zerocost", "openrouter/fixture/zerocost")
        self.create("router-nocost", "openrouter/fixture/nocost")
        self.create("router-aborted", "openrouter/fixture/aborted")
        self.create("router-embedding", "openrouter/fixture/embedding", info={"mode": "embedding"})
        self.create("unpriced-speech", "openai/fixture-speech", info={"mode": "audio_speech"})
        self.create("unpriced-transcription", "openai/fixture-stt", info={"mode": "audio_transcription"})
        self.create("unpriced-image", "openai/fixture-image", info=image)
        self.create("priced-image", "openai/fixture-image", info=image, output_cost_per_image=0.04)
        self.create("priced-decision", "hosted_vllm/fixture-decision", **TOKEN)
        self.create("deleted-chat", "openai/fixture-deleted")
        self.ready(*self.ids)
        for name in ("unpriced-chat", "priced-chat", "free-chat", "router-withcost", "router-zerocost", "router-nocost", "deleted-chat"):
            self.assertEqual(self.chat(name).status_code, 200, name)
        # The first request is billed, the identical second one is a cache hit.
        for _ in range(2):
            same = [{"role": "user", "content": "identical"}]
            self.assertEqual(self.chat("cached-chat", messages=same).status_code, 200)
        self.assertGreaterEqual(self.chat("failing-chat").status_code, 400)
        with self.client.stream(
            "POST",
            "/v1/chat/completions",
            json={"model": "router-aborted", "stream": True, "messages": [{"role": "user", "content": "abort"}]},
        ) as stream:
            next(stream.iter_lines())
        post = self.client.post
        for response in (
            post("/v1/embeddings", json={"model": "router-embedding", "input": "text"}),
            post("/v1/audio/speech", json={"model": "unpriced-speech", "input": "text", "voice": "alloy"}),
            post("/v1/audio/transcriptions", data={"model": "unpriced-transcription"}, files={"file": ("a.wav", audio(), "audio/wav")}),
            post("/v1/images/generations", json={"model": "unpriced-image", "prompt": "text"}),
            post("/v1/images/generations", json={"model": "priced-image", "prompt": "text"}),
            post("/v1/systemone", json={"model": "priced-decision", "state": {"a": 1}, "questions": {"q": {"type": "noul", "instructions": "x"}}}),
        ):
            self.assertEqual(response.status_code, 200, response.text)
        health = self.client.get("/health", params={"model": "unpriced-chat"})
        self.assertEqual(health.status_code, 200, health.text)
        self.rows(*self.ids)
        self.rows("cached-chat", count=2)
        self.client.post("/model/delete", json={"id": self.ids["deleted-chat"]}).raise_for_status()
        channels, text = self.fresh()
        self.assertEqual(
            self.section(text, "Requests with 0 USD"),
            {
                "unpriced-chat": "1",
                "router-embedding": "1",
                "unpriced-speech": "1",
                "unpriced-transcription": "1",
                "unpriced-image": "1",
                "deleted-chat (deleted deployment)": "1",
            },
            text,
        )
        self.assertEqual(self.section(text, "Provider reported no cost"), {"router-nocost": "1", "router-aborted": "1"}, text)
        self.assertEqual(
            (channels["Unpriced Requests 24h"], channels["Requests Without Provider Cost 24h"], channels["Request Check"]),
            (6, 2, 1),
        )
        self.assertNotIn("fixture-secret", text)
        self.assertNotIn("provider:8092", text)

    def test_2_row_criteria(self):
        """Check each spend-log criterion and the full count across many deployments."""
        from litellm.proxy._types import hash_token

        async def clear(db):
            await db.litellm_spendlogs.delete_many()

        # The message has room for these rows only.
        asyncio.run(database(clear))
        health = "litellm-internal-health-check"
        gone = {"model_id": "fixture-gone"}
        old = datetime.now(timezone.utc) - timedelta(hours=25)
        counted = {
            "tokens": {"prompt_tokens": 1},
            "image": {"call_type": "fixture", "metadata": {"usage_object": {"output_image_count": 1}}},
            "seconds": {"call_type": "fixture", "metadata": {"usage_object": {"seconds": 2.5}}},
            "pages": {"call_type": "aocr", "metadata": {"usage_object": {"pages_processed": 1}}},
            "video": {"call_type": "fixture", "metadata": {"usage_object": {"duration_seconds": 4}}},
            "live": {"call_type": "_arealtime", "metadata": {"spend_logs_metadata": {"gpt_live": {"billed_seconds": 3}}}},
            "translate": {
                "call_type": "_arealtime",
                "metadata": {"spend_logs_metadata": {"realtime_translation": {"input_audio_seconds": 3}}},
            },
            "rerank": {"call_type": "arerank"},
            # A client can set any tag, so the tag alone hides nothing.
            "tag": {"prompt_tokens": 1, "request_tags": [health]},
        }
        ignored = {
            "spend": {"prompt_tokens": 1, "spend": 0.01},
            "failure": {"prompt_tokens": 1, "status": "failure"},
            "cache": {"prompt_tokens": 1, "cache_hit": "True"},
            "old": {"prompt_tokens": 1, "startTime": old, "endTime": old},
            "subscription": {"prompt_tokens": 1, "custom_llm_provider": "chatgpt"},
            "health": {"prompt_tokens": 1, "api_key": health},
            "health-hash": {"prompt_tokens": 1, "api_key": hash_token(token=health)},
            "mcp": {"prompt_tokens": 1, "call_type": "call_mcp_tool"},
            "mcp-list": {"prompt_tokens": 1, "call_type": "list_mcp_tools"},
            "read": {"prompt_tokens": 1, "call_type": "aget_responses"},
            "empty-session": {
                "call_type": "_arealtime",
                "metadata": {"spend_logs_metadata": {"gpt_live": {"billed_seconds": 0, "session_duration_seconds": 60}}},
            },
            "no-usage": {"metadata": {"usage_object": {"seconds": "text", "output_image_count": None}}},
        }
        self.seed(*({"model_group": name, **gone, **row} for name, row in {**counted, **ignored}.items()))

        # Each deleted deployment makes a separate SQL group, but all share one sensor label.
        deployments = 1100

        async def seed_volume(db):
            await db.execute_raw(
                """
                INSERT INTO "LiteLLM_SpendLogs"
                    (request_id, model_id, model_group, status, call_type, prompt_tokens,
                     "startTime", "endTime", updated_at)
                SELECT concat('volume-', model.n, '-', request.n), concat('deleted-', model.n),
                       'volume', 'success', 'acompletion', 1,
                       now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
                FROM generate_series(1, $1::integer) AS model(n)
                CROSS JOIN generate_series(1, 2) AS request(n)
                """,
                deployments,
            )

        asyncio.run(database(seed_volume))
        channels, text = self.fresh()
        self.assertEqual(channels["Unpriced Requests 24h"], len(counted) + 2 * deployments)
        found = self.section(text, "Requests with 0 USD")
        expected = {f"{name} (deleted deployment)": "1" for name in counted}
        expected["volume (deleted deployment)"] = str(2 * deployments)
        self.assertEqual(found, expected, text)

    def test_3_a_blocked_table_fails_only_the_request_check(self):
        time.sleep(62)

        async def locked(db):
            async with db.tx(timeout=timedelta(seconds=60)) as transaction:
                await transaction.execute_raw('LOCK TABLE "LiteLLM_SpendLogs" IN ACCESS EXCLUSIVE MODE')
                started = time.monotonic()
                result = await asyncio.to_thread(self.get)
                return result, time.monotonic() - started

        (channels, text), seconds = asyncio.run(database(locked))
        self.assertLess(seconds, 12)
        self.assertEqual(channels["Request Check"], 0)
        self.assertNotIn("Unpriced Requests 24h", channels)
        self.assertGreaterEqual(channels["Unpriced Deployments"], 1)
        self.assertIn("Request check failed", text)

    def test_4_the_query_uses_the_index_on_the_start_time(self):
        from litellm.proxy.extensions.unpriced_models import requests

        async def explain(db):
            async with db.tx() as transaction:
                await transaction.execute_raw("SET LOCAL enable_seqscan = off")
                return await transaction.query_raw(
                    "EXPLAIN " + requests.QUERY,
                    requests.EXCLUDED_CALL_TYPES,
                    requests.HEALTH_CHECK_KEYS,
                    requests.UNMEASURED_CALL_TYPES,
                )

        plan = " ".join(row["QUERY PLAN"] for row in asyncio.run(database(explain)))
        self.assertIn('Index Cond: ("startTime" >=', plan)
        self.assertNotIn("Seq Scan", plan)

    def test_5_access(self):
        master = {"Authorization": "Bearer " + os.environ["EXPECTED_MASTER_KEY"]}
        for headers in ({}, {"X-Monitoring-Key": "wrong"}, master):
            self.assertEqual(httpx.get("http://proxy:4000" + PATH, headers=headers).status_code, 401)
        self.assertEqual(httpx.get("http://proxy:4000/v1/models", headers=MONITORING).status_code, 401)


if __name__ == "__main__":
    unittest.main()
