import json
import unittest
from unittest.mock import patch

import litellm
from litellm.proxy import proxy_server
from litellm.proxy._types import LitellmUserRoles, UserAPIKeyAuth
from litellm.proxy.utils import create_model_info_response
from starlette.requests import Request

BASE = ["low", "medium", "high", "xhigh"]
MAX = [*BASE, "max"]


def deployment(name, mode, levels, input_rate):
    return {
        "model_name": name,
        "litellm_params": {"model": f"openai/{name}", "api_key": "fixture"},
        "model_info": {
            "id": name,
            "mode": mode,
            "supports_reasoning": True,
            "reasoning_effort_levels": levels,
            "input_cost_per_token": input_rate,
            "output_cost_per_token": input_rate * 2,
            "cache_read_input_token_cost": 0.0,
            "cache_creation_input_token_cost": 0.0,
        },
    }


def router_with_tiers(small_levels=BASE, small_name="small"):
    models = [
        deployment("primary", "responses", MAX, 0.000001),
        deployment("secondary", "responses", MAX, 0.000002),
        deployment(small_name, "chat", small_levels, 0.0000005),
        {
            "model_name": "auto",
            "litellm_params": {
                "model": "auto_router/complexity_router",
                "complexity_router_config": {
                    "classifier_type": "heuristic",
                    "tiers": {"SIMPLE": [small_name], "MEDIUM": ["priority"]},
                    "default_model": small_name,
                },
            },
            "model_info": {"id": "auto-router"},
        },
    ]
    group = {
        "group_name": "priority",
        "models": ["primary", "secondary"],
        "routing_strategy": "priority",
        "model_priorities": {"primary": 1, "secondary": 2},
    }
    return litellm.Router(model_list=models, routing_groups=[group]), models


async def discovery_rows(router, deployments, auth, path="/v1/model/info"):
    request = Request({"type": "http", "path": path, "headers": []})
    with (
        patch.object(proxy_server, "llm_router", router),
        patch.object(proxy_server, "llm_model_list", deployments),
        patch.object(proxy_server, "general_settings", {}),
        patch.object(proxy_server, "prisma_client", None),
    ):
        response = await proxy_server.model_info_v1(user_api_key_dict=auth, request=request)
    return json.loads(response.body)["data"]


class ModelGroupDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_opencode_gets_variants_rates_and_matching_mode(self):
        router, deployments = router_with_tiers()
        admin = UserAPIKeyAuth(user_role=LitellmUserRoles.PROXY_ADMIN)
        info = await discovery_rows(router, deployments, admin)
        # OpenCode indexes the first metadata row per model_name.
        rows = {}
        for row in info:
            rows.setdefault(row["model_name"], row["model_info"])

        for name, mode, levels in (("priority", "responses", MAX), ("auto", "chat", BASE)):
            with self.subTest(name=name):
                self.assertEqual(create_model_info_response(name, "openai", llm_router=router)["mode"], mode)
                self.assertEqual(rows[name]["mode"], mode)
                self.assertEqual(rows[name]["reasoning_effort_levels"], levels)
                self.assertEqual(rows[name]["input_cost_per_token"], 0.000002)
                self.assertEqual(rows[name]["output_cost_per_token"], 0.000004)
                self.assertTrue(rows[name]["supports_reasoning"])

        groups = {
            row.model_group: row
            for row in proxy_server.get_model_group_info(router, ["priority", "auto"], model_group=None)
        }
        self.assertEqual(groups["priority"].supported_reasoning_efforts, tuple(MAX))
        self.assertEqual(groups["auto"].supported_reasoning_efforts, tuple(BASE))

    async def test_a_restricted_key_cannot_list_the_group_metadata(self):
        router, deployments = router_with_tiers()
        rows = await discovery_rows(router, deployments, UserAPIKeyAuth(models=["primary"]))
        self.assertEqual({row["model_name"] for row in rows}, {"primary"})

    async def test_the_deployment_listing_keeps_its_original_rows(self):
        router, deployments = router_with_tiers()
        admin = UserAPIKeyAuth(user_role=LitellmUserRoles.PROXY_ADMIN)
        rows = await discovery_rows(router, deployments, admin, path="/model/info")
        self.assertEqual(
            {(row["model_name"], row["model_info"]["id"]) for row in rows},
            {("primary", "primary"), ("secondary", "secondary"), ("small", "small"), ("auto", "auto-router")},
        )

    def test_auto_does_not_invent_variants_for_an_unknown_tier(self):
        router, _ = router_with_tiers(small_levels=None, small_name="unknown-effort-tier")
        self.assertIsNone(router.registry().group("auto").supported_reasoning_efforts)


if __name__ == "__main__":
    unittest.main()
