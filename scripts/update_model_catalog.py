#!/usr/bin/env python3
"""Build the shipped model catalog from one upstream catalog and the previous state."""
import argparse
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RULES_KEY = 'fallback_generalizations'
META_KEYS = {RULES_KEY, 'sample_spec'}
MAX_FACTOR = 2
MAX_NEW_TOKEN_PRICE = 1e-3
MIN_SIZE = 0.95


class CatalogError(Exception):
    pass


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, indent=4, ensure_ascii=False, allow_nan=False) + '\n').encode()


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('duplicate key')
    return result


def no_constant(name):
    raise ValueError(f'{name} is not allowed')


def decode(data, name):
    try:
        value = json.loads(data, parse_constant=no_constant, object_pairs_hook=unique)
    except (ValueError, RecursionError) as error:
        raise CatalogError(f'{name}: not valid JSON: {error}') from None
    if not isinstance(value, dict):
        raise CatalogError(f'{name}: not a JSON object')
    return value


def is_price_key(key):
    return 'cost' in key or 'pricing' in key


def prices(entry):
    """Every price of an entry, with the path to it as key."""
    found = {}

    def walk(value, path):
        if isinstance(value, dict):
            for key, item in value.items():
                walk(item, f'{path}.{key}')
        elif isinstance(value, list):
            for index, item in enumerate(value):
                walk(item, f'{path}[{index}]')
        elif value is not None:
            found[path] = value

    for key, value in entry.items():
        if is_price_key(key):
            walk(value, key)
    return found


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def validate(catalog, name):
    for model, entry in catalog.items():
        if not isinstance(entry, dict):
            raise CatalogError(f'{name}: {model} is not an object')
        if model in META_KEYS or 'alias_of' in entry:
            continue
        if not isinstance(entry.get('litellm_provider'), str) or not entry['litellm_provider']:
            raise CatalogError(f'{name}: {model} has no provider')
        for path, value in prices(entry).items():
            if is_number(value):
                if not math.isfinite(value) or value < 0:
                    raise CatalogError(f'{name}: {model} has an invalid price in {path}')
            # Nested price objects also carry text, such as off-peak times.
            elif '.' not in path and '[' not in path:
                raise CatalogError(f'{name}: {model} has a non-numeric price in {path}')


def suspicious(old, new):
    """Price changes of one entry that need an approval: [(field, old, new)]."""
    before, after = prices(old), prices(new)
    result = []
    for path, value in before.items():
        if not is_number(value):
            if after.get(path) != value:
                result.append((path, value, after.get(path)))
            continue
        current = after.get(path)
        if not is_number(current):
            result.append((path, value, current))
        elif value != current and not (value and current and 1 / MAX_FACTOR <= current / value <= MAX_FACTOR):
            result.append((path, value, current))
    # A new price inside an existing tiered or off-peak price changes its structure.
    for path in after.keys() - before.keys():
        root = path.replace('[', '.').split('.', 1)[0]
        if path != root and any(known == root or known.startswith((root + '.', root + '[')) for known in before):
            result.append((path, None, after[path]))
    return sorted(result, key=lambda change: change[0])


def excessive(entry):
    return sorted((path, None, value) for path, value in prices(entry).items()
                  if '_per_token' in path and is_number(value) and value > MAX_NEW_TOKEN_PRICE)


def build(upstream, previous, release, approvals):
    for name, catalog in (('upstream', upstream), ('previous', previous), ('release', release)):
        validate(catalog, name)
    count = lambda catalog: sum(1 for model in catalog if model not in META_KEYS)
    if count(upstream) < MIN_SIZE * count(previous):
        raise CatalogError(f'upstream has {count(upstream)} entries, previous has {count(previous)}')
    approved = {(item['model'], item['field'], json.dumps(item['old']), json.dumps(item['new'])) for item in approvals}

    def unapproved(model, changes):
        return [change for change in changes
                if (model, change[0], json.dumps(change[1]), json.dumps(change[2])) not in approved]

    catalog = {}
    report = {'added': [], 'changed_prices': [], 'kept': [], 'skipped_aliases': [], 'held': []}
    for model, entry in upstream.items():
        old = previous.get(model)
        if model == RULES_KEY:
            continue
        if 'alias_of' in entry:
            report['skipped_aliases'].append(model)
            continue
        if model in META_KEYS:
            catalog[model] = entry
            continue
        open_changes = unapproved(model, excessive(entry) if old is None else suspicious(old, entry))
        if open_changes:
            report['held'] += [{'model': model, 'field': field, 'old': before, 'new': after}
                               for field, before, after in open_changes]
            if old is not None:
                catalog[model] = old
            continue
        catalog[model] = entry
        if old is None:
            report['added'].append(model)
        elif prices(old) != prices(entry):
            report['changed_prices'].append(model)
    for model, entry in previous.items():
        if model not in catalog and model != RULES_KEY:
            catalog[model] = entry
            if model not in upstream:
                report['kept'].append(model)
    if RULES_KEY in release:
        catalog[RULES_KEY] = release[RULES_KEY]
    for names in ('added', 'changed_prices', 'kept', 'skipped_aliases'):
        report[names].sort()
    report['held'].sort(key=lambda item: (item['model'], item['field']))
    return catalog, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream', type=Path, required=True, help='catalog file of the upstream commit')
    parser.add_argument('--revision', required=True, help='upstream commit the file belongs to')
    parser.add_argument('--previous', type=Path, required=True, help='catalog the result is compared with')
    parser.add_argument('--release', type=Path, default=ROOT / 'upstream/litellm/model_prices_and_context_window.json',
                        help='catalog of the imported release; its rules are kept')
    parser.add_argument('--catalog', type=Path, default=Path('catalog'), help='directory to write to')
    parser.add_argument('--report', type=Path, help='write the report as JSON')
    args = parser.parse_args()
    if len(args.revision) != 40 or set(args.revision) - set('0123456789abcdef'):
        parser.error('revision must be a full commit hash')
    try:
        source = args.upstream.read_bytes()
        approvals_file = args.catalog / 'approvals.json'
        approvals = decode(approvals_file.read_bytes(), 'approvals')['approvals'] if approvals_file.exists() else []
        catalog, report = build(decode(source, 'upstream'), decode(args.previous.read_bytes(), 'previous'),
                                decode(args.release.read_bytes(), 'release'), approvals)
    except (CatalogError, OSError, KeyError, TypeError) as error:
        parser.error(str(error) if not isinstance(error, (KeyError, TypeError)) else f'approvals: malformed entry: {error}')
    data = encode(catalog)
    args.catalog.mkdir(parents=True, exist_ok=True)
    (args.catalog / 'model_prices_and_context_window.json').write_bytes(data)
    (args.catalog / 'source.json').write_bytes(encode({
        'repository': 'BerriAI/litellm', 'revision': args.revision,
        'upstream_sha256': digest(source), 'catalog_sha256': digest(data)}))
    if args.report:
        args.report.write_bytes(encode(report))
    print(f"{len(catalog)} entries, " + ', '.join(f'{len(report[name])} {name}' for name in report))
    for item in report['held']:
        print(f"HELD {item['model']} {item['field']}: {item['old']} -> {item['new']}")


if __name__ == '__main__':
    main()
