"""Acceptance tests for the Rust crate notice collection shipped with the image."""
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/collect_crate_notices.py'


class CrateNoticeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.packages, self.nodes = [], []
        self.add('bridge', None, deps=[('dep', None), ('builder', 'build'), ('tester', 'dev')])
        self.add('dep', 'MIT OR Apache-2.0', files={'LICENSE-MIT': b'Copyright dep author\n', 'src/lib.rs': b'fn main() {}'})
        self.add('builder', 'Apache-2.0', files={'LICENSE': b'Apache fixture\n'})
        self.add('tester', 'GPL-3.0-only', files={'COPYING': b'GPL fixture\n'})

    def add(self, name, license, deps=(), files=None):
        directory = self.root / 'registry' / name
        directory.mkdir(parents=True)
        for relative, content in (files or {}).items():
            (directory / relative).parent.mkdir(parents=True, exist_ok=True)
            (directory / relative).write_bytes(content)
        pid = f'{name} 1.0.0'
        self.packages.append({'id': pid, 'name': name, 'version': '1.0.0', 'license': license,
                              'source': None if license is None else 'registry+https://github.com/rust-lang/crates.io-index',
                              'manifest_path': str(directory / 'Cargo.toml'), 'authors': [], 'repository': None})
        self.nodes.append({'id': pid, 'deps': [{'pkg': f'{dep} 1.0.0', 'dep_kinds': [{'kind': kind}]} for dep, kind in deps]})

    def collect(self, name='notices'):
        metadata = self.root / 'metadata.json'
        metadata.write_text(json.dumps({'packages': self.packages, 'resolve': {'nodes': self.nodes}}))
        return subprocess.run([sys.executable, str(SCRIPT), '--metadata', str(metadata), '--root', 'bridge',
                               '--output', str(self.root / name)], capture_output=True, text=True)

    def test_collects_notices_of_linked_crates_without_code_or_dev_dependencies(self):
        result = self.collect()
        self.assertEqual(result.returncode, 0, result.stderr)
        output = self.root / 'notices'
        manifest = json.loads((output / 'manifest.json').read_text())
        self.assertEqual([p['name'] for p in manifest['packages']], ['builder', 'dep'])
        self.assertEqual((output / 'crates/dep-1.0.0/LICENSE-MIT').read_bytes(), b'Copyright dep author\n')
        self.assertFalse((output / 'crates/dep-1.0.0/src/lib.rs').exists())
        self.assertEqual(manifest['files']['crates/builder-1.0.0/LICENSE'], hashlib.sha256(b'Apache fixture\n').hexdigest())
        self.assertEqual(self.collect('repeat').returncode, 0)
        self.assertEqual((output / 'manifest.json').read_bytes(), (self.root / 'repeat/manifest.json').read_bytes())

    def test_rejects_unreviewed_license_in_linked_crate(self):
        self.nodes[0]['deps'].append({'pkg': 'tester 1.0.0', 'dep_kinds': [{'kind': None}]})
        result = self.collect()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('tester 1.0.0: GPL-3.0-only', result.stderr)

    def test_marks_crates_without_notice_document_for_review(self):
        self.add('bare', 'MIT')
        self.nodes[0]['deps'].append({'pkg': 'bare 1.0.0', 'dep_kinds': [{'kind': None}]})
        result = self.collect()
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((self.root / 'notices/manifest.json').read_text())
        bare = next(p for p in manifest['packages'] if p['name'] == 'bare')
        self.assertEqual(bare['files'], [])
        self.assertIsNotNone(bare['review'])


if __name__ == '__main__':
    unittest.main()
