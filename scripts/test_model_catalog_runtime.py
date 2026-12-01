#!/usr/bin/env python3
"""Test catalog startup and cross-worker reload using an installed proxy image."""
import argparse
import hashlib
import json
import subprocess
import tempfile
import time
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / 'catalog/model_prices_and_context_window.json'
DATABASE = 'postgresql://fixture:fixture-only@db:5432/litellm'
KEY = 'sk-catalog-fixture-only-not-a-real-master-key'
SOURCE = '/model/cost_map/source'
MAP = '/public/litellm_model_cost_map'
SCHEDULE = '/schedule/model_cost_map_reload'
RELOAD = '/reload/model_cost_map'
MODEL = 'openai/catalog-fixture-0'


def docker(*args, check=True):
    return subprocess.run(['docker', *args], check=check, stdout=subprocess.PIPE, text=True).stdout.strip()


def wait_for(description, check, timeout=150):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(1)
    raise RuntimeError(f'Timed out waiting for {description}')


def blob(body):
    return hashlib.sha1(b'blob %d\0' % len(body) + body).hexdigest()


def fixtures(directory):
    (directory / 'config.yaml').write_text(f'model_list: []\ngeneral_settings:\n  master_key: {KEY}\n')
    (directory / 'invalid').write_text('{')
    count = len(json.loads(CATALOG.read_bytes()))
    revisions = {}
    for version in (1, 2):
        entry = {'litellm_provider': 'openai', 'mode': 'chat', 'input_cost_per_token': version / 1000}
        body = json.dumps({f'openai/catalog-fixture-{i}': entry for i in range(count)}).encode()
        (directory / str(version)).write_bytes(body)
        revisions[version] = blob(body)
    return revisions


# Keep every probe inside the isolated network. Return only the fixture price
# when checking the active map rather than copying thousands of entries out.
PROBE = '''
import json, sys, urllib.error, urllib.request
url, method, key, model = sys.argv[1:]
request = urllib.request.Request(url, method=method, headers={'Authorization': 'Bearer ' + key})
try:
    with urllib.request.urlopen(request, timeout=12) as response:
        data = json.load(response)
        if model:
            data = data.get(model, {}).get('input_cost_per_token')
        print(json.dumps([response.status, data]))
except urllib.error.HTTPError as error:
    print(json.dumps([error.code, None]))
except OSError:
    print('[0, null]')
'''


def verify(image, directory):
    network = 'catalog-test-' + uuid.uuid4().hex[:12]
    names = []
    revisions = fixtures(directory)
    bundled = blob(CATALOG.read_bytes())
    mount = f'{directory}:/fixture:ro'

    def start(name, *args):
        full = network + '-' + name
        names.append(full)
        docker('run', '-d', '--name', full, '--network', network, '--network-alias', name, *args)

    def mode(value):
        temp = directory / 'next'
        temp.write_text(value)
        temp.replace(directory / 'mode')

    def request(worker, path, method='GET', expected=200):
        status, data = json.loads(docker('exec', network + '-origin', 'python', '-c', PROBE,
                                         f'http://{worker}:4000{path}', method, KEY, MODEL if path == MAP else ''))
        if expected is not None and status != expected:
            raise RuntimeError(f'{worker} {method} {path}: expected HTTP {expected}, got {status}')
        return data

    def proxy(worker, port, db=False):
        url = f'http://origin:{port}/catalog.json'
        start(worker, '-v', mount, '-e', 'LITELLM_LOCAL_MODEL_COST_MAP=False', '-e',
              'LITELLM_MODEL_COST_MAP_URL=' + url, *(['-e', 'DATABASE_URL=' + DATABASE] if db else []),
              image, '--config', '/fixture/config.yaml', *(['--use_prisma_db_push'] if db else []))
        wait_for(worker + ' source endpoint', lambda: request(worker, SOURCE, expected=None))
        return url

    docker('network', 'create', '--internal', network)
    try:
        start('origin', '-v', mount, '-v', f'{ROOT}/tests/model_catalog/catalog_server.py:/server.py:ro',
              '--entrypoint', 'python', image, '/server.py')
        for case, reason in [('404', 'HTTP 404'), ('timeout', 'ReadTimeout'), ('refused', 'ConnectError'),
                             ('invalid', 'invalid JSON')]:
            mode(case)
            worker = 'boot-' + case
            url = proxy(worker, 8081 if case == 'refused' else 8080)
            info = request(worker, SOURCE)
            assert info['source'] == 'local' and info['source_revision'] == bundled, (case, info)
            assert info['url'] == url and reason in info['fallback_reason'], (case, info)
            docker('rm', '-fv', names.pop())
            print('PASS: bundled startup on', case, flush=True)

        start('db', '-e', 'POSTGRES_USER=fixture', '-e', 'POSTGRES_PASSWORD=fixture-only',
              '-e', 'POSTGRES_DB=litellm', 'postgres:17-alpine')
        wait_for('PostgreSQL', lambda: 'accepting connections' in docker('exec', names[-1], 'pg_isready',
                                                                         '-U', 'fixture', check=False))
        docker('run', '--rm', '--network', network, '-e', 'DATABASE_URL=' + DATABASE, '--entrypoint',
               'prisma', image, 'db', 'push', '--schema=/app/schema.prisma', '--skip-generate')
        mode('1')
        # Two separately addressable single-worker processes share the scheduler DB;
        # repeated probes through a load balancer could all hit the same process.
        workers = ('worker-a', 'worker-b')
        for worker in workers:
            url = proxy(worker, 8080, db=True)
            info = request(worker, SOURCE)
            assert info['source'] == 'remote' and info['url'] == url and info['source_revision'] == revisions[1], info
            assert request(worker, MAP) == 0.001
        mode('invalid')
        request('worker-a', RELOAD, 'POST', 502)
        for worker in workers:
            assert request(worker, SOURCE)['source_revision'] == revisions[1]
            assert request(worker, MAP) == 0.001
        mode('2')
        assert request('worker-a', RELOAD, 'POST')['source_revision'] == revisions[2]
        for worker in workers:
            wait_for(worker + ' to adopt revision 2', lambda: request(worker, SOURCE)['source_revision'] == revisions[2])
            assert request(worker, MAP) == 0.002
        request('worker-a', SCHEDULE + '?hours=6', 'POST')
        status = request('worker-b', SCHEDULE + '/status')
        assert status['scheduled'] and status['interval_hours'] == 6, status
        print('PASS: remote startup, failed reload retention, two-worker price update and six-hour schedule')
    finally:
        if names:
            docker('rm', '-fv', *names, check=False)
        docker('network', 'rm', network, check=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image')
    with tempfile.TemporaryDirectory(prefix='catalog-fixture-') as tmp:
        directory = Path(tmp)
        directory.chmod(0o755)  # The proxy runs as an unprivileged user.
        verify(parser.parse_args().image, directory)
