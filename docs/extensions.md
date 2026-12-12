# Independent provider extensions

The image includes independent provider fixes and a ChatGPT subscription
administration page. These changes are separate from the reviewed vendor import
and are checked again when updating LiteLLM.

## Manage ChatGPT subscriptions

Sign in to the dashboard as a proxy administrator and open **ChatGPT
subscriptions**. The page uses the existing dashboard session. It shows account
status, quota windows, assigned deployments and the provider's model catalog.
Choose **Add subscription**, enter a display name, and start its device
sign-in. Each subscription can be renamed without changing its model selector.
Start or cancel a device authorization, refresh an existing connection, or
**Disconnect** from this page. A different account identity requires explicit confirmation
before replacing an existing connection. The legacy `/chatgpt/ui` URL redirects
to the integrated page.

These are centrally managed subscriptions, separate from personal MCP
connections. Non-administrators cannot use the subscription administration API.
The page never asks for a second admin key or exposes stored access/refresh
tokens. Device authorization codes are available only to administrators.

The dashboard can add subscriptions without server configuration changes.
`CHATGPT_ACCOUNTS` still imports legacy aliases such as `default,account-b`;
without this setting, one `default` account is available. Imported aliases remain
in the durable registry even if removed from this environment setting. Existing
selectors and token paths remain unchanged. New accounts receive generated
aliases; their editable display names are separate from immutable IDs.

**Disconnect** removes credentials and stops further requests until sign-in.
**Retire** also prevents reconnection and retains a read-only historical entry.
Both confirmations show the currently assigned models. Retirement does not
silently reassign those models. A request that has already obtained credentials
may finish; these controls do not cancel an in-flight provider request or revoke
the provider's grant remotely. Retired entries remain available under **Retired
subscriptions** below the list of active subscriptions.

The page shows one subscription at a time. Choose it from the list or step through
with the arrows; the choice is kept in the URL and in **Fair use** and **Observed
usage**. **Rename**, **Disconnect** and **Retire** are in the card's actions menu.

Each account keeps an opaque connection revision. Confirming a different provider
identity changes the revision; token renewal and display-name changes do not.
Disconnecting preserves the historical revision. The registry and token files
must be backed up together.
The image sets `CHATGPT_TOKEN_DIR=/var/lib/litellm/chatgpt`. Mount a persistent
volume there; the container runs as UID 10001 and must be able to write it.
Token files use restricted filesystem permissions and contain credentials.
Protect that volume and its backups. This is file-backed storage, distinct
from the encrypted database storage used for personal MCP credentials.

New device authorizations do not start automatically. Set `CHATGPT_AUTO_LOGIN=true`
only if unattended device-authorization initiation is desired. Existing signed-in
accounts refresh in the background. Starting the unconfigured image does not
connect a ChatGPT account or consume subscription quota.

**Subscription models** lists the LiteLLM models that use each provider model.
Follow a model name to open its details. Each link shows the routing mode and
subscription count, including models assigned only to other subscriptions.

If only other subscriptions use the provider model, choose **Add to** beside
the existing model. Compare **Current** and **After saving**. Accept distribution
or add a reserve to a fixed or preferred model to keep the current order.
Choose **Save assignment** to update just this model. If the subscription already
serves the model, follow its link to edit it. Use **Models + Endpoints → Add Model**
with a different public name to create a separate fixed model.

To publish a model in the dashboard, choose **Add** beside an available
model on the subscription card. The form suggests the model name without
`chatgpt/`. With one compatible connection it selects **Fixed subscription**.
With several it selects **Distribute requests** across all compatible connected
subscriptions, starting with the card you opened. Change the name or routing
before saving. To start without these suggestions, select
**ChatGPT Subscription** in **Models + Endpoints → Add Model**, then choose a
connected subscription and its offered model. Existing database models can change
their subscription in the model edit form. Configuration-backed models display
their assignment but remain read-only.

The server checks the selected subscription and current model catalog when saving.
See [Codex client version](#codex-client-version) when a new model is missing
from a subscription card.
If the catalog is unavailable, retry after refreshing the connection. Existing
models remain visible. A fixed assignment cannot fall back to another model or
use a caller-supplied subscription selector; disconnecting its account makes new
requests fail until it is connected again. Multiple deployments cannot share a
fixed-assignment public name. If a public name is taken by a managed model,
follow **Open** beside the name field and edit that model's subscriptions.
Choose a different name to publish a separate model.
Changes use the existing database model storage and
survive proxy restarts.

For reserves, choose **Preferred subscription with reserves** in the native model
form. Add compatible subscriptions and arrange them in preference order. Each
model keeps its own assignment; the first eligible subscription handles the
request. Up to sixteen distinct subscriptions can belong to one model. The model
remains one editable database record and one public model name. Native model
RPM/TPM limits, when enforcement is enabled, and the model concurrency limit remain
shared across its members. Adding subscriptions does not multiply those limits.
Pause and resume apply to the whole model on every worker. Native cache and
process-local semaphore semantics remain unchanged.

Rate limits, temporary provider failures and rejected credentials can move a
request to another assigned subscription, at most once per member. Invalid client
requests do not consume the remaining reserves. Provider `Retry-After` and the
model's cooldown are both respected. Rejected credentials stay unavailable until
renewed; request handling never starts a sign-in. Expired credentials that can be
refreshed remain eligible. If no member is eligible, reconnect an account or wait
for its cooldown. Native cooldown sharing between workers uses the configured
Redis cache; without Redis, cooldown memory remains local to each worker.
The model details show connection and cooldown eligibility for the saved
assignment, with a refresh action and the observation's cache scope. A connected
account is not a guarantee that a request can run; request limits are checked at
use. Disconnect and retire confirmations list every assigned model, including
models where the account is a reserve or distribution member.

The existing stream boundary is preserved. An initial HTTP failure may select a
reserve before streaming starts. Once lifecycle frames or generated content have
been forwarded, an interrupted stream ends without appending another account's
response. Cancellation never starts a reserve request. Chat Completions can buffer
lifecycle-only frames and return an error before committing its streaming HTTP
response. Logs record physical attempts, the routing mode, and actual reserve
switches. Skipped unavailable members do not become attempts.

Selection reads the current saved assignment and checks it again before provider
dispatch. Membership changes, deletion and rename therefore cannot make a stale
worker send to a removed member. The public parent ID remains the ordinary model
log filter; each attempt also records its stable member deployment ID.

A subscription model can be the target of a `model_group_alias` or a member of a
routing group. The router hands out such members under the alias or group name;
the currency check accepts that name as long as it still routes to the saved
model, so a renamed or deleted model is still rejected. Inside a routing group the
member's eligible subscriptions take the member's place and priority, and the
group's strategy and order fallback choose between all members. If access or fair
use excludes every subscription of the member, the group continues with its other
members; only when no member remains does the caller receive the 403 or 429. The
reserve retry budget applies when the subscription model is called directly.

Inspect `metadata.subscription_skipped` in `GET /spend/logs/v2` to see which
assigned members selection excluded. Each record identifies the subscription,
member and parent model, the reason and the time it was observed. Cooldown
records include the status code, `cooldown_started_at` and expiry (`retry_at`)
from the router cache. Fair-use records include the IDs, reset times, share and
allowance of all blocking windows. Their `retry_at` is the earliest of those
resets. Access denials carry no retry time. Records can appear alongside a
successful subscription attempt or on a persisted row for a denied request.

On a successful response served without a subscription,
`x-litellm-subscription-skipped` summarizes the skips in this order:
`fair_use`, `cooldown`, `access_denied`. Among skips with the same reason, the
earliest retry time wins. `x-litellm-subscription-retry-at` and the
`x-litellm-fair-use-*` values describe that same skip and, for fair use, its
earliest resetting window. The retry time is a hint for when to reevaluate
eligibility. Cooldown creation also produces an INFO entry with the
subscription display name, model group, status code and duration.

After connecting an account, **Assign to models** opens an optional review of
existing ChatGPT models. Compatible reserve models append the account last;
distribution models add it to their membership. Deselect any model to leave it
unchanged. Fixed models start unselected and require an explicit replacement or
mode change. The review shows current and proposed memberships before saving.
Matching uses the upstream model ID, not the public model name. Configuration-backed
models are shown with a read-only explanation; unavailable catalogs offer retry.

Saving rechecks catalog eligibility, administrator access and each full model-row
version. Concurrent edits cause a per-model conflict instead of an overwrite.
Successful rows stay saved when another row fails. Refresh the review after a
conflict; already assigned accounts are not added twice. A failed assignment does
not disconnect the account, and signing in alone never changes model routing.

Configuration-managed deployments can still use an explicit account alias:

```yaml
credential_list:
  - credential_name: subscription-default
    credential_values:
      api_key: chatgpt-account:default
model_list:
  - model_name: subscription-model
    litellm_params:
      model: chatgpt/<model-id-from-the-account-catalog>
      litellm_credential_name: subscription-default
```

The `chatgpt-account:` value is an account selector, not a provider secret.
Missing or unknown selectors fail instead of falling back to another account.
Request logs record the subscription actually used at each provider attempt. Catalog visibility does not
automatically create a model deployment.

### Codex client version

The model list on a subscription card comes from OpenAI, not from the model
catalog. The proxy requests it as a Codex CLI client, and OpenAI lists only
models whose minimum client version is at most the reported version. The proxy
reports Codex CLI 0.177.1, the first version that lists GPT-6.3.

When OpenAI releases a model that a ChatGPT subscription offers in Codex but the
card does not list:

1. Find the model's `minimal_client_version` in `codex-rs/models-manager/models.json`
   of the [Codex repository](https://github.com/openai/codex).
2. On a running gateway, set `CHATGPT_CODEX_CLIENT_VERSION` to a released Codex
   version at least that high and restart the proxy. The model appears on the card
   without a new image.
3. Raise the default of `CODEX_CLIENT_VERSION` in
   `litellm/proxy/extensions/chatgpt_subscriptions/service.py` and the version in
   this section and in `docs/customizations.md`.

The version affects only the model list. Requests to subscription models do not
send it.

## Distribute model requests

Choose **Distribute requests** in a model's subscription routing settings and add
its compatible subscriptions. Each new request gives every available selected
subscription equal preference through LiteLLM's native random selection. Counts
can differ; this policy does not measure remaining quota or promise equal totals.
The choice applies to this model and leaves global routing unchanged.

The availability, cooldown and stream rules above apply to distribution too.
Recovered members can rejoin. Editing membership changes which accounts new
requests may use. The same editor also offers a fixed account or an ordered
preferred account with reserves; distribution ignores list order. Cross-member
attempts in distribution are recorded as retries rather than reserve switches.

## Grant subscriptions to teams and users

Proxy administrators can read or replace grants with
`GET` or `PUT /chatgpt/api/accounts/{name}/access`. The body contains
LiteLLM team and user IDs, for example `{"teams":["engineering"],"users":[]}`.
Two empty lists allow everyone. A user grant or the key's team grant allows
access. A key without a team uses the user's current team memberships.
On each subscription card, **Edit access** selects teams and users, and **Edit fair use**
sets the 5-hour and weekly thresholds or turns fair use off.
Directory lookups are cached for 60 seconds. Unknown IDs stay in the registry
and appear in admin status. Retired accounts have read-only settings.

Inference and the model catalog apply grants to every caller, including proxy
admins. Admin model management shows the full inventory. Fixed, priority,
distribution and configuration-backed groups select from permitted members.
For a mixed configuration group the router filters deployments for each request,
including selectors stored in named credentials. The transport checks the selected
subscription again before sending. A model without a permitted member returns
HTTP 403 with error type `subscription_access_denied`.

## Fair use

The proxy checks each connected subscription's Codex quota every
`CHATGPT_FAIR_USE_REFRESH_SECONDS` (default 60), independently of monitoring.
Fair use defaults to enabled. The primary window becomes scarce at 60% used
and the secondary window at 80%. Plans assign windows differently: most report
a 5-hour primary and a weekly secondary window, while some business plans
report only a weekly primary window. Fair use evaluates the windows a plan
reports, and the status and error messages name each window by its duration.
Read or replace these settings with
`GET` or `PUT /chatgpt/api/accounts/{name}/fair-use`. The fields are
`enabled`, `primary_threshold` and `secondary_threshold`. Thresholds accept
integers from 1 through 100. Back up `CHATGPT_TOKEN_DIR` (registry and tokens)
before upgrading. The first registry write saves version 2, which images
without this feature cannot read. Restore the backup to roll back.

Each window starts at its reset time minus its duration. A user's share is
their fraction of price-weighted consumption multiplied by the provider's
used percentage. Each attempt weights uncached input, cached input and output
at the upstream model's LiteLLM rates. Missing cache counts or rates use the
input rate. Status reports both raw tokens and consumption in fair-use units.
Consumption is independent of spend.

Administrators can read or replace overrides with
`GET` or `PUT /chatgpt/api/fair-use/model-weights`. Use upstream model IDs.
Set `like` to inherit another model's effective rates (one level), `factor`
to scale the reference rates (0–100), or `input` and `output` with optional
`cache_read` to set per-token rates. Changes apply to the whole current window.
Unpriced models use the list rates of `CHATGPT_FAIR_USE_REFERENCE_MODEL`
(default `gpt-6-sol`) and are flagged in model-weight status. If the reference
has no usable price, status reports `reference_fallback` and the proxy uses
2e-6 for input, 1e-5 for output and 2e-7 for cache reads.

A user's allowance is 100 times their factor divided by the sum
of active users' factors. An attempt without usage counts toward activity
with zero tokens. Both calculations include the current caller. A user without
a user ID is counted under `key:` followed by the key hash.

Use `GET` or `PUT /chatgpt/api/fair-use/factors` with a body such as
`{"teams":{"engineering":2},"users":{}}`. Factors range from 0 through 10.
A user factor takes precedence over the highest applicable team factor.
The default is 1. For other active users the calculation uses the team of
their latest attempt in that window. A factor of 0 exempts the user and
excludes them from the allowance denominator. A single active user is exempt.

When a window is scarce and the caller has reached their allowance, routing
skips that subscription. If every permitted member is throttled, the proxy
returns HTTP 429 with type `fair_use_limit` and `Retry-After` in seconds to
the earliest blocking reset. Policy denials end routing without a deployment
failure or cooldown. A reading without any window, an invalid window, an
expired window and a reading older than three refresh intervals allow the
request through the fair-use check.

Successful responses with current quota carry `x-litellm-fair-use-share`,
`x-litellm-fair-use-allowance` and `x-litellm-fair-use-reset`. They describe
the dispatched account at admission, using the window with the smallest gap
between allowance and share. Streams include them in the initial HTTP headers.

`GET /chatgpt/fair-use/me` shows the authenticated caller's usage on permitted
subscriptions. `GET /chatgpt/api/fair-use/status` shows quota freshness, users,
thresholds and unknown grant or factor IDs to administrators. Policy updates
write before and after settings to the proxy audit log when enabled.

Open **Fair use** beside **Observed usage** to review limits and reset times, change
team or user factors, and edit model weights. Any signed-in user can open
**My subscription usage** to see their own shares, allowances and reset times
for permitted subscriptions.

Counters use the proxy's coordination Redis when configured and process memory
otherwise. On first use and window rollover the proxy rebuilds counts from
retained spend logs, then adds live attempts once per attempt ID. Window
membership uses the attempt start or, for older records, the request start.
Without a database the rebuild uses only live attempts available in the cache. Multi-worker installations
need shared Redis for live counters.

## Find subscription requests

In **Logs**, the Subscription column shows the name recorded when each request
was sent. Open a request to see its attempts, outcomes, order, connection revision,
and observed token usage. **Filter logs for …** selects that subscription across
renames; the link preserves the selected time window. Existing log access rules
still apply.

Attribution is stored with ordinary spend logs and follows their retention policy.
It does not create extra spend records or change model names. Cache-only and older
records have no provider-attempt attribution. Missing provider usage is shown as
unknown, including interrupted streams; no token estimate is presented as observed
subscription usage. Names and connection revisions are historical snapshots and
do not expose provider account identifiers or credentials.

## Compare observed subscription usage

Open **Observed usage** from subscription management, or use the link on an
individual subscription. Choose **From (UTC)** and **Through (UTC, inclusive)**,
then **Apply period**. **View logs** keeps the subscription and exact time range;
**Connection history** separates observations by connection revision. Renamed and
retired subscriptions retain their recorded names and revisions.

The metrics come from retained request logs, independently of current model
assignments. Logical requests count distinct gateway-generated request IDs per
subscription. Provider attempts count distinct attempt IDs within those logical
requests. Failed attempts count the failure outcome; cancellation and incomplete
attempts remain visible in logs. Reserve switches count actual attempts reached
through ordered reserve routing, on the destination subscription. Distribution
retries are not reserve switches. A logical request may use several subscriptions,
so per-subscription request counts cannot be added to obtain a gateway total.

Token sums include only recorded usage and show the number of attempts without
usage. If no value was recorded, the total is **Unknown**. A partial sum is labeled
**recorded**, not presented as a complete total. These observations do not estimate
provider quota, reset windows or per-request subscription fees.

Aggregation runs in the database over the same inclusive, second-precision UTC
request-start window used by the log link. Duplicate callback snapshots count each
attempt once, preferring a terminal snapshot over an incomplete one; raw log rows
can therefore outnumber logical requests. Cache hits never create provider usage.
The coverage panel separately reports unattributed ChatGPT records and records
whose provider is unknown. Neither is assigned by parsing a model name. Known
other providers are excluded from these gap counts. The oldest retained log is
shown, but complete historical coverage remains unknown: deleted or unlogged
requests cannot be reconstructed.

The overview uses the existing native-admin/dashboard-session boundary. It exposes
no provider identities or credentials. Its generated API types are refreshed with
`npm run gen:api -- --subscription-usage` in the dashboard directory and the same
backend Python environment used for the other scoped contracts.

## Monitor subscriptions

Monitoring is disabled unless `CHATGPT_MONITORING_API_KEY` is configured.
Requests use `X-Monitoring-Key`; this key does not grant administration access.

- `GET /chatgpt/accounts`: redacted status and quota overview. Each row has
  the alias (`account`), `display_name` and `subscription_id`, the id that
  spend logs record in `subscription_attempts`. It omits email addresses and
  provider account ids.
- `GET /chatgpt/accounts/{name}/usage`: account quota data.
- `GET /chatgpt/accounts/{name}/usage/prtg`: generic PRTG channel response.

`{name}` is the subscription alias or the display name of exactly one active
subscription. Dashboard-created subscriptions have generated aliases such as
`sub_<hex>`, so sensors can use the display name; renaming the subscription
then changes the sensor URL. Plans that report only a weekly window need
`windows=primary`. A sensor for a retired subscription reports an error that
names the retirement.

Monitoring timestamps default to UTC; `CHATGPT_MONITORING_TIMEZONE` selects an
IANA timezone. Monitoring responses omit device authorization codes.

No monitoring endpoint, organization certificate, deployment address or account
credential is configured in the distributed image.

## Monitor models without a price

A model without a price costs 0 USD and raises no error, so budgets and spend
reports miss it. `GET /unpriced-models/prtg` reports such models in the PRTG
format of the subscription monitoring. It only reads, and changes neither
requests nor prices.

The endpoint is disabled (503) unless `UNPRICED_MODELS_MONITORING_API_KEY` is
set. Without it, the route reads neither the router nor the database. Requests
send it as `X-Monitoring-Key`. The key grants no other access, and
the subscription monitoring key does not work here.

| Channel | Counts |
| --- | --- |
| Unpriced Deployments | Deployments without own prices and without a catalog price for their mode |
| Incomplete Deployments | Deployments with own prices that lack fields LiteLLM does not complete |
| Unverified Deployments | Informational: only fields are missing whose effect on the billed cost is not verified |
| Provider Cost Deployments | Informational: billed only by the cost the provider reports |
| Unpriced Requests 24h | Requests that consumed something and cost 0 USD |
| Requests Without Provider Cost 24h | Requests to provider cost deployments for which the provider reported none, for example aborted streams |
| Request Check | 1 if the request check worked, 0 if it failed |

The message names the affected deployments and the missing fields, shortened to
fit a PRTG message. Deployments that share a model name are told apart by the
start of their deployment ID. The response contains no credentials, API bases,
users or request contents.

How deployments are judged:

- Prices come from `litellm_params` and `model_info` and, without own prices,
  from the catalog entry of `base_model` or of the model name.
- An explicit price of 0 is intended, for example for self-hosted models. So is
  a catalog price of 0. Set the price in `litellm_params`: `/model/new` and
  `/model/update` ignore prices in `model_info`.
- Own prices are compared with the catalog. Fields that the router completes are
  not missing. LiteLLM 1.109.5 completes the cache read and cache write price,
  the one-hour cache write price, the 200k cache prices, and service tier
  prices, but only if the deployment has an input price. It does not complete output prices,
  272k surcharges, or the 12-hour cache write price, which is then billed at the
  base cache write price.
- For token prices named as missing, an effect on the billed cost was measured
  with 1.109.5. Audio and image cache prices showed none, and refined prices of
  other units, such as per resolution, were not measured. Both are information
  only.
- Service tier, batch and tool prices do not count as missing. Prices per image,
  second, character or page do not require token prices.
- OpenRouter deployments are billed by reported cost for chat, Responses,
  Messages, images and decisions. LiteLLM ignores the reported cost of
  embeddings and speech, so these need a price.
- ChatGPT subscriptions, auto routers and blocked deployments are left out.
  Wildcard deployments have no price of their own; their requests are checked.

How requests are judged:

- Successful requests of the last 24 hours with 0 USD count if the spend log
  holds tokens, seconds, images or pages.
- The spend log holds no quantity for speech, rerank and most transcription
  requests. A successful one counts without it.
- Realtime sessions without tokens or billed seconds do not count.
- Cache hits, failed requests, MCP calls, the proxy's own health checks, and
  requests to free, blocked or subscription deployments do not count. Health
  checks are recognized by their key, because any client can set their tag.
- Requests whose deployment no longer exists are counted and labeled. So are
  requests without a deployment, such as pass-through requests.
- A stream the provider breaks off is logged as failed and does not count. One
  the client leaves is logged as successful and counts.

The database query covers 24 hours, uses the index on the start time, stops
after five seconds, and is cached for one minute per worker. If it fails, the
deployment channels remain, the two request channels are left out, and
**Request Check** is 0. Without a database, the request check always fails.

## Generate images with OpenRouter

Add an OpenRouter model with **image_generation** mode and its upstream model ID,
then select it in the Playground's image-generation view. Existing named
credentials work unchanged. Dedicated image models use OpenRouter's `/api/v1/images`
API with a text prompt; no custom API base is needed.

Known chat/image models retain their existing chat-completions route, including
OpenRouter `:variant` suffixes. Registered OpenRouter model metadata declaring both
text and image output also retains that route. Other image models use the native
Image API without a discovery request. To select a route explicitly, set the
model's API base to the complete URL ending in `/images` or `/chat/completions`.
An explicit endpoint takes precedence over automatic model selection.

Native requests preserve `size`, `quality`, and `n`: pixel sizes are not approximated
and quality is not converted into resolution. `size=auto` leaves dimensions to the
provider. Native `resolution`, `aspect_ratio`, and provider routing settings can
be supplied through `extra_body`. Unsupported adapter parameters and malformed
values fail before dispatch. Valid combinations remain model/provider-dependent;
check [OpenRouter's capability documentation](https://openrouter.ai/docs/guides/overview/multimodal/image-generation)
and the model's image endpoint metadata. Providers can reject unsupported sizes
or image counts; quality has an effect only on providers with a quality control.

The buffered response contains base64 images (`response_format=b64_json`, also the
default). Hosted-URL responses, editing/reference images, and streaming previews
are outside this adapter's scope. Image media types are preserved in
`data[].provider_specific_fields.media_type`; the Playground displays PNG, JPEG,
WebP, and SVG and retains the PNG fallback for providers without media metadata.
Provider-reported cost is retained. Token usage is reported only when the provider
supplies the counts; per-image cost is not converted into invented token usage.

## Talk to GPT-Live on Azure

GPT-Live is a full-duplex voice model. It keeps talking while background work
runs and hands that work to the client. Clients connect to
`wss://<proxy>/v1/live/sessions` with a virtual key or an OIDC API token and name
a public model in the first event:

```json
{
  "type": "session.start",
  "session": { "model": "gpt-live-1", "instructions": "Answer briefly." }
}
```

Add the model like any Azure model: `azure/<deployment>` with the resource's
API base and credential. A named credential works too. The deployment must run
`gpt-live-1`. If its name differs, set `base_model: azure/gpt-live-1` in the
model info or set `input_cost_per_second`. Without a price the session is
refused. Turn off the background health check for the model, because the
Realtime health check calls a path that GPT-Live does not serve.

The proxy checks the key's model access, budget, limits and pre-call hooks
before it connects. The router picks the deployment and resolves its
credentials, which never reach the client. Azure receives the start event with
the deployment name as model. Then the proxy forwards Azure events unchanged and
accepts these client events: `session.input_audio.append`,
`session.input_audio.mute`, `session.input_audio.unmute`,
`session.instructions.append`, `session.thinking.append`,
`session.commentary.append` and `session.close`. Any other event is answered
with an `error` event and dropped; the session continues. Binary or malformed
frames, duplicate fields and frames over 256 KiB end the session.

Only client delegation is accepted. With Responses delegation Azure would call
the background model itself, outside the proxy's keys and logs. In client
delegation the client receives `session.delegation.created`, runs the task as an
ordinary request through the proxy, for example `/v1/responses` with any model
and its tools, and returns the result:

```json
{
  "type": "session.commentary.append",
  "delegation_id": "<delegation.id>",
  "content": "It is about 8 pm in Tokyo."
}
```

`session.thinking.append` with the same ID adds quiet progress context. The
delegation event carries no text. The task follows from the transcript events
since the previous delegation.

Sessions end after `GPT_LIVE_MAX_SESSION_SECONDS`, 1800 by default. When the
client disconnects or the limit is reached, the proxy sends `session.close` so
Azure reports the final usage. Budgets are checked when a session starts, not
during it.

Each session produces one log entry with call type `_arealtime`. Its cost is the
session seconds Azure reports in `session.closed`, multiplied by the model's
price per second. Silence counts, because Azure bills the session duration. If
the connection breaks before `session.closed`, the time since `session.started`
is billed when it exceeds the last reported value.
`metadata.spend_logs_metadata.gpt_live` records the seconds, their source, the
deployment, the number of client delegations and why the session ended. Audio
and transcripts are not logged. A session that Azure refuses is logged as a
failure without cost.

### Connect over WebRTC

With WebRTC the audio flows directly between the device and Azure; the proxy
handles the setup and the control channel. Send the session and the SDP offer
to the same path:

```http
POST /v1/live/sessions
Authorization: Bearer <virtual key>

{"session": {"model": "gpt-live-1", "delegation": {"type": "client"}},
 "transport": {"type": "webrtc", "sdp": "v=0..."}}
```

The proxy runs the same checks as for the WebSocket and forwards the offer to
the deployment. An `OpenAI-Safety-Identifier` header is passed on. The answer
is `201` with `{"session": {"id": "<id>"}, "transport": {"type": "webrtc", "sdp": "<answer>"}}`.
Azure's own refusals, such as an offer without audio, keep their status and
message.

Right after the setup the proxy opens its own control connection to the
session. It records usage, enforces `GPT_LIVE_MAX_SESSION_SECONDS` and bills
the session even if the client never attaches. To receive transcripts and
delegations, connect to `wss://<proxy>/v1/live/sessions/<id>/attach` with the
same key. Events that arrived before the attach are replayed, up to 200. A
different key gets 403; an unknown or ended session gets 404. Only one client
can attach at a time. The attach accepts the same client events as the
WebSocket, including `delegation_id: null`. Unsupported events are dropped and
logged without an `error` event, because clients may end the conversation on
any error.

Billing starts with the setup. If Azure closes the control connection without
`session.closed`, for example after the device hung up, the time since the
setup is billed.

WebRTC sessions live in the memory of the worker that created them. With more
than one proxy worker, route the attach to the same worker or use a single
worker.

GPT-Live through OpenAI's own API and Responses delegation are not supported.

### Try GPT-Live in the Playground

Select the endpoint `/v1/live/sessions`, the model and a voice, then click
**Connect** and speak. The page uses the WebSocket, so audio runs through the
proxy, needs no direct UDP path to Azure and works with several workers. The
browser sends the key as the WebSocket subprotocol
`openai-insecure-api-key.<key>`, as on `/v1/realtime`.

The microphone is available on HTTPS pages and on localhost only. The list
contains the voices of OpenAI's Live API reference. Microsoft documents only
the default, `marin`; Azure may refuse others. GPT-Live has no event for typed
messages, so the pane has no text field. The page answers every delegation with
the note that no tools are available. **Mute** keeps the session open and
billed; **Disconnect** ends it.

The endpoint lists models whose price entry names `/v1/live/sessions`. A
deployment with another name needs `base_model: azure/gpt-live-1`. Azure
Realtime models without known endpoints are offered on both endpoints.

## Translate speech with Azure Realtime Translate

Azure Realtime Translate turns continuous speech into translated audio and
text. Clients connect with a virtual key or an OIDC API token:

```text
wss://<proxy>/v1/realtime/translations?model=<public model>
Authorization: Bearer <virtual key>
```

`model` must be the only query parameter. Add the model like any Azure model:
`azure/<deployment>` with the resource's HTTPS origin as API base, a credential
and `realtime_protocol: GA`. The deployment must run `gpt-realtime-translate`.
If its name differs, set `base_model: azure/gpt-realtime-translate` in the model
info. The price comes from `input_cost_per_second` of the deployment or from
LiteLLM's price list, otherwise from Microsoft's list price of USD 2.04 per
audio hour. Turn off the background health check for the model.

The proxy checks the key's model access, budget, limits and pre-call hooks
before it connects, and the router picks the deployment. Then the client sets
the output language and appends base64 PCM16 mono audio at 24 kHz:

```json
{"type": "session.update", "session": {"audio": {"output": {"language": "en"}}}}
{"type": "session.input_audio_buffer.append", "audio": "<base64 pcm16>"}
```

Azure streams `session.output_audio.delta` and
`session.output_transcript.delta` while audio keeps coming; there is no
`response.create`. A `session.update` may also set
`audio.input.noise_reduction` to `{"type": "near_field"}`, `{"type": "far_field"}`
or `null`, and `audio.input.transcription` to `{"model": "gpt-live-transcribe"}`
or `null`. The transcription model is an Azure model name, not a proxy alias,
and needs no model entry or key permission of its own. Source text then arrives
as `session.input_transcript.delta` on the same socket.

Any other event, other session settings, duplicate fields, binary frames and
frames over 256 KiB end the session with an `error` event and close code 1008.
An `error` from Azure ends the session with code 1011; its details are not
forwarded, because they can echo request data. Sessions end after
`LITELLM_TRANSLATE_MAX_SECONDS`, 600 by default, at most 3600.

Each session produces one log entry with call type `_arealtime`. Azure reports
no usage for translations, so the proxy counts the audio bytes it forwarded:
the cost is the input audio seconds multiplied by the price per second. Sent
silence counts; idle time and output do not.
`metadata.spend_logs_metadata.realtime_translation` records the input and output
seconds, the deployment, the Azure session ID and why the session ended. Audio
and transcripts are not logged. A session that Azure refuses is logged as a
failure without cost.

Empty sessions are not logged: Azure accepted them, no audio went either way
and the client closed normally. Clients open these to check that the service
is reachable. Set `LITELLM_TRANSLATE_LOG_EMPTY_SESSIONS=true` to log them with
zero cost. Sessions without audio that end any other way, for example with a
rejected event or a broken connection, are always logged.

Translation models are refused on `/v1/realtime` and on the realtime HTTP
endpoints, because those would reach Azure without the duration limit and the
audio count.

## Talk to Nova Sonic on Bedrock

Amazon Nova Sonic is a speech-to-speech model on Bedrock. Clients that speak
Bedrock's own event format for `InvokeModelWithBidirectionalStream` connect
with a virtual key or an OIDC API token and name a public model:

```text
wss://<proxy>/v1/sonic/sessions?model=<public model>
Authorization: Bearer <virtual key>
```

Add the model as `bedrock/amazon.nova-2-5-sonic` with `aws_region_name` of a
region that serves it, for example `eu-north-1`, and the usual AWS credentials
(`aws_access_key_id` and `aws_secret_access_key`, a role or a named
credential). The credentials only need `bedrock:InvokeModel` on the model. If
the deployment uses another model ID, set
`base_model: bedrock/amazon.nova-2-5-sonic` or the four token prices
`input_cost_per_audio_token`, `input_cost_per_token`,
`output_cost_per_audio_token` and `output_cost_per_token`. Without a price the
session is refused.

The proxy checks the key's model access, budget, limits and pre-call hooks,
and the router picks the deployment. Its credentials stay on the server. Every
WebSocket text frame carries one Bedrock event and is forwarded as it is:

```json
{"event": {"sessionStart": {"inferenceConfiguration": {"maxTokens": 1024}}}}
{"event": {"audioInput": {"promptName": "p", "contentName": "mic", "content": "<base64 pcm16>"}}}
```

The client may send `sessionStart`, `promptStart`, `contentStart`,
`audioInput`, `textInput`, `toolResult`, `contentEnd`, `promptEnd` and
`sessionEnd`. Tools run on the client: `promptStart.toolConfiguration` accepts
only `toolSpec` entries with `name`, `description` and `inputSchema`, plus
`toolChoice`. When Nova sends `toolUse`, the client does the work, for example
as an ordinary proxy request, and answers with `toolResult`. Bedrock's output
events reach the client unchanged, including events that are not documented
yet, such as `userSpeechStart`.

Errors from the proxy itself have their own shape, so they cannot be mistaken
for a Bedrock event:

```json
{
  "error": {
    "type": "invalid_request_error",
    "message": "Event usageEvent is not supported."
  }
}
```

An unsupported event or tool configuration is answered this way and dropped;
the session continues. Binary or malformed frames, duplicate fields and frames
over 256 KiB end the session. A Bedrock exception ends it with close code 1011;
the error frame carries the exception name, such as `ValidationException`, as
its type and Bedrock's message.

Bedrock ends a stream after at most 8 minutes. The proxy then closes the
WebSocket; the client opens a new session and passes the earlier conversation
as text. When the client disconnects, the proxy closes open content, the prompt
and the session in Bedrock's order, so that Bedrock reports the final usage.

Each stream produces one log entry with call type `_arealtime`. Its cost comes
from the last `usageEvent`: speech and text tokens in both directions, each
multiplied by its price. `metadata.spend_logs_metadata.nova_sonic` records the
tokens, the deployment, the number of tool uses and why the stream ended. Audio
and transcripts are not logged. A stream that Bedrock refuses is logged as a
failure without cost.

`/v1/realtime` with Bedrock models keeps upstream's translation to the OpenAI
Realtime protocol.

### Try Nova Sonic in the Playground

Select the endpoint `/v1/realtime`, the model and one of Amazon's voices, then
click **Connect**. The Playground uses the translated protocol with the voices
of Nova 2 and 2.5 Sonic and declares the 24 kHz it sends through the proxy's
`input_sample_rate_hertz` session setting. Clients that send `pcm16` without
that setting are declared to Bedrock as 16 kHz. After the microphone was used,
the page keeps the audio stream open with silence until you disconnect, because
Nova needs a continuous stream to detect the end of a turn and to accept typed
messages. Bedrock can bill this input.

## Provider behavior

- ChatGPT accepts the standard client request shape and handles an upstream SSE
  response even when the upstream omits its content type.
  Chat Completions, including streaming Playground requests, use the subscription's
  Responses backend even for models available only in its live catalog.
- Parallel streamed tool calls keep their arguments attached to the correct call.
- OpenRouter speech requests can use the existing provider speech configuration.
- An MCP session belonging to another owner is reported as unavailable. Existing
  owner binding and authorization checks remain in force.
- The optional OpenRouter Jev classifier is available as a custom complexity-router
  plugin. It is not enabled by default and requires explicit provider credentials
  and routing configuration.
  Its plugin path is
  `litellm.router_strategy.complexity_router.openrouter_jev.jev_classifier`.
  When enabled, it sends bounded user-message text through OpenRouter for
  classification. The destination model may differ from the model that answers
  the request; system/assistant messages and images are not included.

## Verify an image

```sh
python3 scripts/test_extensions.py litellm-noenterprise:1.109.5
python3 scripts/test_openrouter_images.py litellm-noenterprise:1.109.5
python3 scripts/test_playground_live.py litellm-noenterprise:1.109.5
python3 scripts/test_identity.py litellm-noenterprise:1.109.5
python3 scripts/test_identity.py litellm-noenterprise:1.109.5 --response-cache --test-pattern test_unpriced_models.py
```

The unpriced model check needs its own database and provider, so the general
identity run skips it.

The OpenRouter browser check requires the pinned Playwright dependencies in
`upstream/litellm/tests/e2e/ui` and exercises the public proxy API, named credential resolution, and
PNG/JPEG/SVG rendering with a controlled provider fixture. The voice check needs the same
dependencies and `openssl`. It runs the Playground with a synthetic microphone against a
synthetic Azure and the real Bedrock translation with a replaced network client.

Extension checks run installed code with synthetic accounts and local mock
services. They require no real subscription, deployment credentials or external
provider requests. They do not establish live provider compatibility.

The log UI uses the generated filter and attempt types in
`subscription-logs-schema.d.ts`. Regenerate them with
`npm run gen:api -- --subscription-logs` in the dashboard directory and a Python
environment containing the current backend. The scoped export reads the actual
`/spend/logs/ui` route and the backend `SubscriptionAttributionMetadata` type.
The native route still describes Prisma metadata as generic JSON; the separate
attribution component documents its reserved fields without changing legacy
SpendLogs serialization. The UI defensively reads older or incomplete metadata
and retains its existing pagination response handling.

Bulk review bindings are generated from the dedicated admin routes with
`npm run gen:api -- --subscription-bulk`. The review version is checked atomically
by the existing model update service; ordinary model validation, encryption,
audit logging and router refresh still apply.
