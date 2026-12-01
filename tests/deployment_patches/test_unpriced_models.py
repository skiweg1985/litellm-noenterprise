"""The unpriced model check at its HTTP endpoint, with router fixtures and no database."""

import asyncio
import os
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from litellm import Router
from litellm.proxy.extensions.unpriced_models import requests
from litellm.proxy.extensions.unpriced_models.routes import KEY, PATH, register

TOKEN = {"input_cost_per_token": 1e-6, "output_cost_per_token": 2e-6}
ZERO = {"input_cost_per_token": 0, "output_cost_per_token": 0}
CACHE = {"cache_read_input_token_cost": 1e-7, "cache_creation_input_token_cost": 1e-6}
AZURE = "azure/gpt-6.2-astra"
SURCHARGES = {
    "cache_creation_input_token_cost_above_12hr",
    "cache_creation_input_token_cost_above_12hr_above_272k_tokens",
    "cache_creation_input_token_cost_above_272k_tokens",
    "cache_read_input_token_cost_above_272k_tokens",
    "input_cost_per_token_above_272k_tokens",
    "output_cost_per_token_above_272k_tokens",
}


def deployment(name, model, info=None, **params):
    return {
        "model_name": name,
        "litellm_params": {"model": model, "api_key": "fixture-secret", **params},
        "model_info": {"id": "id-" + name, **(info or {})},
    }


class Case(unittest.TestCase):
    rows = ()

    def setUp(self):
        env = patch.dict(os.environ, {KEY: "monitor-secret"})
        env.start()
        self.addCleanup(env.stop)
        self.queries = 0

    async def load(self):
        self.queries += 1
        await asyncio.sleep(0)
        if isinstance(self.rows, Exception):
            raise self.rows
        return list(self.rows)

    def client(self, *deployments, load=None):
        router = Router(model_list=list(deployments)) if deployments else None
        app = FastAPI()
        register(app, router_source=lambda: router, request_source=requests.Requests(load or self.load))
        self.router = router
        return TestClient(app)

    def get(self, client):
        response = client.get(PATH, headers={"X-Monitoring-Key": "monitor-secret"})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["prtg"]

    def report(self, *deployments, **kwargs):
        body = self.get(self.client(*deployments, **kwargs))
        return {c["channel"]: c["value"] for c in body["result"]}, body["text"]

    def assert_ok(self, *deployments):
        channels, text = self.report(*deployments)
        self.assertEqual(
            (channels["Unpriced Deployments"], channels["Incomplete Deployments"], channels["Provider Cost Deployments"]),
            (0, 0, 0),
            text,
        )
        self.assertEqual(text, "All models in use have a price")

    def missing(self, *deployments):
        """The fields named for a single incomplete deployment."""
        channels, text = self.report(*deployments)
        self.assertEqual((channels["Unpriced Deployments"], channels["Incomplete Deployments"]), (0, 1), text)
        self.assertTrue(text.startswith("Incomplete: "), text)
        return set(text.split("(", 1)[1].rsplit(")", 1)[0].split(", "))


class DeploymentTests(Case):
    def test_unknown_azure_model_is_unpriced(self):
        channels, text = self.report(deployment("unknown", "azure/fixture-unknown"))
        self.assertEqual(channels["Unpriced Deployments"], 1)
        self.assertEqual(text, "No price: unknown")

    def test_catalog_model_is_priced(self):
        self.assert_ok(deployment("known", AZURE), deployment("claude", "anthropic/claude-sonnet-4-5"))

    def test_full_own_prices_are_accepted(self):
        prices = dict.fromkeys(SURCHARGES, 1e-6)
        self.assert_ok(
            deployment("params", AZURE, **TOKEN, **CACHE, **prices),
            deployment("info", AZURE, info={**TOKEN, **CACHE, **prices}),
            deployment("info-only", "azure/fixture-contract", info=dict(TOKEN)),
        )

    def test_own_prices_without_catalog_entry_need_input_and_output(self):
        self.assert_ok(deployment("contract", "azure/fixture-contract", **TOKEN))
        self.assertEqual(
            self.missing(deployment("half", "azure/fixture-contract", input_cost_per_token=1e-6)),
            {"output_cost_per_token"},
        )

    def test_input_price_only_names_output_and_surcharges(self):
        fields = self.missing(deployment("input", AZURE, input_cost_per_token=1e-6))
        self.assertEqual(fields, {"output_cost_per_token"} | SURCHARGES)

    def test_input_output_and_cache_prices_still_name_surcharges(self):
        self.assertEqual(self.missing(deployment("cache", AZURE, **TOKEN, **CACHE)), SURCHARGES)

    def test_prices_the_router_completes_are_not_missing(self):
        # One hour is completed from the catalog, as are the base cache prices.
        self.assert_ok(deployment("claude", "anthropic/claude-sonnet-4-5", **TOKEN))

    def test_cache_write_price_for_twelve_hours_is_not_completed(self):
        prices = {field: 1e-6 for field in SURCHARGES if "above_12hr" not in field}
        self.assertEqual(
            self.missing(deployment("twelve", AZURE, **TOKEN, **CACHE, **prices)),
            {field for field in SURCHARGES if "above_12hr" in field},
        )

    def test_service_tier_and_batch_prices_are_not_missing(self):
        fields = self.missing(deployment("tiers", "openai/gpt-6.2-sol", **TOKEN))
        self.assertEqual(fields, SURCHARGES)

    def test_explicit_zero_is_intended(self):
        self.assert_ok(
            deployment("params", "openai/fixture-local", **ZERO),
            deployment("info", "openai/fixture-local", info=dict(ZERO)),
            deployment("known", AZURE, **ZERO),
        )

    def test_base_model_prices_an_azure_deployment(self):
        self.assert_ok(
            deployment("info", "azure/fixture-name", info={"base_model": AZURE}),
            deployment("params", "azure/fixture-name", base_model=AZURE),
        )

    def test_subscriptions_auto_routers_and_blocked_deployments_are_excluded(self):
        self.assert_ok(
            deployment("target", "azure/fixture-target", **TOKEN),
            deployment("subscription", "chatgpt/fixture-model"),
            deployment(
                "auto",
                "auto_router/complexity_router",
                complexity_router_default_model="target",
                complexity_router_config={"tiers": {"SIMPLE": "target"}},
            ),
            deployment("blocked", "azure/fixture-blocked", info={"blocked": True}),
        )

    def test_unit_prices_do_not_ask_for_token_prices(self):
        self.assert_ok(
            deployment("image", "openai/fixture-image", info={"mode": "image_generation"}, output_cost_per_image=0.04),
            deployment("seconds", "openai/whisper-1", input_cost_per_second=1e-4),
            deployment("characters", "openai/tts-1", input_cost_per_character=1e-5),
            deployment("pages", "azure/fixture-ocr", info={"mode": "ocr"}, ocr_cost_per_page=1e-3),
            deployment("catalog", "openai/whisper-1"),
            # The catalog prices this one by token.
            deployment("token-image", "openai/gpt-image-1", output_cost_per_image=0.04),
        )

    def test_refined_unit_prices_are_compared(self):
        model = "xai/grok-imagine-video"
        from litellm import model_cost

        field = "output_cost_per_second_720p"
        with patch.dict(model_cost, {model: {"litellm_provider": "xai", "mode": "video_generation", "output_cost_per_second": 0.05, field: 0.07}}):
            found = deployment("video", model, output_cost_per_second=0.04)
            channels, text = self.report(found)
        self.assertEqual((channels["Incomplete Deployments"], channels["Unverified Deployments"]), (0, 1))
        self.assertEqual(text, f"Info, effect unverified: video ({field})")

    def test_fields_without_a_verified_effect_are_only_information(self):
        from litellm import model_cost

        field = "cache_read_input_audio_token_cost"
        entry = {"litellm_provider": "openai", "mode": "chat", **TOKEN, field: 1e-6}
        with patch.dict(model_cost, {"fixture-audio": entry}):
            channels, text = self.report(deployment("audio", "openai/fixture-audio", **TOKEN))
            self.assertEqual((channels["Incomplete Deployments"], channels["Unverified Deployments"]), (0, 1))
            self.assertEqual(text, f"Info, effect unverified: audio ({field})")
            model_cost["fixture-audio"] = {**entry, "input_cost_per_token_above_272k_tokens": 2e-6}
            fields = self.missing(deployment("audio", "openai/fixture-audio", **TOKEN))
        self.assertEqual(fields, {"input_cost_per_token_above_272k_tokens"})

    def test_embedding_models_need_no_output_price(self):
        self.assert_ok(
            deployment("catalog", "openai/text-embedding-3-small"),
            deployment("own", "azure/fixture-embedding", info={"mode": "embedding"}, input_cost_per_token=1e-8),
        )

    def test_a_translation_deployment_is_billed_at_the_list_price(self):
        self.assert_ok(deployment("translate", "azure/fixture-translate", info={"realtime_translate": True}))

    def test_openrouter_modes_with_reported_cost_are_informational(self):
        channels, text = self.report(
            *(
                deployment(mode, f"openrouter/fixture/{mode}", info={"mode": mode})
                for mode in ("chat", "responses", "image_generation", "decisions")
            )
        )
        self.assertEqual((channels["Provider Cost Deployments"], channels["Unpriced Deployments"]), (4, 0))
        self.assertEqual(text, "All models in use have a price")

    def test_openrouter_modes_without_reported_cost_are_unpriced(self):
        channels, text = self.report(
            *(
                deployment(mode, f"openrouter/fixture/{mode}", info={"mode": mode})
                for mode in ("embedding", "audio_speech")
            )
        )
        self.assertEqual((channels["Provider Cost Deployments"], channels["Unpriced Deployments"]), (0, 2))
        self.assertEqual(text, "No price: audio_speech, embedding")

    def test_backends_of_one_model_are_checked_one_by_one(self):
        channels, text = self.report(
            deployment("shared", AZURE, info={"id": "aaaaaaaa-1"}),
            deployment("shared", "azure/fixture-unknown", info={"id": "bbbbbbbb-2"}),
        )
        self.assertEqual(channels["Unpriced Deployments"], 1)
        self.assertEqual(text, "No price: shared [bbbbbbbb]")

    def test_changes_are_reflected_without_restart(self):
        client = self.client(deployment("fixed", "azure/fixture-fixed"))
        self.assertEqual(self.get(client)["text"], "No price: fixed")
        from litellm.router_api import ChangeSet
        from litellm.types.router import Deployment

        priced = Deployment(**deployment("fixed", "azure/fixture-fixed", **TOKEN))
        self.router.apply(ChangeSet(upsert=[priced]))
        self.assertEqual(self.get(client)["text"], "All models in use have a price")

    def test_wildcards_have_no_price_of_their_own(self):
        self.assert_ok(deployment("openai/*", "openai/*"))


def row(model_id, requests=1, group="fixture-group", cost_reported=False):
    return {"model_id": model_id, "model_group": group, "cost_reported": cost_reported, "requests": requests}


class RequestTests(Case):
    def test_requests_are_assigned_to_their_deployment(self):
        self.rows = [row("id-unknown", 2), row("id-priced", 1), row("id-wild/*", 4)]
        channels, text = self.report(
            deployment("unknown", "azure/fixture-unknown"),
            # A price does not help when LiteLLM did not apply it.
            deployment("priced", AZURE),
            deployment("wild/*", "openai/*"),
        )
        self.assertEqual(channels["Unpriced Requests 24h"], 7)
        self.assertIn("Requests with 0 USD: wild/*: 4, unknown: 2, priced: 1", text)

    def test_requests_of_excluded_and_free_deployments_are_not_counted(self):
        names = ("subscription", "auto", "blocked", "free", "catalogfree")
        self.rows = [row("id-" + name) for name in names]
        channels, _ = self.report(
            deployment("target", "azure/fixture-target", **TOKEN),
            deployment("subscription", "chatgpt/fixture-model"),
            deployment(
                "auto",
                "auto_router/complexity_router",
                complexity_router_default_model="target",
                complexity_router_config={"tiers": {"SIMPLE": "target"}},
            ),
            deployment("blocked", "azure/fixture-blocked", info={"blocked": True}),
            deployment("free", "openai/fixture-local", **ZERO),
            deployment("catalogfree", "ollama/llama3"),
        )
        self.assertEqual(channels["Unpriced Requests 24h"], 0)

    def test_missing_provider_cost_is_named_separately(self):
        self.rows = [row("id-router", 3), row("id-router", 5, cost_reported=True), row("id-embed", 2)]
        channels, text = self.report(
            deployment("router", "openrouter/fixture/chat"),
            deployment("embed", "openrouter/fixture/embed", info={"mode": "embedding"}),
        )
        self.assertEqual(channels["Requests Without Provider Cost 24h"], 3)
        self.assertEqual(channels["Unpriced Requests 24h"], 2)
        self.assertIn("Provider reported no cost: router: 3", text)
        self.assertIn("Requests with 0 USD: embed: 2", text)

    def test_requests_without_a_current_deployment_are_labeled(self):
        self.rows = [row("id-gone", 2, group="old-model"), row("", 1, group="")]
        channels, text = self.report(deployment("priced", AZURE))
        self.assertEqual(channels["Unpriced Requests 24h"], 3)
        self.assertIn("old-model (deleted deployment): 2", text)
        self.assertIn("unknown model (no deployment): 1", text)

    def test_failed_request_check_keeps_the_deployment_results(self):
        self.rows = RuntimeError("postgresql://user:database-secret@db")
        body = self.get(self.client(deployment("unknown", "azure/fixture-unknown")))
        channels = {c["channel"]: c for c in body["result"]}
        self.assertNotIn("error", body)
        self.assertEqual(channels["Unpriced Deployments"]["value"], 1)
        self.assertEqual(channels["Request Check"]["value"], 0)
        self.assertNotIn("Unpriced Requests 24h", channels)
        self.assertNotIn("Requests Without Provider Cost 24h", channels)
        self.assertEqual(body["text"], "No price: unknown | Request check failed")

    def test_works_without_a_database(self):
        channels, text = self.report(deployment("unknown", "azure/fixture-unknown"), load=requests.fetch)
        self.assertEqual((channels["Unpriced Deployments"], channels["Request Check"]), (1, 0))
        self.assertIn("Request check failed", text)

    def test_results_and_failures_are_cached_for_a_minute(self):
        for rows in ([], RuntimeError("fixture")):
            with self.subTest(rows=rows):
                self.queries, self.rows = 0, rows

                async def check():
                    source = requests.Requests(self.load)

                    async def get():
                        try:
                            return await source.get()
                        except requests.RequestCheckError:
                            return None

                    with patch.object(requests.time, "monotonic", return_value=1000.0) as clock:
                        await asyncio.gather(*(get() for _ in range(5)))
                        clock.return_value = 1059.0
                        await get()
                        self.assertEqual(self.queries, 1)
                        clock.return_value = 1061.0
                        await get()
                        self.assertEqual(self.queries, 2)

                asyncio.run(check())


class ContractTests(Case):
    def test_access(self):
        client = self.client(deployment("known", AZURE))
        self.assertEqual(client.get(PATH).status_code, 401)
        self.assertEqual(client.get(PATH, headers={"X-Monitoring-Key": "wrong"}).status_code, 401)
        headers = {"X-Monitoring-Key": "monitor-secret"}
        self.assertEqual(client.get(PATH, headers=headers).headers["cache-control"], "no-store")
        with patch.dict(os.environ, {KEY: ""}):
            self.assertEqual(client.get(PATH, headers=headers).status_code, 503)
            self.assertEqual(client.get(PATH, headers={"X-Monitoring-Key": ""}).status_code, 503)

    def test_without_a_key_nothing_is_read(self):
        app, reads = FastAPI(), []
        register(app, router_source=lambda: reads.append(1), request_source=requests.Requests(self.load))
        with patch.dict(os.environ):
            del os.environ[KEY]
            for headers in ({}, {"X-Monitoring-Key": ""}, {"X-Monitoring-Key": "monitor-secret"}):
                response = TestClient(app).get(PATH, headers=headers)
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json(), {"detail": "Unpriced model monitoring is disabled."})
            from litellm.proxy.proxy_server import app as proxy

            self.assertEqual(TestClient(proxy).get(PATH).status_code, 503)
        self.assertEqual((reads, self.queries), ([], 0))

    def test_the_subscription_monitoring_key_does_not_open_it(self):
        client = self.client(deployment("known", AZURE))
        with patch.dict(os.environ, {"CHATGPT_MONITORING_API_KEY": "other-secret"}):
            self.assertEqual(client.get(PATH, headers={"X-Monitoring-Key": "other-secret"}).status_code, 401)

    def test_channels_are_stable(self):
        expected = [
            "Unpriced Deployments",
            "Incomplete Deployments",
            "Unverified Deployments",
            "Provider Cost Deployments",
            "Unpriced Requests 24h",
            "Requests Without Provider Cost 24h",
            "Request Check",
        ]
        for found in (deployment("a", AZURE), deployment("b", "azure/fixture-unknown")):
            body = self.get(self.client(found))
            self.assertEqual([c["channel"] for c in body["result"]], expected)

    def test_response_has_no_credentials_or_api_bases(self):
        self.rows = [row("id-unknown")]
        client = self.client(
            deployment(
                "unknown", "azure/fixture-unknown", api_base="https://internal.example.test", api_version="2025-01-01"
            )
        )
        text = client.get(PATH, headers={"X-Monitoring-Key": "monitor-secret"}).text
        for secret in ("fixture-secret", "internal.example.test", "monitor-secret", "azure/fixture-unknown"):
            self.assertNotIn(secret, text)

    def test_message_length_is_limited(self):
        self.rows = [row(f"id-gone-{i}", group="model-" + "x" * 80 + str(i)) for i in range(200)]
        _, text = self.report(
            *(deployment(f"unknown-{'y' * 60}-{i}", f"azure/fixture-{i}") for i in range(100)),
            *(deployment(f"partly-{'z' * 60}-{i}", AZURE, **TOKEN) for i in range(50)),
        )
        self.assertLess(len(text), 2000)
        self.assertRegex(text, r"\+\d+ more")

    def test_an_error_reveals_nothing(self):
        app = FastAPI()

        class Broken:
            def registry(self):
                raise RuntimeError("database-secret")

        register(app, router_source=Broken, request_source=requests.Requests(self.load))
        body = self.get(TestClient(app))
        self.assertEqual(body, {"error": 1, "text": "Deployment check failed."})

    def test_a_missing_router_is_an_error(self):
        self.assertEqual(self.get(self.client()), {"error": 1, "text": "Router is not ready."})

    def test_registered_on_the_proxy(self):
        from litellm.proxy.proxy_server import app

        self.assertEqual(TestClient(app).get(PATH, headers={"X-Monitoring-Key": "wrong"}).status_code, 401)
        with self.assertRaises(RuntimeError):
            register(app)


if __name__ == "__main__":
    unittest.main()
