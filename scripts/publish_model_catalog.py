#!/usr/bin/env python3
"""Prepare a comparison base and publish a checked artifact to model-catalog."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

REF = 'refs/heads/model-catalog'
CATALOG = 'model_prices_and_context_window.json'
FILES = (CATALOG, 'source.json', 'report.json')
TIP = 'expected-tip'


def git(*args, data=None):
    return subprocess.run(['git', *args], input=data, stdout=subprocess.PIPE, check=True).stdout


def remote_tip():
    result = git('ls-remote', '--refs', 'origin', REF).decode().split()
    if not result:
        return 'absent'
    tip, ref = result
    if ref != REF or not re.fullmatch('[0-9a-f]{40}', tip):
        raise SystemExit('Invalid remote tip')
    git('fetch', '--no-tags', 'origin', REF)
    if git('rev-parse', 'FETCH_HEAD').decode().strip() != tip:
        raise SystemExit('Data branch moved during fetch')
    return tip


def snapshot(directory, previous):
    tip = remote_tip()
    directory.mkdir(parents=True, exist_ok=True)
    (directory / TIP).write_text(tip + '\n')
    previous.write_bytes(Path('catalog', CATALOG).read_bytes() if tip == 'absent'
                         else git('show', f'{tip}:{CATALOG}'))


def read_artifact(directory):
    return {name: (directory / name).read_bytes() for name in (*FILES, TIP)}


def fingerprint(files):
    # Fixed order, fixed-width hashes. Bind the comparison base and every published blob.
    return hashlib.sha256(b''.join(hashlib.sha256(data).digest() for data in files.values())).hexdigest()


def publish(directory, expected_digest):
    files = read_artifact(directory)
    if fingerprint(files) != expected_digest:
        raise SystemExit('Checked artifact digest mismatch')
    if os.getenv('MODEL_CATALOG_PAUSE_PUBLISHING', '').lower() == 'true':
        print('Publishing paused')
        return
    tip = remote_tip()
    if files[TIP] != (tip + '\n').encode():
        raise SystemExit('Data branch moved after the check')
    source = json.loads(files['source.json'])
    revision = source['revision']
    if (not re.fullmatch('[0-9a-f]{40}', revision) or source['repository'] != 'BerriAI/litellm'
            or source['catalog_sha256'] != hashlib.sha256(files[CATALOG]).hexdigest()):
        raise SystemExit('Invalid catalog source record')
    parent = []
    if tip != 'absent':
        if git('rev-parse', '--is-shallow-repository').strip() != b'false':
            raise SystemExit('Full history required to verify data branch ancestry')
        common = subprocess.run(['git', 'merge-base', 'HEAD', tip], stdout=subprocess.DEVNULL)
        if common.returncode != 1:
            raise SystemExit('Could not verify independent data branch history')
        if git('show', f'{tip}:{CATALOG}') == files[CATALOG]:
            print('Catalog unchanged')
            return
        parent = ['-p', tip]
    entries = []
    for name in FILES:
        blob = git('hash-object', '-w', '--stdin', data=files[name]).strip()
        entries.append(b'100644 blob ' + blob + b'\t' + name.encode() + b'\n')
    tree = git('mktree', data=b''.join(entries)).decode().strip()
    commit = git('commit-tree', tree, *parent, '-m', f'Publish model catalog from {revision}').decode().strip()
    # The new commit is a direct child (or a root); the lease makes the tip check atomic.
    lease = '' if tip == 'absent' else tip
    git('push', f'--force-with-lease={REF}:{lease}', 'origin', f'{commit}:{REF}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for command in ('snapshot', 'fingerprint', 'publish'):
        sub = commands.add_parser(command)
        sub.add_argument('directory', type=Path)
        if command == 'snapshot':
            sub.add_argument('previous', type=Path)
        elif command == 'publish':
            sub.add_argument('digest')
    args = parser.parse_args()
    if args.command == 'snapshot':
        snapshot(args.directory, args.previous)
    elif args.command == 'fingerprint':
        print(fingerprint(read_artifact(args.directory)))
    else:
        publish(args.directory, args.digest)


if __name__ == '__main__':
    main()
