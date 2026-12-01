#!/usr/bin/env python3
"""Alert when model-catalog.yml on main has not succeeded in three days."""
import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from urllib.request import urlopen


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--api-url', default='https://api.github.com')
    args = parser.parse_args()
    runs_url = (args.api_url.rstrip('/') + '/repos/skiweg1985/litellm-noenterprise'
                '/actions/workflows/model-catalog.yml/runs')
    successes = []
    try:
        for event in ('schedule', 'workflow_dispatch'):
            with urlopen(f'{runs_url}?branch=main&status=success&event={event}&per_page=1', timeout=15) as response:
                runs = json.load(response)['workflow_runs']
            if runs:
                successes.append(datetime.fromisoformat(runs[0]['updated_at'].replace('Z', '+00:00')))
        if not successes:
            print('WARNING: no successful catalog check on main')
            return 1
        latest = max(successes)
        stale = datetime.now(timezone.utc) - latest >= timedelta(days=3)
    except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
        print(f'UNKNOWN: could not read catalog workflow status ({type(error).__name__})', file=sys.stderr)
        return 2
    print(f'{"WARNING" if stale else "OK"}: last successful catalog check: {latest.isoformat()}')
    return int(stale)


if __name__ == '__main__':
    sys.exit(main())
