"""Run the report CLI with a recorded, paginated GitHub API response."""
import json
import os
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

COMMAND = Path(__file__).resolve().parents[2] / 'scripts/report_model_catalog.py'
MARKER = '<!-- model-catalog-workflow:v1 -->'


class ReportTests(unittest.TestCase):
    def test_issue_lifecycle(self):
        marker_copy = {'user': {'login': 'fixture'}, 'number': 4, 'body': MARKER + '\nfixture', 'state': 'open'}
        unrelated = dict(marker_copy, user={'login': 'github-actions[bot]'}, body='unrelated fixture')
        pages = [[marker_copy, unrelated], []]
        endpoint = 'repos/example/fixture/issues'
        writes = []

        def read(args):
            self.assertEqual(args, ['gh', 'api', '--paginate', '--slurp',
                                    endpoint + '?creator=github-actions%5Bbot%5D&state=all&per_page=100'])
            return json.dumps(pages).encode()

        def write(args, input, check):
            method, url = args[4:6]
            self.assertEqual(args, ['gh', 'api', '--silent', '-X', method, url, '--input', '-'])
            self.assertTrue(check)
            fields = json.loads(input)
            if method == 'POST':
                self.assertEqual(url, endpoint)
                pages[1].append(dict(number=12, state='open', user={'login': 'github-actions[bot]'}, **fields))
            else:
                self.assertEqual((method, url), ('PATCH', endpoint + '/12'))
                pages[1][0].update(fields)
            writes.append(method)

        def report(status):
            with patch.object(sys, 'argv', [str(COMMAND), status]), patch.dict(os.environ, {
                'GITHUB_REPOSITORY': 'example/fixture', 'GITHUB_RUN_ID': '10', 'UNTRUSTED_OUTPUT': 'fixture-marker',
            }), patch('subprocess.check_output', side_effect=read), patch('subprocess.run', side_effect=write):
                runpy.run_path(str(COMMAND), run_name='__main__')

        report('healthy')
        self.assertEqual(writes, [])
        report('upstream')
        report('prices')
        issue = pages[1][0]
        self.assertEqual(issue['body'], MARKER + '\nToo many known entries have unusual price changes.\n\n'
                         '[Workflow run](https://github.com/example/fixture/actions/runs/10)')
        report('healthy')
        self.assertEqual(issue['state'], 'closed')
        report('healthy')
        report('image')
        self.assertEqual(issue['state'], 'open')
        self.assertEqual(writes, ['POST', 'PATCH', 'PATCH', 'PATCH'])
