import json
import unittest
from unittest.mock import patch

import litellm
from litellm.proxy import proxy_server
from litellm.proxy._types import LitellmUserRoles, UserAPIKeyAuth
from litellm.proxy.utils import create_model_info_response
from starlette.requests import Request

CHAT = "/v1/chat/completions"
RESPONSES = "/v1/responses"
BASE = ["low", "medium", "high", "xhigh"]
MAX = [*BASE, "max"]
MESSAGES = [{"role": "user", "content": "Hello"}]


def deployment(name, chat, responses):
    return {
        "model_name": name,
        "litellm_params": {"model": f"openai/{name}", "api_key": "fixture"},
        "model_info": {
            "id": name,
            "mode": "chat",
            "supports_reasoning": True,
            "input_cost_per_token": 0.000001,
            "output_cost_per_token": 0.000002,
            "supported_endpoints": [CHAT, RESPONSES],
            "reasoning_effort_levels_by_endpoint": {CHAT: chat, RESPONSES: responses},
        },
    }


def router_with_tiers(first=BASE, second=MAX, third=None):
    models = [deployment("primary", first, MAX), deployment("secondary", second, MAX)]
    if third is not None:
        models.append(deployment("tertiary", third, MAX))
    members = [model["model_name"] for model in models]
    group = {
        "group_name": "priority",
        "models": members,
        "routing_strategy": "priority",
        "model_priorities": {member: priority for priority, member in enumerate(members, 1)},
    }
    models.append(deployment("small", BASE, BASE))
    models.append(
        {
            "model_name": "auto",
            "litellm_params": {
                "model": "auto_router/complexity_router",
                "complexity_router_config": {
                    "classifier_type": "heuristic",
                    "tiers": {"SIMPLE": ["small"], "MEDIUM": ["priority"]},
                    "default_model": "small",
                },
            },
            "model_info": {"id": "auto-router"},
        }
    )
    return litellm.Router(model_list=models, routing_groups=[group], num_retries=0), models


class ReasoningEffortRoutingTests(unittest.IsolatedAsyncioTestCase):
    async def test_chat_filters_the_first_priority_before_dispatch(self):
        router, _ = router_with_tiers()
        with patch.object(litellm, "acompletion", return_value=litellm.ModelResponse()) as upstream:
            await router.acompletion(model="priority", messages=MESSAGES, reasoning_effort="max")
        self.assertEqual(upstream.await_args.kwargs["model"], "openai/secondary")
        self.assertEqual(upstream.await_args.kwargs["reasoning_effort"], "max")

    async def test_responses_keeps_the_first_priority_for_the_same_effort(self):
        router, _ = router_with_tiers()
        deployment = await router.async_get_available_deployment(
            model="priority", input="Hello", request_kwargs={"reasoning": {"effort": "max"}}
        )
        self.assertEqual(deployment["model_info"]["id"], "primary")

    async def test_rejects_an_unsupported_effort_without_dispatch(self):
        router, _ = router_with_tiers()
        with (
            patch.object(litellm, "acompletion") as upstream,
            self.assertRaisesRegex(litellm.UnsupportedParamsError, "reasoning effort 'none'.*/v1/chat/completions"),
        ):
            await router.acompletion(model="priority", messages=MESSAGES, reasoning_effort="none")
        upstream.assert_not_called()

    async def test_fallback_does_not_dispatch_an_incompatible_priority(self):
        router, _ = router_with_tiers(first=MAX, second=BASE, third=MAX)
        models = []

        async def upstream(*, model, **kwargs):
            models.append(model)
            if model == "openai/primary":
                raise litellm.ServiceUnavailableError(message="fixture outage", model=model, llm_provider="openai")
            return litellm.ModelResponse()

        with patch.object(litellm, "acompletion", side_effect=upstream):
            await router.acompletion(model="priority", messages=MESSAGES, reasoning_effort="max")
        self.assertEqual(models, ["openai/primary", "openai/tertiary"])

    async def test_auto_forwards_an_advertised_effort_to_the_tier(self):
        router, _ = router_with_tiers()
        with patch.object(litellm, "acompletion", return_value=litellm.ModelResponse()) as upstream:
            await router.acompletion(model="auto", messages=MESSAGES, reasoning_effort="high")
        self.assertEqual(upstream.await_args.kwargs["model"], "openai/small")
        self.assertEqual(upstream.await_args.kwargs["reasoning_effort"], "high")

    async def test_catalog_declaration_applies_without_a_deployment_override(self):
        model = "azure/gpt-6.2-sol"
        entry = {
            "litellm_provider": "azure",
            "mode": "chat",
            "supports_reasoning": True,
            "reasoning_effort_levels_by_endpoint": {CHAT: BASE, RESPONSES: MAX},
        }
        with patch.dict(litellm.model_cost, {model: entry}):
            router = litellm.Router(
                model_list=[
                    {
                        "model_name": "azure-fixture",
                        "litellm_params": {"model": "azure/opaque-deployment", "api_key": "fixture"},
                        "model_info": {"id": "azure-fixture", "base_model": model},
                    }
                ]
            )
            with self.assertRaisesRegex(litellm.UnsupportedParamsError, "reasoning effort 'max'.*/v1/chat/completions"):
                await router.async_get_available_deployment(
                    model="azure-fixture", messages=MESSAGES, request_kwargs={"reasoning_effort": "max"}
                )
            group = router.registry().group("azure-fixture")
        self.assertEqual(group.supported_reasoning_efforts_by_endpoint, {CHAT: tuple(BASE), RESPONSES: tuple(MAX)})

    async def test_group_discovery_and_the_opencode_compatibility_projection(self):
        router, deployments = router_with_tiers()
        admin = UserAPIKeyAuth(user_role=LitellmUserRoles.PROXY_ADMIN)
        request = Request({"type": "http", "path": "/v1/model/info", "headers": []})
        with (
            patch.object(proxy_server, "llm_router", router),
            patch.object(proxy_server, "llm_model_list", deployments),
            patch.object(proxy_server, "general_settings", {}),
            patch.object(proxy_server, "prisma_client", None),
        ):
            groups = {
                row.model_group: row for row in (await proxy_server.model_group_info(user_api_key_dict=admin))["data"]
            }
            info = await proxy_server.model_info_v1(user_api_key_dict=admin, request=request)
            restricted = await proxy_server.model_info_v1(
                user_api_key_dict=UserAPIKeyAuth(models=["primary"]), request=request
            )
        self.assertEqual(
            groups["priority"].supported_reasoning_efforts_by_endpoint, {CHAT: tuple(BASE), RESPONSES: tuple(MAX)}
        )
        self.assertEqual(
            groups["auto"].supported_reasoning_efforts_by_endpoint, {CHAT: tuple(BASE), RESPONSES: tuple(BASE)}
        )
        self.assertTrue(groups["auto"].supports_reasoning)
        self.assertEqual(create_model_info_response("priority", "openai", llm_router=router)["mode"], "responses")

        # OpenCode 2 indexes the first metadata row per model_name.
        rows = {}
        for row in json.loads(info.body)["data"]:
            rows.setdefault(row["model_name"], row["model_info"])
        self.assertEqual(rows["priority"]["mode"], "responses")
        self.assertEqual(rows["priority"]["reasoning_effort_levels"], MAX)
        self.assertEqual(rows["auto"]["reasoning_effort_levels"], BASE)
        self.assertEqual(rows["priority"]["input_cost_per_token"], 0.000001)
        self.assertEqual(rows["auto"]["input_cost_per_token"], 0.000001)
        self.assertNotIn("priority", {row["model_name"] for row in json.loads(restricted.body)["data"]})


if __name__ == "__main__":
    unittest.main()
