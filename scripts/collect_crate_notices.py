#!/usr/bin/env python3
"""Collect license notices of the registry crates linked into the native LiteLLM extension.

Reads `cargo metadata --format-version 1` output, walks the normal and build
dependencies of one root package, and copies each crate's license, copyright,
and notice documents. Only notice documents are copied, never crate code.
"""
import argparse
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

# Permissive licenses reviewed for the native extension (docs/upstream.md, "License rule").
ACCEPTED = {
    '0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0', 'CC0-1.0',
    'CDLA-Permissive-2.0', 'ISC', 'MIT', 'MIT-0', 'Unicode-3.0', 'Unlicense', 'Zlib',
}
EXCEPTIONS = {'LLVM-exception'}
NOTICE = re.compile(r'^(licen[cs]e|copying|copyright|notice|authors|patents|unlicense)([-_.].*)?$', re.I)


def notice_files(directory: Path) -> list[Path]:
    """Top-level notice documents plus files in a LICENSES/ or license/ directory."""
    found = [p for p in directory.iterdir() if p.is_file() and NOTICE.match(p.name)]
    for sub in directory.iterdir():
        if sub.is_dir() and sub.name.lower() in {'licenses', 'license', 'licences'}:
            found += [p for p in sub.rglob('*') if p.is_file()]
    return sorted(found)


def unaccepted(expression: str | None) -> set[str]:
    """License identifiers outside the accepted set; every identifier must be accepted."""
    if not expression:
        return {'<none>'}
    tokens = re.findall(r'[A-Za-z0-9.+-]+', expression.replace('/', ' OR '))
    return {t for t in tokens if t not in {'AND', 'OR', 'WITH'} and t not in ACCEPTED | EXCEPTIONS}


def reachable(metadata: dict, root_name: str) -> list[str]:
    nodes = {node['id']: node for node in metadata['resolve']['nodes']}
    packages = {package['id']: package for package in metadata['packages']}
    roots = [pid for pid, package in packages.items() if package['name'] == root_name and package['source'] is None]
    if len(roots) != 1:
        raise SystemExit(f'Root package {root_name!r} not found once in the workspace')
    seen, stack = set(), roots[:]
    while stack:
        current = stack.pop()
        if current in seen:
            continue
        seen.add(current)
        for dep in nodes[current]['deps']:
            if any(kind['kind'] in (None, 'build') for kind in dep['dep_kinds']):
                stack.append(dep['pkg'])
    return sorted(seen)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--metadata', required=True, help='cargo metadata JSON file')
    parser.add_argument('--root', required=True, help='workspace package whose dependencies are collected')
    parser.add_argument('--output', required=True)
    args = parser.parse_args()

    metadata = json.loads(Path(args.metadata).read_text())
    packages = {package['id']: package for package in metadata['packages']}
    output = Path(args.output)
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f'Output directory {output} is not empty')
    output.mkdir(parents=True, exist_ok=True)

    entries, files, missing, rejected = [], {}, [], []
    for pid in reachable(metadata, args.root):
        package = packages[pid]
        if package['source'] is None:
            continue  # LiteLLM workspace crates are covered by the upstream LICENSE.
        if bad := unaccepted(package.get('license')):
            rejected.append(f"{package['name']} {package['version']}: {package.get('license')} ({', '.join(sorted(bad))})")
            continue
        crate_dir = Path(package['manifest_path']).parent
        target = f"crates/{package['name']}-{package['version']}"
        copied = []
        for source in notice_files(crate_dir):
            relative = f'{target}/{source.relative_to(crate_dir).as_posix()}'
            destination = output / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
            files[relative] = hashlib.sha256(destination.read_bytes()).hexdigest()
            copied.append(relative)
        if not copied:
            missing.append(f"{package['name']} {package['version']}")
        entries.append({
            'name': package['name'],
            'version': package['version'],
            'license': package.get('license'),
            'license_file': package.get('license_file'),
            'authors': package.get('authors') or [],
            'repository': package.get('repository'),
            'files': copied,
            'review': None if copied else 'no notice document published in the crate',
        })

    if rejected:
        raise SystemExit('Crates with licenses outside the reviewed set:\n  ' + '\n  '.join(rejected))
    entries.sort(key=lambda entry: (entry['name'], entry['version']))
    manifest = {'format': 1, 'root': args.root, 'packages': entries, 'files': dict(sorted(files.items()))}
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    print(f'Collected {len(files)} notice documents for {len(entries)} crates', file=sys.stderr)
    if missing:
        print('Crates without a notice document: ' + ', '.join(missing), file=sys.stderr)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
