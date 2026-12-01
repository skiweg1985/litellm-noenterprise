"""Decide from the configuration whether a router deployment has a price.

The check reads the prices stored with the deployment and the raw catalog
entry. The resolved model info is no source: it shows 0 for an unknown model.
What LiteLLM completes from the catalog is read from the entry the router
registers under the deployment id, so there is no second copy of those rules.
"""

import math
from dataclasses import dataclass

import litellm
from litellm.types.utils import CustomPricingLiteLLMParams
from litellm.utils import get_model_info_for_pricing

from ..realtime_translate.policy import is_translation_model

SUBSCRIPTION = "subscription"
AUTO_ROUTER = "auto_router"
BLOCKED = "blocked"
WILDCARD = "wildcard"
FREE = "free"
PRICED = "priced"
PROVIDER_COST = "provider_cost"
UNPRICED = "unpriced"
INCOMPLETE = "incomplete"
UNVERIFIED = "unverified"

# Requests of these deployments never raise a warning.
IGNORED = frozenset({SUBSCRIPTION, AUTO_ROUTER, BLOCKED, FREE})

# Modes in which LiteLLM 1.109.5 bills the cost OpenRouter reports. It drops the
# cost of embeddings and speech, and has no OpenRouter transcription or rerank.
PROVIDER_COST_MODES = {
    "openrouter": frozenset(
        {"chat", "completion", "responses", "image_generation", "image_edit", "evaluation", "decisions"}
    )
}

TOKEN_MODES = frozenset(
    {"chat", "completion", "responses", "realtime", "embedding", "rerank", "moderation", "evaluation", "decisions"}
)
# Without a catalog entry, these modes also need an output price.
OUTPUT_MODES = frozenset({"chat", "completion", "responses", "realtime"})

# Billed through other rules than the model's own prices.
SEPARATE_PRICES = frozenset(
    {
        "search_context_cost_per_query",
        "search_queries_cost_per_query",
        "google_maps_grounding_cost_per_query",
        "code_interpreter_cost_per_session",
        "file_search_cost_per_1k_calls",
        "file_search_cost_per_gb_per_day",
        "vector_store_cost_per_gb_per_day",
        "computer_use_input_cost_per_1k_tokens",
        "computer_use_output_cost_per_1k_tokens",
        "citation_cost_per_token",
        "explicit_cache_read_input_token_cost",
        "input_cost_per_token_cache_hit",
    }
)
SEPARATE_SUFFIXES = ("_flex", "_priority", "_balanced", "_ultrafast", "_batches", "_decisions")
SETTABLE = frozenset(CustomPricingLiteLLMParams.model_fields)
# No effect on the billed cost was found for these, so they are only information.
# The same applies to refined prices of other units, such as per resolution.
UNVERIFIED_FIELDS = frozenset(
    {
        "cache_creation_input_audio_token_cost",
        "cache_read_input_audio_token_cost",
        "cache_read_input_image_token_cost",
    }
)
UNITS = ("second", "character", "pixel", "page", "credit", "query", "message", "video", "image")


@dataclass(frozen=True)
class Finding:
    id: str
    name: str
    kind: str
    missing: tuple = ()


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def unit(field):
    """What a price is charged by, so that unrelated prices are not compared."""
    base = field.split("_above_", 1)[0]  # A token threshold does not make it a token price.
    if base == "tiered_pricing" or "token" in base:
        return "token"
    return next((name for name in UNITS if f"per_{name}" in base or f"_{name}" in base), None)


def price_fields(values):
    """The prices in a deployment or catalog entry, without service tiers, batches and tools."""
    result = {}
    for field, value in (values or {}).items():
        if field in SEPARATE_PRICES or field.endswith(SEPARATE_SUFFIXES):
            continue
        if field == "tiered_pricing":
            if value:
                result[field] = value
        elif "cost" in field and unit(field) and _number(value):
            result[field] = value
    return result


def provider_of(deployment):
    params = deployment.get("litellm_params") or {}
    model = str(params.get("model") or "")
    return params.get("custom_llm_provider") or (model.split("/", 1)[0] if "/" in model else None)


def _raw_entry(model, provider):
    try:
        key = get_model_info_for_pricing(model=model, custom_llm_provider=provider)["key"]
    except Exception:  # noqa: BLE001 - LiteLLM raises plain Exception for an unknown model
        return None
    entry = litellm.model_cost.get(key)
    if not isinstance(entry, dict):
        return None
    return entry if price_fields(entry) or any("cost_per" in f and v for f, v in entry.items()) else None


def catalog_entry(deployment):
    """The priced catalog entry: base_model first, then the model name."""
    params, info = deployment.get("litellm_params") or {}, deployment.get("model_info") or {}
    provider = info.get("pricing_provider") or provider_of(deployment)
    base = info.get("base_model") or params.get("base_model")
    candidates = [(base, provider), (base, None)] if base else []
    candidates.append((params.get("model"), provider))
    for model, owner in candidates:
        entry = _raw_entry(model, owner) if model else None
        if entry is not None:
            return entry
    return None


def _missing(mode, own, registered, catalog):
    """Price fields LiteLLM would not bill for this deployment."""
    units = {unit(field) for field in own}
    if mode in TOKEN_MODES and not units & {"token", "second", "character", "query", "message"}:
        units.add("token")
    if "tiered_pricing" in own:
        return ()  # The router completes the output price of a tier table.
    effective = {**price_fields(registered), **own}
    expected = {
        field: value
        for field, value in price_fields(catalog).items()
        if field in SETTABLE and (field == "tiered_pricing" or value > 0)
    }
    # LiteLLM bills reasoning at the output price, so an equal price is no gap.
    if expected.get("output_cost_per_reasoning_token") == expected.get("output_cost_per_token"):
        expected.pop("output_cost_per_reasoning_token", None)
    required = [
        field
        for field in expected
        if unit(field) in units
        and field not in effective
        # Other units are priced on one side, per input or per output. Only the
        # catalog's refinements of an own price count, such as per resolution.
        and (unit(field) == "token" or any(field.startswith(name + "_") for name in own))
    ]
    if not price_fields(catalog) and mode in TOKEN_MODES and "token" in units:
        fields = ("input_cost_per_token", "output_cost_per_token")
        required = [f for f in (fields if mode in OUTPUT_MODES else fields[:1]) if f not in effective]
    return tuple(sorted(required, key=lambda field: ("_above_" in field, field)))


def _free(mode, own):
    base = ("input_cost_per_token", "output_cost_per_token") if mode in OUTPUT_MODES else ()
    per_token = any(unit(field) == "token" for field in own)
    return (
        all(_number(value) and value == 0 for value in own.values())
        and not (per_token and any(field not in own for field in base))
    )


def classify(deployment, name=None):
    params, info = deployment.get("litellm_params") or {}, deployment.get("model_info") or {}
    model, public = str(params.get("model") or ""), str(deployment.get("model_name") or "")
    identifier = str(info.get("id") or "")

    def finding(kind, missing=()):
        return Finding(identifier, name or public, kind, tuple(missing))

    provider = provider_of(deployment)
    if model.startswith("auto_router/"):
        return finding(AUTO_ROUTER)
    if provider == "chatgpt" or model.startswith("chatgpt/"):
        return finding(SUBSCRIPTION)
    if info.get("blocked") is True or deployment.get("blocked") is True:
        return finding(BLOCKED)
    catalog = catalog_entry(deployment)
    mode = info.get("mode") or (catalog or {}).get("mode") or "chat"
    own = price_fields({k: v for k, v in info.items() if k in SETTABLE})
    own.update(price_fields({k: v for k, v in params.items() if k in SETTABLE}))
    if own:
        if _free(mode, own):
            return finding(FREE)
        missing = _missing(mode, own, litellm.model_cost.get(identifier), catalog)
        verified = [f for f in missing if unit(f) == "token" and f not in UNVERIFIED_FIELDS]
        if verified:
            return finding(INCOMPLETE, verified)
        return finding(UNVERIFIED if missing else PRICED, missing)
    if "*" in model or "*" in public:
        # The requested model decides about the price. Its requests are checked.
        return finding(WILDCARD)
    prices = price_fields(catalog)
    if mode not in TOKEN_MODES:
        # A price table, such as one price per clip length and resolution.
        prices.update({f: v for f, v in (catalog or {}).items() if "cost_per" in f and isinstance(v, dict) and v})
    else:
        prices = {f: v for f, v in prices.items() if unit(f) in ("token", "second", "character", "query", "message")}
    if prices:
        free = all(_number(value) and value == 0 for value in prices.values())
        return finding(FREE if free else PRICED)
    # Translation sessions without a price are billed at the extension's list price.
    if provider == "azure" and is_translation_model(model, info):
        return finding(PRICED)
    if mode in PROVIDER_COST_MODES.get(provider, ()):
        return finding(PROVIDER_COST)
    return finding(UNPRICED)


def check(router):
    """Findings by deployment id, read through the router's public accessors."""
    deployments = list(router.registry().all())
    names = [str(d.get("model_name") or "") for d in deployments]
    result = {}
    for deployment, public in zip(deployments, names, strict=True):
        identifier = str((deployment.get("model_info") or {}).get("id") or "")
        # Deployments of one model are told apart by the start of their id.
        name = f"{public} [{identifier[:8]}]" if names.count(public) > 1 else public
        result[identifier] = classify(deployment, name)
    return result
