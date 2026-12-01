#!/usr/bin/env python3
"""Reconcile the workflow's failure issue using fixed, public status messages."""
import argparse
import json
import os
import subprocess

MARKER = '<!-- model-catalog-workflow:v1 -->'
TITLE = 'Model catalog check failed'
BOT = 'github-actions[bot]'
MESSAGES = {
    'upstream': 'Could not retrieve the upstream revision or catalog.',
    'validation': 'Catalog validation failed.',
    'prices': 'Too many known entries have unusual price changes.',
    'image': 'The candidate image build or catalog tests failed.',
    'check': 'The catalog check did not complete successfully.',
    'publish': 'The checked catalog could not be published.',
    'healthy': 'The model catalog check recovered.',
}


def reconcile(status, repository, run_id):
    endpoint = f'repos/{repository}/issues'
    pages = json.loads(subprocess.check_output([
        'gh', 'api', '--paginate', '--slurp', endpoint + '?creator=github-actions%5Bbot%5D&state=all&per_page=100']))
    issue = next((item for page in pages for item in page
                  if 'pull_request' not in item and item['user']['login'] == BOT
                  and (item['body'] or '').startswith(MARKER + '\n')), None)
    healthy = status == 'healthy'
    if healthy and (not issue or issue['state'] == 'closed'):
        return
    body = f'{MARKER}\n{MESSAGES[status]}\n\n[Workflow run](https://github.com/{repository}/actions/runs/{run_id})'
    fields = {'title': TITLE, 'body': body}
    if issue:
        endpoint += f'/{int(issue["number"])}'
        fields['state'] = 'closed' if healthy else 'open'
    subprocess.run(['gh', 'api', '--silent', '-X', 'PATCH' if issue else 'POST', endpoint, '--input', '-'],
                   input=json.dumps(fields).encode(), check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('status', choices=MESSAGES)
    reconcile(parser.parse_args().status, os.environ['GITHUB_REPOSITORY'], int(os.environ['GITHUB_RUN_ID']))
