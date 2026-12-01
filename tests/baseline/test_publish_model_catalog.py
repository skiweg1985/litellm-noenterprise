"""Exercise the publication CLI against an isolated origin and synthetic catalogs."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[2] / 'scripts'
CATALOG = 'model_prices_and_context_window.json'
BRANCH = 'refs/heads/model-catalog'


class PublicationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1',
                        MODEL_CATALOG_PAUSE_PUBLISHING='false')
        self.git('init', '-b', 'main')
        self.git('init', '--bare', 'remote.git')
        self.git('remote', 'add', 'origin', 'remote.git')
        self.git('config', 'user.name', 'Fixture')
        self.git('config', 'user.email', 'fixture@example.test')
        (self.root / 'catalog').mkdir()
        self.bundled = self.root / 'catalog' / CATALOG
        self.bundled.write_text('{"fixture": {"litellm_provider": "test"}}')
        self.git('add', 'catalog')
        self.git('commit', '-m', 'Fixture main')
        self.git('push', 'origin', 'main')
        self.directory = self.root / 'checked'

    def command(self, *args, check=True):
        return subprocess.run(args, cwd=self.root, env=self.env, check=check, capture_output=True)

    def git(self, *args):
        return self.command('git', *args).stdout

    def cli(self, operation, *args, check=True):
        return self.command(sys.executable, SCRIPTS / 'publish_model_catalog.py', operation,
                            self.directory, *args, check=check)

    def candidate(self, model):
        self.cli('snapshot', 'previous.json')
        catalog = json.loads(self.bundled.read_bytes())
        catalog[model] = {'litellm_provider': 'test'}
        (self.root / 'upstream.json').write_text(json.dumps(catalog))
        self.command(sys.executable, SCRIPTS / 'update_model_catalog.py', '--upstream', 'upstream.json',
                     '--revision', 'a' * 40, '--previous', 'previous.json', '--release', self.bundled,
                     '--catalog', self.directory, '--report', self.directory / 'report.json')
        return self.cli('fingerprint').stdout.decode().strip()

    def tip(self):
        return self.git('--git-dir=remote.git', 'rev-parse', BRANCH).decode().strip()

    def test_initial_publish_noop_and_append(self):
        digest = self.candidate('new')
        self.assertEqual((self.root / 'previous.json').read_bytes(), self.bundled.read_bytes())
        self.cli('publish', digest)
        first = self.tip()
        self.assertEqual(self.git('rev-list', '--parents', '-1', first).decode().split(), [first])
        self.assertEqual(self.command('git', 'merge-base', 'HEAD', first, check=False).returncode, 1)
        names = {CATALOG, 'source.json', 'report.json'}
        self.assertEqual(set(self.git('ls-tree', '--name-only', first).decode().splitlines()), names)
        for name in names:
            self.assertEqual(self.git('show', f'{first}:{name}'), (self.directory / name).read_bytes())
        self.cli('publish', self.candidate('new'))
        self.assertEqual((self.root / 'previous.json').read_bytes(), self.git('show', f'{first}:{CATALOG}'))
        self.assertEqual(self.tip(), first)
        self.cli('publish', self.candidate('other'))
        self.assertEqual(self.git('rev-parse', self.tip() + '^').decode().strip(), first)

    def test_tampering_and_pause_do_not_publish(self):
        digest = self.candidate('new')
        for path in self.directory.iterdir():
            with self.subTest(file=path.name):
                original = path.read_bytes()
                path.write_bytes(original + b' ')
                self.assertNotEqual(self.cli('publish', digest, check=False).returncode, 0)
                path.write_bytes(original)
        self.env['MODEL_CATALOG_PAUSE_PUBLISHING'] = 'true'
        self.cli('publish', digest)
        self.assertFalse(self.git('ls-remote', 'origin', BRANCH))

    def test_refuses_stale_candidate(self):
        digest = self.candidate('new')
        self.cli('publish', digest)
        first = self.tip()
        self.assertNotEqual(self.cli('publish', digest, check=False).returncode, 0)
        self.assertEqual(self.tip(), first)
        digest = self.candidate('other')
        competing = self.git('commit-tree', f'{first}^{{tree}}', '-p', first, '-m', 'Revert fixture').decode().strip()
        self.git('push', 'origin', f'{competing}:{BRANCH}')
        self.assertNotEqual(self.cli('publish', digest, check=False).returncode, 0)
        self.assertEqual(self.tip(), competing)

    def test_creation_race_during_push(self):
        digest = self.candidate('new')
        hook = self.root / '.git/hooks/pre-push'
        hook.write_text(f'#!/bin/sh\ngit --git-dir=remote.git update-ref {BRANCH} refs/heads/main\n')
        hook.chmod(0o755)
        self.assertNotEqual(self.cli('publish', digest, check=False).returncode, 0)
        self.assertEqual(self.tip(), self.git('rev-parse', 'main').decode().strip())

    def test_refuses_branch_that_shares_history_with_main(self):
        self.bundled.rename(self.root / CATALOG)
        self.git('add', '-A', 'catalog', CATALOG)
        self.git('commit', '-m', 'Fixture catalog on code history')
        self.git('push', 'origin', f'HEAD:{BRANCH}')
        self.git('restore', '--source=HEAD^', '--worktree', 'catalog')
        digest = self.candidate('new')
        tip = self.tip()
        self.assertNotEqual(self.cli('publish', digest, check=False).returncode, 0)
        self.assertEqual(self.tip(), tip)
