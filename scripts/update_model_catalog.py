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
UNUSUAL_FACTOR = 2
MAX_UNUSUAL = 0.05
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


def price_leaves(entry):
    def walk(value, path):
        if isinstance(value, dict):
            for key, item in value.items():
                yield from walk(item, (*path, key))
        elif isinstance(value, list):
            for index, item in enumerate(value):
                yield from walk(item, (*path, index))
        else:
            yield path, value

    for key, value in entry.items():
        if is_price_key(key) and value is not None:
            yield from walk(value, (key,))


def prices(entry):
    """Every price of an entry, with the path to it as key."""
    return dict(price_leaves(entry))


def is_schedule_text(path):
    # Off-peak windows and scheduled prices carry text alongside the numeric rates.
    match path:
        case ('off_peak_pricing', 'weekday_timezone' | 'hours_utc'):
            return True
        case ('off_peak_pricing', 'hours_utc', int()):
            return True
        case ('off_peak_pricing', 'windows', int(), 'hours_utc'):
            return True
        case ('off_peak_pricing', 'windows', int(), 'hours_utc' | 'weekdays', int()):
            return True
        case ('scheduled_pricing', int(), 'effective_at' | 'source'):
            return True
    return False


def format_price_path(path):
    return path[0] + ''.join(f'[{part}]' if isinstance(part, int) else f'.{part}' for part in path[1:])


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
        for path, value in price_leaves(entry):
            if is_number(value):
                if value < 0 or (isinstance(value, float) and not math.isfinite(value)):
                    raise CatalogError(f'{name}: {model} has an invalid price in {format_price_path(path)}')
            elif not (isinstance(value, str) and is_schedule_text(path)):
                raise CatalogError(f'{name}: {model} has a non-numeric price in {format_price_path(path)}')


def is_unusual(old, new):
    """Whether a price disappears, becomes 0, starts from 0, or changes by more than UNUSUAL_FACTOR."""
    after = prices(new)
    for path, value in prices(old).items():
        current = after.get(path)
        if not is_number(value) or value == current:
            continue
        if not is_number(current) or not value or not current:
            return True
        if not 1 / UNUSUAL_FACTOR <= current / value <= UNUSUAL_FACTOR:
            return True
    return False


def build(upstream, previous, release, allow_mass_change=False):
    for name, catalog in (('upstream', upstream), ('previous', previous), ('release', release)):
        validate(catalog, name)
    count = lambda catalog: sum(1 for model in catalog if model not in META_KEYS)
    if count(upstream) < MIN_SIZE * count(previous):
        raise CatalogError(f'upstream has {count(upstream)} entries, previous has {count(previous)}')
    catalog = {model: entry for model, entry in upstream.items() if model != RULES_KEY and 'alias_of' not in entry}
    models = [model for model in catalog if model not in META_KEYS]
    known = [model for model in models if model in previous]
    unusual = sorted(model for model in known if is_unusual(previous[model], catalog[model]))
    report = {
        'added': sorted(model for model in models if model not in previous),
        'changed_prices': sorted(model for model in known if prices(previous[model]) != prices(catalog[model])),
        'unusual_prices': unusual,
        'kept': sorted(model for model in previous if model not in upstream and model not in META_KEYS),
        'skipped_aliases': sorted(model for model, entry in upstream.items() if 'alias_of' in entry),
    }
    if len(unusual) > MAX_UNUSUAL * len(known) and not allow_mass_change:
        raise CatalogError(f'{len(unusual)} of {len(known)} known entries have unusual price changes')
    for model, entry in previous.items():
        if model not in catalog and model != RULES_KEY:
            catalog[model] = entry
    if RULES_KEY in release:
        catalog[RULES_KEY] = release[RULES_KEY]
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
    parser.add_argument('--allow-mass-change', action='store_true',
                        help='accept unusual price changes in many entries')
    args = parser.parse_args()
    if len(args.revision) != 40 or set(args.revision) - set('0123456789abcdef'):
        parser.error('revision must be a full commit hash')
    try:
        source = args.upstream.read_bytes()
        catalog, report = build(decode(source, 'upstream'), decode(args.previous.read_bytes(), 'previous'),
                                decode(args.release.read_bytes(), 'release'), args.allow_mass_change)
    except (CatalogError, OSError) as error:
        parser.error(str(error))
    data = encode(catalog)
    args.catalog.mkdir(parents=True, exist_ok=True)
    (args.catalog / 'model_prices_and_context_window.json').write_bytes(data)
    (args.catalog / 'source.json').write_bytes(encode({
        'repository': 'BerriAI/litellm', 'revision': args.revision,
        'upstream_sha256': digest(source), 'catalog_sha256': digest(data)}))
    if args.report:
        args.report.write_bytes(encode(report))
    print(f"{len(catalog)} entries, " + ', '.join(f'{len(report[name])} {name}' for name in report))


if __name__ == '__main__':
    main()
