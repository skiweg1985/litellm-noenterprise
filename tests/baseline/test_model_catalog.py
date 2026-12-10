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

    def run_update(self, upstream, previous, expect=0, release=None, extra=()):
        for name, value in (('upstream.json', upstream), ('previous.json', previous), ('release.json', release or {})):
            (self.root / name).write_text(value if isinstance(value, str) else json.dumps(value))
        catalog = self.root / 'catalog'
        catalog.mkdir(exist_ok=True)
        result = subprocess.run(
            [sys.executable, str(SCRIPT), '--upstream', str(self.root / 'upstream.json'), '--revision', REVISION,
             '--previous', str(self.root / 'previous.json'), '--release', str(self.root / 'release.json'), '--catalog', str(catalog),
             '--report', str(self.root / 'report.json'), *extra], capture_output=True, text=True)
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

    def test_takes_over_every_price_change(self):
        filler = {str(number): model() for number in range(40)}
        cases = ((1e-6, 2e-6, False), (1e-6, 2.1e-6, True), (2e-6, 1e-6, False), (1e-6, 4e-7, True),
                 (1e-6, 0, True), (0, 1e-6, True), (1e-6, None, True), (None, 1e-6, False))
        for old, new, unusual in cases:
            with self.subTest(old=old, new=new):
                entry = lambda cost: model() if cost is None else model(input_cost_per_token=cost)
                catalog, report = self.run_update({**filler, 'a': entry(new)}, {**filler, 'a': entry(old)})
                self.assertEqual(catalog['a'], entry(new))
                self.assertEqual(report['changed_prices'], ['a'])
                self.assertEqual(report['unusual_prices'], ['a'] if unusual else [])

    def test_takes_over_nested_prices(self):
        filler = {str(number): model() for number in range(40)}
        def tiers(*costs):
            return model(tiered_pricing=[{'input_cost_per_token': cost, 'range': [0, 1000]} for cost in costs])
        for new, unusual in ((tiers(5e-6), ['a']), (model(), ['a']), (tiers(1e-6, 2e-6), [])):
            catalog, report = self.run_update({**filler, 'a': new}, {**filler, 'a': tiers(1e-6)})
            self.assertEqual(catalog['a'], new)
            self.assertEqual((report['changed_prices'], report['unusual_prices']), (['a'], unusual))

    def test_takes_over_a_new_expensive_entry(self):
        catalog, _ = self.run_update({'a': model(), 'b': model(input_cost_per_token=0.0032)}, {'a': model()})
        self.assertEqual(catalog['b']['input_cost_per_token'], 0.0032)

    def test_stops_for_unusual_changes_in_more_than_five_percent(self):
        previous = {str(number): model(input_cost_per_token=1e-6) for number in range(40)}
        def changed(number):
            return {name: model(input_cost_per_token=1e-3) if int(name) < number else entry
                    for name, entry in previous.items()}
        message, _ = self.run_update(changed(3), previous, expect=2)
        self.assertIn('3 of 40', message)
        catalog, report = self.run_update(changed(2), previous)
        self.assertEqual((catalog, len(report['unusual_prices'])), (changed(2), 2))
        catalog, _ = self.run_update(changed(3), previous, extra=['--allow-mass-change'])
        self.assertEqual(catalog, changed(3))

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

    def test_rejects_invalid_nested_prices(self):
        cases = (
            (model(tiered_pricing=[{'range': [0, 1000], 'input_cost_per_token': '1e-6'}]),
             'tiered_pricing[0].input_cost_per_token'),
            (model(search_context_cost_per_query={'search_context_size_low': True}),
             'search_context_cost_per_query.search_context_size_low'),
            (model(input_cost_per_token_above_272k_tokens={'rates': [-1]}),
             'input_cost_per_token_above_272k_tokens.rates[0]'),
            (model(output_cost_per_video_clip={'5s': {'720p': None}}),
             'output_cost_per_video_clip.5s.720p'),
            (model(off_peak_pricing={'windows': [{'input_cost_per_token': 'free'}]}),
             'off_peak_pricing.windows[0].input_cost_per_token'),
            (model(scheduled_pricing=[{'effective_at': '2027-02-01T08:00:00Z', 'input_cost_per_token': '1e-6'}]),
             'scheduled_pricing[0].input_cost_per_token'),
            (model(scheduled_pricing=[{'effective_at': '2027-02-01T08:00:00Z', 'output_cost_per_token': -1}]),
             'scheduled_pricing[0].output_cost_per_token'),
            (model(scheduled_pricing=[{'note': 'later'}]), 'scheduled_pricing[0].note'),
        )
        for entry, path in cases:
            with self.subTest(path=path):
                message, _ = self.run_update({'a': entry}, {'a': model()}, expect=2)
                self.assertIn(path, message)
                self.assertFalse((self.root / 'catalog/source.json').exists())
                self.assertFalse((self.root / 'report.json').exists())

    def test_rejects_nested_non_finite_numbers(self):
        for number, message in (('NaN', 'NaN is not allowed'), ('1e9999', 'search_context_size_low')):
            with self.subTest(number=number):
                upstream = ('{"a": {"litellm_provider": "azure", "search_context_cost_per_query": '
                            '{"search_context_size_low": ' + number + '}}}')
                error, _ = self.run_update(upstream, {'a': model()}, expect=2)
                self.assertIn(message, error)

    def test_preserves_off_peak_schedule_and_prices(self):
        entry = model(off_peak_pricing={
            'hours_utc': '13:00-14:00',
            'weekday_timezone': 'Asia/Shanghai',
            'windows': [{'hours_utc': ['00:00-01:00'], 'weekdays': ['Saturday', 7]}],
            'input_cost_per_token': 0,
            'output_cost_per_token': 1e-6,
        })
        catalog, _ = self.run_update({'a': entry}, {'a': model()})
        self.assertEqual(catalog['a'], entry)

    def test_preserves_scheduled_prices(self):
        entry = model(scheduled_pricing=[{
            'effective_at': '2027-02-01T08:00:00Z',
            'source': 'https://provider.example/pricing',
            'input_cost_per_token': 2.5e-6,
            'output_cost_per_token': 7.5e-6,
        }])
        catalog, _ = self.run_update({'a': entry}, {'a': model()})
        self.assertEqual(catalog['a'], entry)

    def test_same_input_gives_the_same_bytes_and_is_stable(self):
        upstream = {'b': model(input_cost_per_token=5e-6), 'a': model(note='ü')}
        previous = {'a': model(), 'b': model(input_cost_per_token=3e-6), 'gone': model()}
        upstream.update({str(number): model() for number in range(20)})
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
