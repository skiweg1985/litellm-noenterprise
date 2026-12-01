"""Recent requests that consumed something and cost 0 USD, from the spend logs."""

import asyncio
import time
from datetime import timedelta

from litellm.constants import LITTELM_INTERNAL_HEALTH_SERVICE_ACCOUNT_NAME, NON_INFERENCE_CALL_TYPES
from litellm.proxy._types import hash_token

from . import prices

STATEMENT_TIMEOUT_MS = 5000
CACHE_SECONDS = 60

# Reads and MCP calls are not billed by a model price.
EXCLUDED_CALL_TYPES = sorted({*NON_INFERENCE_CALL_TYPES, "call_mcp_tool", "list_mcp_tools"})
# The proxy's own health checks, as the key column records them. Tags are no
# criterion, because any client can set them.
HEALTH_CHECK_KEYS = [
    LITTELM_INTERNAL_HEALTH_SERVICE_ACCOUNT_NAME,
    hash_token(token=LITTELM_INTERNAL_HEALTH_SERVICE_ACCOUNT_NAME),
]
# The spend logs hold no measured quantity for these calls. A successful one has
# always consumed characters, seconds, search units or images.
UNMEASURED_CALL_TYPES = [
    prefix + name
    for name in ("speech", "transcription", "rerank", "image_generation", "image_edit")
    for prefix in ("", "a")
]
# Quantities LiteLLM and this distribution's realtime extensions record. Idle
# session time is none of them, so empty realtime sessions are not counted.
QUANTITIES = (
    "{usage_object,seconds}",
    "{usage_object,duration_seconds}",
    "{usage_object,output_image_count}",
    "{usage_object,pages_processed}",
    "{spend_logs_metadata,gpt_live,billed_seconds}",
    "{spend_logs_metadata,realtime_translation,input_audio_seconds}",
)


def _positive(path):
    value = f"metadata #> '{path}'"
    return f"CASE WHEN jsonb_typeof({value}) = 'number' THEN ({value})::text::numeric > 0 ELSE FALSE END"


# The first step uses the index on "startTime" and plain columns only. Metadata
# is read just for the few rows that remain.
QUERY = f"""
WITH candidates AS MATERIALIZED (
    SELECT model_id, model_group, call_type, prompt_tokens, completion_tokens, total_tokens, metadata
    FROM "LiteLLM_SpendLogs"
    WHERE "startTime" >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '24 hours'
      AND spend <= 0
      AND status = 'success'
      AND LOWER(COALESCE(cache_hit, '')) <> 'true'
      AND COALESCE(custom_llm_provider, '') <> 'chatgpt'
      AND NOT (call_type = ANY($1::text[]))
      AND NOT (api_key = ANY($2::text[]))
)
SELECT COALESCE(model_id, '') AS model_id, COALESCE(model_group, '') AS model_group,
    jsonb_typeof(metadata #> '{{usage_object,cost}}') IS NOT DISTINCT FROM 'number' AS cost_reported,
    COUNT(*)::int AS requests
FROM candidates
WHERE prompt_tokens > 0 OR completion_tokens > 0 OR total_tokens > 0
   OR call_type = ANY($3::text[])
   OR {" OR ".join(map(_positive, QUANTITIES))}
GROUP BY 1, 2, 3
ORDER BY requests DESC, 1, 2, 3
LIMIT 1000
"""


class RequestCheckError(Exception):
    """The request check has no result. Carries no database details."""


async def fetch():
    from litellm.proxy.proxy_server import prisma_client

    if prisma_client is None:
        raise RequestCheckError()
    async with prisma_client.db.tx(
        max_wait=timedelta(milliseconds=STATEMENT_TIMEOUT_MS),
        timeout=timedelta(milliseconds=2 * STATEMENT_TIMEOUT_MS),
    ) as transaction:
        await transaction.execute_raw("SET TRANSACTION READ ONLY")
        await transaction.execute_raw(f"SET LOCAL statement_timeout = {STATEMENT_TIMEOUT_MS}")
        return await transaction.query_raw(QUERY, EXCLUDED_CALL_TYPES, HEALTH_CHECK_KEYS, UNMEASURED_CALL_TYPES)


class Requests:
    """Grouped rows of the last 24 hours, queried at most once a minute per process."""

    def __init__(self, load=fetch, ttl=CACHE_SECONDS):
        self.load, self.ttl = load, ttl
        self.lock = asyncio.Lock()
        self.until, self.rows = 0.0, None

    async def get(self):
        async with self.lock:
            if time.monotonic() >= self.until:
                try:
                    self.rows = await asyncio.wait_for(self.load(), 3 * STATEMENT_TIMEOUT_MS / 1000)
                except Exception:  # noqa: BLE001 - reported as failed, without database details
                    self.rows = None
                # A failure is kept as long, so a slow database is not asked again at once.
                self.until = time.monotonic() + self.ttl
            if self.rows is None:
                raise RequestCheckError()
            return self.rows


def assign(rows, findings):
    """Request counts by label: without a price, and without a cost from the provider."""
    unpriced, no_provider_cost = {}, {}
    for row in rows:
        finding = findings.get(row["model_id"])
        if finding is None:
            origin = "deleted deployment" if row["model_id"] else "no deployment"
            target, label = unpriced, f"{row['model_group'] or 'unknown model'} ({origin})"
        elif finding.kind in prices.IGNORED:
            continue
        elif finding.kind == prices.PROVIDER_COST:
            if row["cost_reported"]:
                continue  # The provider charged 0.
            target, label = no_provider_cost, finding.name
        else:
            target, label = unpriced, finding.name
        target[label] = target.get(label, 0) + row["requests"]
    return unpriced, no_provider_cost
