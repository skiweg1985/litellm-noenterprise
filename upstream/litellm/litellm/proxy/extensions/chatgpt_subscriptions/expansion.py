"""Expand one authoritative model into request-local native routing candidates."""

import asyncio
import time
from copy import deepcopy
from dataclasses import dataclass
from uuid import NAMESPACE_URL, uuid5

from litellm.types.proxy.subscription_attribution import SubscriptionSkipRecord

from .accounts import Accounts
from .fair_use_math import utc
from .model_assignment import ASSIGNMENT, SubscriptionAssignment, _params

MEMBER = "_subscription_member"


def capacity_model_id(model_info):
    """Keep the single configured model's native quotas shared by all members."""
    member = model_info.get(MEMBER)
    if member:
        return member["parent"]["model_info"]["id"]
    return model_info.get("id")


def capacity_deployment(deployment):
    member = (deployment.get("model_info") or {}).get(MEMBER)
    return member["parent"] if member else deployment


def member_model_id(parent_id, subscription_id, mode):
    return parent_id if mode == "fixed" else str(uuid5(NAMESPACE_URL, parent_id + ":" + subscription_id))


def connection_eligible(status):
    return not status["retired"] and (status["token_valid"] or status["state"] == "token_expired")


async def member_cooldowns(router, member_ids, *, include_credential_rejections=False):
    rows = await router.health().cooldowns.async_get_active_cooldowns(
        model_ids=member_ids, parent_otel_span=None
    )
    # Credential rejection is separately tied to the current token fingerprint;
    # a renewed credential does not inherit the old generation's 401 cooldown.
    return {identifier: detail for identifier, detail in (rows or [])
            if include_credential_rejections or str(detail.get("status_code")) not in ("401", "403")}


def unavailable(
    message="No assigned subscription is available. Reconnect a subscription or retry after its cooldown.",
):
    import litellm

    return litellm.ServiceUnavailableError(
        message=message, model="subscription model", llm_provider="chatgpt"
    )


async def hydrate_missing_parent(router, model):
    """Discover managed DB assignments, including a cached unmanaged conversion."""
    if not isinstance(model, str) or not model:
        return
    name = router.registry().resolve(model, kind="alias") or model
    cached = [d for d in router.registry().all()
              if d.get("model_name") == name or (d.get("model_info") or {}).get("id") == name]
    if cached and all((d.get("model_info") or {}).get(ASSIGNMENT) or
                      not (d.get("model_info") or {}).get("db_model") for d in cached):
        return
    from litellm.proxy.proxy_server import prisma_client

    if prisma_client is None:
        return
    rows = await prisma_client.db.litellm_proxymodeltable.find_many(
        where={"OR": [{"model_name": name}, {"model_id": name}]}
    )
    from litellm.router_api import ChangeSet
    from litellm.types.router import Deployment, LiteLLM_Params, ModelInfo

    for row in rows:
        info = row.model_info or {}
        if not info.get(ASSIGNMENT):
            continue
        # Register only the parent, then let normal native team/auth routing
        # select it. Ephemeral members never enter the public model inventory.
        router.apply(ChangeSet(upsert=[
            Deployment(
                model_name=row.model_name,
                litellm_params=LiteLLM_Params(**_params(row.litellm_params)),
                model_info=ModelInfo(
                    **{
                        **info,
                        "id": row.model_id,
                        "db_model": True,
                        "blocked": bool(row.blocked),
                    }
                ),
            )
        ]))


def _routing_group(router, name):
    return router.registry().routing_group(name) if isinstance(name, str) else None


def reaches(requested, own):
    """Whether calling `requested` routes to the model named `own`.

    The router hands out alias and routing-group members under the requested
    name, so a copy's name is the alias or group, not the model's own name.
    """
    if requested == own:
        return True
    from litellm.proxy.proxy_server import llm_router

    if llm_router is None:
        return False
    target = llm_router.registry().resolve(requested, kind="alias") or requested
    if target == own:
        return True
    group = _routing_group(llm_router, target)
    return group is not None and own in group.models


async def current_parent(parent):
    """No stale router copy may authorize changed or removed membership."""
    info = parent.get("model_info") or {}
    if not info.get("db_model"):
        return parent
    from litellm.proxy.proxy_server import prisma_client

    if prisma_client is None:
        raise unavailable("Subscription configuration is unavailable. Retry later.")
    row = await prisma_client.db.litellm_proxymodeltable.find_unique(
        where={"model_id": info["id"]}
    )
    if row is None or not reaches(parent["model_name"], row.model_name):
        raise unavailable("This model changed or was removed. Refresh the model list.")
    params = _params(row.litellm_params)
    # A routing group assigns its own priority to the member it hands out.
    if (parent.get("litellm_params") or {}).get("order") is not None:
        params["order"] = parent["litellm_params"]["order"]
    return {
        "model_name": parent["model_name"],
        "litellm_params": params,
        "model_info": {
            **(row.model_info or {}),
            "id": row.model_id,
            "db_model": True,
            "blocked": bool(row.blocked),
        },
    }


@dataclass(frozen=True)
class Selection:
    parent: dict
    revision: str
    subscription_id: str
    member_id: str


def record_selection(deployment, logging_obj):
    if logging_obj is None:
        return
    member = (deployment.get("model_info") or {}).get(MEMBER)
    if getattr(logging_obj, "_subscription_dispatched", False):
        logging_obj._subscription_dispatched = False
    if getattr(logging_obj, "_subscription_fair_use_headers", None):
        logging_obj._subscription_fair_use_headers = {}
    if not member:
        return
    logging_obj._subscription_selection = Selection(
        member["parent"],
        member["revision"],
        member["subscription_id"],
        deployment["model_info"]["id"],
    )
    logging_obj._subscription_parent_model_id = member["parent"]["model_info"]["id"]


async def assert_dispatch_current(logging_obj):
    selection = getattr(logging_obj, "_subscription_selection", None)
    if not isinstance(selection, Selection):
        return
    parent = await current_parent(selection.parent)
    if parent["model_info"].get("blocked"):
        raise unavailable("This model is paused. Resume it before sending requests.")
    assignment = parent["model_info"].get(ASSIGNMENT) or {}
    if assignment.get(
        "revision"
    ) != selection.revision or selection.subscription_id not in assignment.get(
        "subscription_ids", []
    ):
        raise unavailable(
            "This subscription assignment changed. Retry the request with the current model configuration."
        )
    accounts = await asyncio.to_thread(Accounts)
    account = next(
        (
            a
            for a in accounts
            if a.status()["subscription_id"] == selection.subscription_id
        ),
        None,
    )
    if (
        account is None
        or account.status()["retired"]
        or account.status()["state"]
        in ("logged_out", "login_required", "credential_rejected")
    ):
        raise unavailable()


def _managed(deployment):
    return bool((deployment.get("model_info") or {}).get(ASSIGNMENT))


async def expand_candidates(router, candidates, request_kwargs=None):
    parents = [candidates] if isinstance(candidates, dict) else candidates
    if not any(_managed(p) for p in parents):
        from .enforcement import filter_config

        return await filter_config(candidates, request_kwargs)
    if len(parents) == 1:
        return await _expand_parent(router, parents[0], request_kwargs, alone=True)
    if not _one_routing_group(router, parents):
        raise unavailable(
            "This subscription model has conflicting deployments. Use a unique public model name."
        )
    return await _expand_group(router, parents, request_kwargs)


def _one_routing_group(router, parents):
    """Whether the candidates are the members of one routing group.

    Priority groups hand out members under their own names with the group's
    order; other groups re-emit them under the group name.
    """
    names = {p["model_name"] for p in parents}
    for group in router.registry().routing_groups().values():
        if names <= set(group.models) or names == {group.group_name}:
            return True
    return False


async def _expand_group(router, parents, request_kwargs):
    """Expand managed members of a routing group in place and keep the others.

    The group's own strategy, priorities and order fallback still choose
    between its members; a managed member contributes its eligible
    subscriptions at the member's place in the group.
    """
    from .enforcement import FairUseLimitExceeded, SubscriptionAccessDenied, filter_config
    import litellm

    others = [p for p in parents if not _managed(p)]
    kept = {id(p) for p in (await filter_config(others, request_kwargs) if others else [])}
    result, denial = [], None
    for parent in parents:
        if not _managed(parent):
            if id(parent) in kept:
                result.append(parent)
            continue
        try:
            result.extend(await _expand_parent(router, parent, request_kwargs, alone=False))
        except (FairUseLimitExceeded, SubscriptionAccessDenied, litellm.ServiceUnavailableError) as exc:
            # The group continues with its other members, as it would for an
            # unavailable deployment.
            denial = exc
    if not result and denial is not None:
        raise denial
    return result


async def _expand_parent(router, managed_parent, request_kwargs, alone):
    parent = await current_parent(managed_parent)
    assignment = SubscriptionAssignment.model_validate(
        parent["model_info"].get(ASSIGNMENT)
    )
    policy = getattr(
        (request_kwargs or {}).get("litellm_logging_obj"), "_subscription_policy", None
    )
    if policy is not None and (
        policy.revision != assignment.revision or time.monotonic() >= policy.deadline
    ):
        raise unavailable(
            "The assignment changed or its request timeout expired. Retry with the current model configuration."
        )
    if policy is not None and request_kwargs is not None:
        remaining = max(0.001, policy.deadline - time.monotonic())
        for key in ("timeout", "request_timeout", "stream_timeout"):
            supplied = request_kwargs.get(key)
            request_kwargs[key] = (
                min(supplied, remaining)
                if isinstance(supplied, (int, float)) and supplied > 0
                else remaining
            )
    accounts = await asyncio.to_thread(Accounts)
    by_id = {a.status()["subscription_id"]: a for a in accounts}
    logging_obj = (request_kwargs or {}).get("litellm_logging_obj")
    from .attribution import now, record_skip, snapshot

    attempted = {
        a["model_id"] for a in snapshot(logging_obj).get("subscription_attempts", [])
    }
    from .access import Caller
    from .enforcement import decisions

    result = []
    skip_members = {}
    parent_id = parent["model_info"]["id"]
    for index, identifier in enumerate(assignment.subscription_ids):
        account = by_id.get(identifier)
        if account is None:
            continue
        status = account.status()
        if not connection_eligible(status):
            continue
        candidate = deepcopy(parent)
        model_id = member_model_id(parent_id, identifier, assignment.mode)
        if assignment.mode != "fixed" and model_id in attempted:
            continue
        if logging_obj is not None and model_id not in attempted:
            skip_members[account.name] = (identifier, status["display_name"], model_id)
        candidate["model_info"]["id"] = model_id
        candidate["model_info"][MEMBER] = {
            "parent": parent,
            "revision": assignment.revision,
            "subscription_id": identifier,
            "member_id": model_id,
        }
        candidate["litellm_params"].update(
            api_key="chatgpt-account:" + account.name, litellm_credential_name=None
        )
        # Inside a routing group the member keeps the group's priority.
        if alone and assignment.mode != "fixed":
            candidate["litellm_params"]["order"] = (
                index + 1 if assignment.mode == "priority" else 1
            )
        result.append(candidate)

    def observe_skip(alias, windows=(), *, cooldown=None):
        if alias not in skip_members:
            return
        identifier, display_name, model_id = skip_members[alias]
        record: SubscriptionSkipRecord = {
            "subscription_id": identifier,
            "display_name": display_name,
            "model_id": model_id,
            "parent_model_id": parent_id,
            "reason": "access_denied",
            "recorded_at": now(),
        }
        if cooldown is not None:
            started = cooldown["timestamp"]
            record.update(
                reason="cooldown",
                error_code=cooldown["status_code"],
                cooldown_started_at=utc(started),
                retry_at=utc(started + cooldown["cooldown_time"]),
            )
        elif windows:
            blocking_windows = []
            for window in sorted(windows, key=lambda w: w["reset_at"]):
                row = window["users"][caller.identity]
                blocking_windows.append({
                    "id": window["id"],
                    "reset_at": utc(window["reset_at"]),
                    "share": row["share"],
                    "allowance": row["allowance"],
                })
            record.update(
                reason="fair_use",
                retry_at=blocking_windows[0]["reset_at"],
                blocking_windows=blocking_windows,
            )
        record_skip(logging_obj, record)

    blocked = await member_cooldowns(router, [d["model_info"]["id"] for d in result])
    for alias, (_, _, model_id) in skip_members.items():
        if model_id in blocked:
            observe_skip(alias, cooldown=blocked[model_id])
    result = [d for d in result if d["model_info"]["id"] not in blocked]
    aliases = [by_id[i].name for i in assignment.subscription_ids if i in by_id]
    if not aliases:
        raise unavailable()
    eligible = [by_id[d["model_info"][MEMBER]["subscription_id"]].name for d in result]
    caller = Caller.from_request(request_kwargs)
    allowed = await decisions(
        await asyncio.to_thread(accounts.registry.read),
        aliases,
        caller,
        eligible=set(eligible),
        on_skip=observe_skip,
    )
    result = [d for d, alias in zip(result, eligible) if alias in allowed]
    if not result:
        raise unavailable()
    if alone and request_kwargs is not None:
        for key in (
            "_target_order",
            "_excluded_deployment_ids",
            "_retry_skipped_deployment_ids",
            "routing_strategy",
            "_router_weights",
        ):
            request_kwargs.pop(key, None)
    return result


def choose_managed(candidates, model):
    if not isinstance(candidates, list) or not candidates:
        return None
    members = [(c.get("model_info") or {}).get(MEMBER) for c in candidates]
    # Mixed routing-group candidates are left to the group's own strategy.
    if not all(members) or len({m["parent"]["model_info"]["id"] for m in members}) != 1:
        return None
    mode = candidates[0]["model_info"][ASSIGNMENT]["mode"]
    if mode == "distribution":
        from .distribution import choose_distribution_deployment

        return choose_distribution_deployment(candidates, model)
    return candidates[0]
