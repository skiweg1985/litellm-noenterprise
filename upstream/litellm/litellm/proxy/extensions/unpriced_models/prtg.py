"""Stable PRTG HTTP Data Advanced channel contract."""

from . import prices

LOOKUP = "prtg.standardlookups.boolean.statetrueok"
# PRTG cuts a message after 2000 characters.
SECTION_LENGTH = 360
NAME_LENGTH = 120


def _clean(value):
    return " ".join("".join(c if c.isprintable() else " " for c in value).split())[:NAME_LENGTH]


def listing(entries):
    """Entries separated by commas, cut at a whole entry."""
    text, entries = "", list(entries)
    for index, entry in enumerate(entries):
        addition = (", " if text else "") + entry
        if len(text) + len(addition) > SECTION_LENGTH:
            rest = len(entries) - index
            return f"{text}, +{rest} more" if text else f"{entry[:SECTION_LENGTH]}, +{rest - 1} more"
        text += addition
    return text


def render(findings, requests):
    """requests is None when the request check failed."""
    by_kind = {}
    for finding in findings.values():
        by_kind.setdefault(finding.kind, []).append(finding)
    for found in by_kind.values():
        found.sort(key=lambda finding: finding.name)
    unpriced = by_kind.get(prices.UNPRICED, [])
    incomplete = by_kind.get(prices.INCOMPLETE, [])
    unverified = by_kind.get(prices.UNVERIFIED, [])
    provider_cost = by_kind.get(prices.PROVIDER_COST, [])
    channels = [
        ("Unpriced Deployments", len(unpriced)),
        ("Incomplete Deployments", len(incomplete)),
        ("Unverified Deployments", len(unverified)),
        ("Provider Cost Deployments", len(provider_cost)),
    ]
    text = []
    if unpriced:
        text.append("No price: " + listing(_clean(f.name) for f in unpriced))
    if incomplete:
        text.append("Incomplete: " + listing(f"{_clean(f.name)} ({', '.join(f.missing)})" for f in incomplete))
    if requests is not None:
        without_price, without_cost = requests
        channels += [
            ("Unpriced Requests 24h", sum(without_price.values())),
            ("Requests Without Provider Cost 24h", sum(without_cost.values())),
        ]
        for title, counts in (("Requests with 0 USD", without_price), ("Provider reported no cost", without_cost)):
            if counts:
                ordered = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
                text.append(f"{title}: " + listing(f"{_clean(name)}: {count}" for name, count in ordered))
    else:
        # The request channels are left out, because 0 would look like a good result.
        text.append("Request check failed")
    if unverified:
        text.append("Info, effect unverified: " + listing(f"{_clean(f.name)} ({', '.join(f.missing)})" for f in unverified))
    result = [{"channel": name, "value": value, "unit": "Count"} for name, value in channels]
    result.append(
        {"channel": "Request Check", "value": int(requests is not None), "unit": "Custom", "valuelookup": LOOKUP}
    )
    return {"prtg": {"result": result, "text": " | ".join(text) or "All models in use have a price"}}
