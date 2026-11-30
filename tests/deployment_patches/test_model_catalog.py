"""The shipped model catalog as the installed proxy reads it."""
import unittest

import litellm
from litellm import Router
from litellm.litellm_core_utils.get_model_cost_map import get_model_cost_map_source_info
from litellm.types.utils import ModelResponse, Usage

AZURE, CHATGPT = "azure/gpt-6.2-astra", "chatgpt/gpt-6.2-astra"


def deployment(group, model, number=0, **params):
    return {"model_name": group, "model_info": {"id": f"{group}-{number}"},
            "litellm_params": {"model": model, "api_key": "test", "api_base": "http://localhost", **params}}


class ModelCatalogTests(unittest.TestCase):
    def test_uses_the_bundled_catalog(self):
        self.assertEqual(get_model_cost_map_source_info()["source"], "local")

    def test_effort_levels(self):
        router = Router(model_list=[
            deployment("azure", AZURE), deployment("subscription", CHATGPT),
            deployment("mixed", AZURE), deployment("mixed", CHATGPT, 1),
        ])
        expected = {"azure": ["low", "medium", "high", "xhigh"],
                    "subscription": ["low", "medium", "high", "xhigh", "max"],
                    "mixed": ["low", "medium", "high", "xhigh"]}
        for group, levels in expected.items():
            with self.subTest(group=group):
                info = router.registry().group(group)
                self.assertEqual(list(info.supported_reasoning_efforts), levels)

    def test_azure_price_with_the_surcharge_above_272k(self):
        for tokens, expected in ((100_000, 0.84), (300_000, 4.86)):
            usage = Usage(prompt_tokens=tokens, completion_tokens=1000, total_tokens=tokens + 1000)
            cost = litellm.completion_cost(
                completion_response=ModelResponse(model="gpt-6.2-astra", usage=usage),
                model=AZURE, custom_llm_provider="azure")
            self.assertAlmostEqual(cost, expected, places=6)


if __name__ == "__main__":
    unittest.main()
