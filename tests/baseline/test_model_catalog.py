"""Acceptance tests for the model catalog command and the shipped catalog."""
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts/update_model_catalog.py'
REVISION = 'a' * 40


def model(**fields):
    return {'litellm_provider': 'azure', **fields}


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def run_update(self, upstream, previous, approvals=None, expect=0, release=None):
        for name, value in (('upstream.json', upstream), ('previous.json', previous), ('release.json', release or {})):
            (self.root / name).write_text(value if isinstance(value, str) else json.dumps(value))
        catalog = self.root / 'catalog'
        catalog.mkdir(exist_ok=True)
        if approvals is not None:
            (catalog / 'approvals.json').write_text(json.dumps({'approvals': approvals}))
        result = subprocess.run(
            [sys.executable, str(SCRIPT), '--upstream', str(self.root / 'upstream.json'), '--revision', REVISION,
             '--previous', str(self.root / 'previous.json'), '--release', str(self.root / 'release.json'), '--catalog', str(catalog),
             '--report', str(self.root / 'report.json')], capture_output=True, text=True)
        self.assertEqual(result.returncode, expect, result.stderr)
        self.output = catalog / 'model_prices_and_context_window.json'
        if expect:
            self.assertFalse(self.output.exists())
            return result.stderr, None
        return json.loads(self.output.read_text()), json.loads((self.root / 'report.json').read_text())

    def test_adds_new_entries_and_skips_aliases(self):
        catalog, report = self.run_update({'a': model(), 'b': model(), 'c': {'alias_of': 'b'}}, {'a': model()})
        self.assertEqual(set(catalog), {'a', 'b'})
        self.assertEqual((report['added'], report['skipped_aliases']), (['b'], ['c']))

    def test_takes_over_moderate_price_changes_up_to_factor_two(self):
        for old, new in ((1e-6, 2e-6), (2e-6, 1e-6), (3e-6, 3.5e-6)):
            catalog, report = self.run_update({'a': model(input_cost_per_token=new)}, {'a': model(input_cost_per_token=old)})
            self.assertEqual(catalog['a']['input_cost_per_token'], new)
            self.assertEqual((report['held'], report['changed_prices']), ([], ['a']))

    def test_holds_only_the_suspicious_entry(self):
        for old, new in ((1e-6, 2.1e-6), (1e-6, 4e-7), (1e-6, 0), (0, 1e-6), (1e-6, None)):
            with self.subTest(old=old, new=new):
                changed = model(mode='chat') if new is None else model(mode='chat', input_cost_per_token=new)
                previous = {'a': model(input_cost_per_token=old), 'b': model()}
                catalog, report = self.run_update({'a': changed, 'b': model(mode='chat')}, previous)
                self.assertEqual(catalog['a'], previous['a'])
                self.assertEqual(catalog['b'], model(mode='chat'))
                self.assertEqual([item['model'] for item in report['held']], ['a'])

    def test_an_approval_covers_exactly_one_change(self):
        previous = {'a': model(input_cost_per_token=1e-6)}
        approvals = [{'model': 'a', 'field': 'input_cost_per_token', 'old': 1e-6, 'new': 3e-6}]
        catalog, report = self.run_update({'a': model(input_cost_per_token=3e-6)}, previous, approvals)
        self.assertEqual(catalog['a']['input_cost_per_token'], 3e-6)
        self.assertEqual(report['held'], [])
        catalog, report = self.run_update({'a': model(input_cost_per_token=4e-6)}, previous, approvals)
        self.assertEqual(catalog, previous)
        self.assertEqual(report['held'][0]['new'], 4e-6)

    def test_holds_changes_inside_nested_prices(self):
        def tiers(*costs):
            return model(tiered_pricing=[{'input_cost_per_token': cost, 'range': [0, 1000]} for cost in costs])
        for upstream in (tiers(5e-6), tiers(1e-6, 2e-6), model()):
            catalog, report = self.run_update({'a': upstream}, {'a': tiers(1e-6)})
            self.assertEqual(catalog['a'], tiers(1e-6))
            self.assertTrue(report['held'])

    def test_keeps_removed_entries(self):
        previous = {str(number): model(input_cost_per_token=1e-6) for number in range(40)}
        upstream = {name: entry for name, entry in previous.items() if name != '7'}
        catalog, report = self.run_update(upstream, previous)
        self.assertEqual(catalog, previous)
        self.assertEqual(report['kept'], ['7'])

    def test_keeps_the_previous_state_when_an_entry_becomes_an_alias(self):
        previous = {'a': model(input_cost_per_token=1e-6)}
        catalog, _ = self.run_update({'a': {'alias_of': 'b'}, 'b': model()}, previous)
        self.assertEqual(catalog['a'], previous['a'])

    def test_skips_new_entries_with_an_excessive_token_price(self):
        catalog, report = self.run_update({'a': model(), 'b': model(input_cost_per_token=0.0032)}, {'a': model()})
        self.assertEqual(set(catalog), {'a'})
        self.assertEqual(report['held'][0]['model'], 'b')

    def test_keeps_the_rules_of_the_release(self):
        rules = {'rules': [{'name': 'release'}]}
        catalog, _ = self.run_update({'a': model(), 'fallback_generalizations': {'rules': []}},
                                     {'a': model(), 'fallback_generalizations': {'rules': ['old']}},
                                     release={'fallback_generalizations': rules})
        self.assertEqual(catalog['fallback_generalizations'], rules)

    def test_writes_nothing_for_invalid_input(self):
        previous = {str(number): model() for number in range(40)}
        cases = ('{"a":', '[]', '{"a": {"litellm_provider": "azure", "input_cost_per_token": NaN}}',
                 '{"a": {}, "a": {}}', {'a': {}}, {**previous, 'a': []}, {**previous, 'a': model(input_cost_per_token=-1)},
                 {**previous, 'a': model(input_cost_per_token='1')}, {**previous, 'a': model(input_cost_per_token=True)},
                 dict(list(previous.items())[:37]))
        for upstream in cases:
            with self.subTest(upstream=str(upstream)[:60]):
                self.run_update(upstream, previous, expect=2)

    def test_malformed_approvals_write_nothing(self):
        self.run_update({'a': model()}, {'a': model()}, [{'model': 'a'}], expect=2)

    def test_same_input_gives_the_same_bytes_and_is_stable(self):
        upstream = {'b': model(input_cost_per_token=5e-6), 'a': model(note='ü')}
        previous = {'a': model(), 'b': model(input_cost_per_token=1e-6)}
        catalog, _ = self.run_update(upstream, previous)
        first = self.output.read_bytes()
        self.run_update(upstream, previous)
        self.assertEqual(self.output.read_bytes(), first)
        self.run_update(upstream, catalog)
        self.assertEqual(self.output.read_bytes(), first)


class ShippedCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = (ROOT / 'catalog/model_prices_and_context_window.json').read_bytes()
        cls.catalog = json.loads(cls.data)
        cls.release = json.loads((ROOT / 'upstream/litellm/model_prices_and_context_window.json').read_text())

    def test_matches_its_recorded_hash(self):
        source = json.loads((ROOT / 'catalog/source.json').read_text())
        self.assertEqual(hashlib.sha256(self.data).hexdigest(), source['catalog_sha256'])

    def test_contains_every_release_entry_and_the_release_rules(self):
        self.assertEqual([name for name, entry in self.release.items()
                          if name not in self.catalog and 'alias_of' not in entry], [])
        self.assertEqual(self.catalog['fallback_generalizations'], self.release['fallback_generalizations'])

    def test_contains_gpt_6_2_and_no_aliases(self):
        for name in ('azure/gpt-6.2-astra', 'azure/gpt-6.2-sol', 'chatgpt/gpt-6.2-astra', 'chatgpt/gpt-6.2-sol'):
            self.assertIn(name, self.catalog)
        self.assertEqual([name for name, entry in self.catalog.items() if 'alias_of' in entry], [])


if __name__ == '__main__':
    unittest.main()
