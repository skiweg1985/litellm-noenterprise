"""Trusted subscription attempt and skip fields exposed in spend-log metadata."""

from typing import Literal
from typing_extensions import NotRequired, TypedDict


class SubscriptionAttemptRecord(TypedDict):
    attempt_id: str
    sequence: int
    subscription_id: str
    display_name: str
    connection_revision: str | None
    model: str | None
    model_id: str | None
    parent_model_id: NotRequired[str | None]
    started_at: str | None
    ended_at: str | None
    outcome: Literal["success", "failure", "cancelled", "incomplete"]
    reason: Literal["initial", "retry", "fallback"]
    routing_mode: NotRequired[Literal["fixed", "priority", "distribution"] | None]
    reserve_switch: NotRequired[bool]
    input_tokens: int | None
    cached_input_tokens: NotRequired[int | None]
    output_tokens: int | None
    error_code: NotRequired[str]


class SubscriptionSkipWindow(TypedDict):
    id: str
    reset_at: str
    share: float
    allowance: float


class SubscriptionSkipRecord(TypedDict):
    subscription_id: str
    display_name: str
    model_id: str
    parent_model_id: str
    reason: Literal["cooldown", "fair_use", "access_denied"]
    recorded_at: str
    retry_at: NotRequired[str]
    error_code: NotRequired[str]
    cooldown_started_at: NotRequired[str]
    blocking_windows: NotRequired[list[SubscriptionSkipWindow]]


class SubscriptionAttributionMetadata(TypedDict, total=False):
    subscription_logical_id: str
    subscription_ids: list[str]
    subscription_attempts: list[SubscriptionAttemptRecord]
    subscription_skipped: list[SubscriptionSkipRecord]
