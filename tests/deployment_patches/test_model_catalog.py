"""The shipped model catalog as the installed proxy reads it."""
import hashlib
from importlib.resources import files
import json
import os
from pathlib import Path
import unittest

import litellm
from litellm import Router
from litellm.litellm_core_utils.get_model_cost_map import get_model_cost_map_source_info
from litellm.types.utils import ModelResponse, Usage

AZURE, CHATGPT = "azure/gpt-6.2-astra", "chatgpt/gpt-6.2-astra"


def deployment(group, model, number=0, **params):
    return {"model_name": group, "model_info": {"id": f"{group}-{number}"},
            "litellm_params": {"model": model, "api_key": "test", "api_base": "http://localhost", **params}}


@unittest.skipUnless(os.getenv('CHECKED_CATALOG_DIR'), 'requires an independently checked candidate')
class CandidateCatalogTests(unittest.TestCase):
    def test_installed_candidate(self):
        candidate = Path(os.environ['CHECKED_CATALOG_DIR'])
        expected = (candidate / 'model_prices_and_context_window.json').read_bytes()
        source = json.loads((candidate / 'source.json').read_bytes())
        self.assertEqual(hashlib.sha256(expected).hexdigest(), source['catalog_sha256'])
        installed = files('litellm').joinpath('model_prices_and_context_window_backup.json').read_bytes()
        self.assertTrue(installed == expected, 'installed catalog differs from checked bytes')
        from litellm.rust_bridge import _native
        self.assertTrue(_native.bundled_model_cost_map() == expected, 'native catalog differs from checked bytes')
        info = get_model_cost_map_source_info()
        self.assertEqual(info['source'], 'local')
        revision = hashlib.sha1(b'blob %d\0' % len(expected) + expected, usedforsecurity=False).hexdigest()
        self.assertEqual(info['source_revision'], revision)
        entry = json.loads(expected)[AZURE]
        model = litellm.get_model_info(AZURE)
        for field in ('input_cost_per_token', 'output_cost_per_token', 'mode'):
            self.assertEqual(model[field], entry[field])


@unittest.skipUnless(os.getenv('CANDIDATE_CATALOG_URL'), 'requires a served candidate')
class RuntimeCandidateCatalogTests(unittest.TestCase):
    """The candidate as a running gateway loads it from the publication URL."""

    def test_loads_the_candidate_at_runtime(self):
        candidate = Path(os.environ['CHECKED_CATALOG_DIR'])
        expected = (candidate / 'model_prices_and_context_window.json').read_bytes()
        source = json.loads((candidate / 'source.json').read_bytes())
        self.assertEqual(hashlib.sha256(expected).hexdigest(), source['catalog_sha256'])
        info = get_model_cost_map_source_info()
        self.assertEqual((info['source'], info['url'], info['fallback_reason']),
                         ('remote', os.environ['CANDIDATE_CATALOG_URL'], None))
        revision = hashlib.sha1(b'blob %d\0' % len(expected) + expected, usedforsecurity=False).hexdigest()
        self.assertEqual(info['source_revision'], revision)
        catalog = json.loads(expected)
        # The fallback rules are not a model entry; LiteLLM keeps them apart from the model map.
        missing = sorted(name for name in catalog if name not in litellm.model_cost and name != 'fallback_generalizations')
        self.assertEqual(missing, [], 'entries of the candidate missing after loading')
        entry = catalog[AZURE]
        model = litellm.get_model_info(AZURE)
        for field in ('input_cost_per_token', 'output_cost_per_token', 'mode'):
            self.assertEqual(model[field], entry[field])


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
