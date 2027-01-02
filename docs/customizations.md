# Changes from upstream LiteLLM

This register lists every deliberate difference between this distribution and
upstream LiteLLM 1.109.5. Use it to understand what the image adds, and to
check each change again when updating to a new upstream release
([update procedure](upstream.md#update-to-a-selected-release)).

Usage and configuration live in the feature guides:
[identity and personal MCP](identity.md) and
[provider extensions](extensions.md). This page records what changed,
where it lives, and which pull request introduced it.

## How changes are kept separate

- The `vendor/litellm` branch holds the reviewed original upstream bytes.
  `upstream/manifest.json` records each file's hash
  ([reviewed source](upstream.md#reviewed-source)).
- New behavior lives in new modules where possible, mainly under
  `litellm/proxy/extensions/`. Upstream files receive narrow hooks that call
  into these modules.
- Changes to upstream files are ordinary commits on `main`. They are not
  vendor provenance and are not checked against the import manifest.
- Extension modules read and change router state only through the router's
  public accessors: `registry()`, `settings()`, `health()` and `apply()`.
  LiteLLM 1.109.5 deprecates the older members such as `model_list`,
  `cooldown_cache` and `get_model_list`, and plans to remove them. Test
  doubles of the router follow the same accessors.

List the current differences, excluding tests:

```sh
git fetch origin refs/heads/vendor/litellm:refs/remotes/origin/vendor/litellm
git diff --name-status origin/vendor/litellm origin/main -- upstream/litellm \
  | grep -vE '\.test\.|/tests?/|test_'
```

On 2026-11-14 this showed 80 modified and 79 added upstream files, without
test files.

## Overview

| Change                                                                                          | Pull requests | Guide                                                                         |
| ----------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------- |
| [Enterprise-free source selection and image](#enterprise-free-distribution)                     | #8            | [upstream.md](upstream.md)                                                    |
| [OIDC browser identity and provider-token API access](#oidc-identity)                           | #8            | [identity.md](identity.md)                                                    |
| [OIDC setup in SSO Settings, account linking, Entra preset](#oidc-settings-and-account-linking) | #28, #31, #33 | [identity.md](identity.md#configure-in-the-dashboard)                         |
| [Personal MCP connections](#personal-mcp-connections)                                           | #8            | [identity.md](identity.md#manage-personal-connections)                        |
| [Provider compatibility fixes](#provider-compatibility-fixes)                                   | #16           | [extensions.md](extensions.md#provider-behavior)                              |
| [ChatGPT subscriptions](#chatgpt-subscriptions)                                                 | #16, #24      | [extensions.md](extensions.md#manage-chatgpt-subscriptions)                   |
| [OpenRouter image generation](#openrouter-image-generation)                                     | #26           | [extensions.md](extensions.md#generate-images-with-openrouter)                |
| [GPT-Live voice sessions on Azure](#gpt-live-on-azure)                                          | #35, #37      | [extensions.md](extensions.md#talk-to-gpt-live-on-azure)                      |
| [Azure Realtime Translate](#azure-realtime-translate)                                           | #38, #40      | [extensions.md](extensions.md#translate-speech-with-azure-realtime-translate) |
| [Model prices in the dashboard](#model-prices-in-the-dashboard)                                 | #66           | —                                                                             |
| [Nova Sonic voice sessions on Bedrock](#nova-sonic-on-bedrock)                                  | #45           | [extensions.md](extensions.md#talk-to-nova-sonic-on-bedrock)                  |
| [Model catalog](#model-catalog)                                                                 | #64           | [upstream.md](upstream.md#model-catalog)                                      |
| [Playground voice models](#playground-voice-models)                                             | #68, #79, #80 | [extensions.md](extensions.md#try-gpt-live-in-the-playground)                 |
| [Dashboard fixes](#dashboard-fixes)                                                             | #41           | —                                                                             |
| [Startup banner](#startup-banner)                                                               | #55           | —                                                                             |
| [Model price updates](#model-price-updates)                                                     | #60           | —                                                                             |
| [Removed upstream features](#removed-upstream-features)                                         | #46           | —                                                                             |
| [Unpriced model monitoring](#unpriced-model-monitoring)                                         | #69           | [extensions.md](extensions.md#monitor-models-without-a-price)                 |
| [MCP request overhead and router usage logging](#mcp-request-overhead-and-router-usage-logging) | #108          | —                                                                             |

Pull request numbers refer to
[skiweg1985/litellm-noenterprise](https://github.com/skiweg1985/litellm-noenterprise/pulls?q=is%3Apr+is%3Amerged).

## Enterprise-free distribution

Introduced in #8.

- The import excludes `enterprise/`, the prebuilt dashboard, and the
  Apache-2.0 NVIDIA capability classifier
  ([exclusions](upstream.md#reviewed-source)).
- The dashboard is rebuilt from source in the `Dockerfile`.
- `router_strategy/complexity_router/config.py` and `complexity_router.py`
  reject `classifier_type: capability` with a clear error, because the
  classifier is not part of the source selection.
- Repository tooling outside `upstream/`: `scripts/import_upstream.py`,
  `scripts/audit_source.py`, `scripts/audit_image.py`,
  `scripts/smoke_image.py`, `runtime/` (Python packaging, locked
  requirements, license supplements).

## OIDC identity

Introduced in #8. Independent of LiteLLM's enterprise SSO.

New modules:

- `litellm/proxy/auth/oidc_identity.py`: browser sign-in, sessions, stable
  accounts, claim-based admission and ordered role mapping.
- `litellm/proxy/auth/oidc_api.py`: provider-token API admission and
  discovery metadata.

Hooks in upstream files:

- `proxy/auth/user_api_key_auth.py`, `proxy/auth/auth_exception_handler.py`:
  accept OIDC sessions and provider tokens next to virtual keys.
- `proxy/management_endpoints/ui_sso.py`, `session_endpoints.py`,
  `repositories/verification_token_repository.py`: session handling.
- `proxy/proxy_server.py`: route registration.
- `types/proxy/auth/user_api_key_auth.py`: the server-only
  `oidc_identity_source` and `oidc_verified_claims` fields on `UserAPIKeyAuth`.
- Dashboard: `hooks/useOidcSession.ts`, `app/(dashboard)/layout.tsx`,
  `hooks/useAuthorized.ts`, `components/navbar.tsx`. OIDC browser sessions take
  their identity and role from `/oidc/session` and skip upstream's
  `/management/v1/users/me`, which refuses non-admin OIDC sessions outside
  personal routes.

## OIDC settings and account linking

Introduced in #28 (settings), #31 (linking) and #33 (Entra preset).

- `proxy/auth/oidc_settings.py`: OIDC configuration stored in the database
  and edited in **Admin Settings → SSO Settings**, applied to all proxy
  workers. Deployment-file configuration remains supported.
- `proxy/auth/oidc_links.py`: links a new OIDC identity to an existing
  LiteLLM user after administrator review. User IDs, keys, teams and spend
  history stay unchanged.
- Dashboard: `components/Settings/AdminSettings/SSOSettings/oidc/`
  (settings form and Microsoft Entra ID preset) and
  `app/(dashboard)/users/_components/oidc/OIDCAccountLinks.tsx`.
- Hooks: `proxy/auth/oidc_identity.py`, `oidc_api.py`,
  `user_api_key_auth.py`, `proxy_server.py`,
  `discovery_endpoints/ui_discovery_endpoints.py`,
  `management_endpoints/internal_user_endpoints.py`.
- `proxy/auth/auth_utils.py`: since 1.109.5 the request body check rejects
  `client_secret` outside listed routes. `PUT /oidc/settings` is listed, so the
  settings form can store the identity provider's client secret.
- Browser test `tests/e2e/ui/oidc-settings/helpers.ts`: waits for focus on the
  selected option before it selects by keyboard.

## Personal MCP connections

Introduced in #8. Builds on LiteLLM's existing managed OAuth and
client-supplied MCP modes.

- New: `proxy/mcp_server/oidc_policy.py` (per-server claim
  rules).
- Modified MCP modules: `db.py`, `discoverable_endpoints.py`,
  `mcp_server_manager.py`, `oauth_utils.py`, `operations.py`,
  `server_resolution.py`, `upstream.py`,
  `auth/user_api_key_auth_mcp.py`, the three `outbound_credentials/` modules,
  `management_endpoints/mcp_management_endpoints.py` and
  `types/mcp_server/mcp_server_manager.py`. They add protected persistent
  per-user credentials, refresh and disconnect, and keep native tool and
  toolset grants.
- Dashboard: `/ui/connect/` (`app/connect/`), the MCP OAuth callback page,
  `hooks/useUserMcpOAuthFlow.tsx` and `components/chat/MCPAppsPanel.tsx` work
  for users without administration access.

## Provider compatibility fixes

Introduced in #16.

- ChatGPT: accepts the standard client request shape, handles SSE without a
  content type, and routes Chat Completions through the Responses backend
  (`llms/chatgpt/chat/transformation.py`,
  `llms/chatgpt/responses/transformation.py`,
  `completion_extras/litellm_responses_transformation/transformation.py`).
  Since 1.109.5 upstream sets the Responses mode for ChatGPT models and wraps
  string input itself, so `main.py` and the string-input mapping are no longer
  patched. Upstream's client-supplied ChatGPT tokens are passed through, but
  `chatgpt_auth_file` and raw API keys are not used: deployments still resolve
  credentials through the subscription registry.
- Parallel streamed tool calls keep their arguments on the right call
  (`llms/custom_httpx/llm_http_handler.py`).
- MCP: a session that belongs to another caller returns a JSON-RPC
  "Session not found" with HTTP 404 instead of 403, so clients reinitialize
  after a token refresh (`proxy/mcp_server/server.py`).
- Optional OpenRouter Jev classifier for the complexity router, off by
  default (`router_strategy/complexity_router/openrouter_jev.py`).

## ChatGPT subscriptions

Introduced in #16, extended in #24.

New package `litellm/proxy/extensions/chatgpt_subscriptions/`: account
registry and lifecycle, device sign-in, token storage, fixed assignment,
ordered reserves, distribution, bulk assignment, per-attempt attribution,
observed usage and quota monitoring. Shared types are in
`types/proxy/subscription_attribution.py`.
The model catalog request reports Codex CLI 0.177.1, so the catalog lists
GPT-6.3 (`service.py`, override with `CHATGPT_CODEX_CLIENT_VERSION`).
Subscription models work as alias targets and routing-group members: the
currency check follows aliases and groups, and group candidates are expanded in
place (`expansion.py`, `policy.py`).
The reserve retry policy leaves strategy routers such as
`auto_router/complexity_router` to the pre-routing hook (`policy.py`).
Monitoring usage and PRTG routes also accept a unique active display name
(`routes.py`).

Issue #48 adds account grants and adaptive fair use. In the subscription package,
`settings.py` and `registry.py` validate and persist version 2 policies.
`access.py` resolves identities and team memberships. `fair_use_math.py`,
`fair_use.py` and `counters.py` evaluate quota windows and rebuild measured
per-model token totals. `fair_use_weights.py` resolves list prices and registry
overrides at evaluation time. `attribution.py` records optional
`cached_input_tokens` in `types/proxy/subscription_attribution.py`.
`enforcement.py` filters deployments and checks dispatch.
`fair_use_api.py` serves management and personal status. The existing
`admin.py`, `expansion.py`, `policy.py`, `attribution.py`, `routes.py` and
`service.py` supply selector resolution, routing, completion events and refresh.
The monitoring overview in `routes.py` also returns `display_name` and
`subscription_id`, so cost dashboards can match dashboard-created
subscriptions (`sub_<hex>`) to spend-log attempts.

Issue #87 adds request-level skip records. In the subscription package,
`expansion.py` and `enforcement.py` capture exclusions during selection,
`attribution.py` deduplicates them by member, `fair_use.py` supplies response
headers, and `policy.py` logs cooldown creation at INFO. The skip record types
are in `types/proxy/subscription_attribution.py`.

- `proxy/litellm_pre_call_utils.py` strips client-supplied
  `subscription_skipped` metadata.
- `types/utils.py` and `proxy/_types.py` declare the field for standard logging
  and spend metadata. `proxy/spend_tracking/spend_tracking_utils.py` omits it on
  rows with no skip records.

Fair-use hooks in LiteLLM:

- `router_python_core.py` (upstream's router core since 1.109.5; `router.py` is
  a facade), `router_utils/cooldown_handlers.py`,
  `router_utils/fallback_event_handlers.py` and `utils.py` end retries and
  fallbacks for policy denials and preserve deployment health.
- `proxy/route_llm_request.py` binds the authenticated caller and checks config
  groups. `llms/custom_httpx/llm_http_handler.py` checks the dispatched credential.
- `proxy/common_request_processing.py` supplies response headers.
  `proxy/proxy_server.py` filters model listings and management detail.
- `proxy/auth/oidc_identity.py` and `proxy/_types.py` admit the personal status
  route. `proxy/management_helpers/audit_logs.py` supports enabled registry
  audit records on this distribution.

Hooks in upstream files:

- Routing: `router_python_core.py`, `proxy/route_llm_request.py`,
  `proxy/litellm_pre_call_utils.py`.
- Provider transport: `llms/chatgpt/authenticator.py`, `common_utils.py`,
  `responses/transformation.py`, `llms/custom_httpx/llm_http_handler.py`.
- Logging and spend: `litellm_core_utils/litellm_logging.py`,
  `responses/streaming_iterator.py`, `proxy/hooks/proxy_track_cost_callback.py`,
  `proxy/common_request_processing.py`, `proxy/utils.py`,
  `proxy/spend_tracking/spend_management_endpoints.py`,
  `spend_tracking_utils.py`, `types/utils.py`, `proxy/_types.py`.
- Model management: `proxy/management_endpoints/model_management_endpoints.py`.
  Since 1.109.5 `PatchModelRequest` is frozen; the subscription check returns
  a normalized copy, and the PATCH route authorizes the submitted parameters
  before it uses that copy.
  `model_assignment.py` returns a typed 409 with the existing public name and
  model ID. `networking.tsx` preserves this error for edits. Both native forms
  use `subscriptions/ModelNameConflict.tsx` to link the conflicting name to
  model details.
- Dashboard: **ChatGPT subscriptions** page and usage page
  (`app/(dashboard)/chatgpt-subscriptions/`), `components/subscriptions/`,
  subscription fields in the native model forms (`AddModelForm.tsx`,
  `ModelInfoEditForm.tsx`, `model_info_view.tsx`, `handle_add_model_submit.tsx`),
  subscription columns, filters and attempt details in request logs
  (`components/logs/`), navigation entries (`leftnav.tsx`,
  `page_metadata.ts`, and `app/(dashboard)/legacyPageRoutes.ts` for old
  `?page=` links), API types (`scripts/gen-api-types.mjs`, `lib/http/`).
  `SubscriptionModelFields.tsx` selects compatible connections once the catalog
  loads, unless the administrator has already changed the selection. The panel
  suggests the provider model name without the `chatgpt/` prefix.
  Subscription links open the add-model tab through upstream's URL tabs on
  the models page; `panels/AddModelPanel.tsx` applies the subscription prefill.
  The accounts endpoint in `admin.py` groups deployments by provider model and
  ID. `lib/http/chatgptSubscriptions.ts` and the subscription card expose local
  and other assignments with links, routing modes and member counts.
  `SubscriptionBulkAssignment.tsx` also handles a single model from the card.
  It filters the review and save request to that ID. `bulk_assignment.py` also
  accepts explicit distribution across existing reserves and the new member.
  Issue #48 adds the following dashboard changes (application paths are relative to `src/`).
  - Subscription cards and admin status in `app/(dashboard)/chatgpt-subscriptions/page.tsx`,
    `page.integration.test.tsx`, `fair-use/page.tsx` and `fair-use/page.integration.test.tsx`.
  - Settings and status components in `components/subscriptions/fair-use/`:
    `PolicyCard.tsx`, `MemberPicker.tsx`, `FactorsEditor.tsx`, `ModelWeightsEditor.tsx`,
    `FairUseTable.tsx`, `queries.ts`, `presentation.ts` and `presentation.test.ts`.
    Directory pickers use `components/common_components/team_dropdown.tsx` and
    `components/common_components/UserDropdown.tsx`.
  - Personal usage in `app/(dashboard)/my-subscription-usage/page.tsx` and
    `page.integration.test.tsx`. Session handling and navigation use
    `app/(dashboard)/hooks/useAuthorized.ts`, `app/(dashboard)/layout.tsx`,
    `app/(dashboard)/layout.integration.test.tsx`, `components/leftnav.tsx`,
    `components/page_metadata.ts` and `components/navbar.tsx`.
  - `lib/http/subscriptionFairUse.ts` uses `lib/http/subscription-fair-use-schema.d.ts`,
    generated by `scripts/gen-api-types.mjs --subscription-fair-use` and excluded
    from formatting in `.prettierignore`. The browser scenario lives in
    `tests/e2e/ui/personal/subscription-fair-use.spec.ts` under the upstream root.

  Page layout, loading and error states are shared through
  `components/subscriptions/SubscriptionPage.tsx`; account actions live in
  `components/subscriptions/AccountActions.tsx`, and the subscription list,
  paging and retired group in `components/subscriptions/SubscriptionBrowser.tsx`. These pages use upstream's
  page, table, meter, badge and dialog components unchanged.

## OpenRouter image generation

Introduced in #26.

- New: `llms/openrouter/image_generation/native_transformation.py` for
  OpenRouter's `/api/v1/images` API.
- Modified: `llms/openrouter/image_generation/__init__.py`,
  `images/main.py`, `utils.py` (route selection). Since 1.109.5 upstream
  normalizes the chat route in `transformation.py` itself.
- Dashboard: SVG responses render in the Playground
  (`playground/llm_calls/image_generation.tsx`).

## GPT-Live on Azure

Introduced in #35 (WebSocket, client delegation), extended in #37 (WebRTC).

- New package `litellm/proxy/extensions/gpt_live/`: routes for
  `/v1/live/sessions`, relay, WebRTC, policy and accounting.
- Since 1.109.5 upstream has its own OpenAI live-session handler on the same
  paths. `gpt_live/routes.py` removes it from `/v1/live/sessions` and
  `/live/sessions` and keeps those paths for Azure; upstream's handler stays
  on `/openai/v1/live/sessions`.
- Hooks: `llms/azure/realtime/handler.py`, `proxy/_types.py` (route
  classification), `proxy/proxy_server.py` (registration).
- `GPT_LIVE_MAX_SESSION_SECONDS` limits a session (default 1800).

## Extension route collisions

Each proxy extension refuses to register, and the proxy does not start, when
one of its paths is already taken. Since FastAPI 0.137, `app.routes` no longer
contains the paths of included routers, so the checks did not see most of them.

- New: `litellm/proxy/extensions/route_table.py` lists the paths and methods of
  the application, including nested routers and prefixes.
- Modified: `register()` in `chatgpt_subscriptions`, `gpt_live`, `nova_sonic`
  and `realtime_translate` checks against this list.
- GPT-Live still removes upstream's live-session handler only when it is
  registered on the application itself. If an update moves it into a router
  included before the extensions, the proxy refuses to start.
- Not checked: routes of lazy features, which are added after the extensions.
  A test ensures that they do not use the same paths.

## Azure Realtime Translate

Introduced in #38. #40 skips spend logs for sessions without audio.

- New package `litellm/proxy/extensions/realtime_translate/`:
  `/v1/realtime/translations` route, stream handling, policy and accounting.
- Hooks: `llms/azure/realtime/handler.py`, `realtime_api/main.py`
  (translation models are refused on `/v1/realtime`), `proxy/_types.py`,
  `proxy/proxy_server.py`.
- `LITELLM_TRANSLATE_MAX_SECONDS` limits a session (default 600, at most
  3600).

## Model prices in the dashboard

Introduced in #66.

The model table and the model page also show prices per second of input and
prices per audio token. Upstream 1.109.5 shows only text token prices and
prices per second of output, so speech models appeared to have no price.

- `utils/modelPriceLines.ts` (new) decides which prices to show. A price per
  second of input is shown per hour, with the exact rate in the tooltip and on
  the model page. The table and the model page share it.
- `modelDataTransformer.ts` and `components/model_dashboard/types.ts` pass the
  three price fields on. A price in `litellm_params` takes precedence.
- `ModelsTableColumns.tsx` (`CostsCell`) and `ModelPricingSummary.tsx` render
  these lines. The tooltip of the costs column lists every price with its unit.

This changes the display only. The edit form has no field for these prices, and
the public model hub still shows text token prices only.

## Nova Sonic on Bedrock

Introduced in #45 (spec #44).

- New package `litellm/proxy/extensions/nova_sonic/`: `/v1/sonic/sessions`
  route, relay of Bedrock's native events, policy and token accounting.
- Hooks: `llms/bedrock/realtime/handler.py` (marked sessions go to the relay
  after credentials are resolved), `proxy/_types.py`, `proxy/proxy_server.py`.
- Dependency: `scripts/runtime_requirements.py` adds upstream's
  `bedrock-realtime` extra (`aws-sdk-bedrock-runtime[awscrt]`) to
  `runtime/requirements.in` and the lock. This also enables upstream's
  `/v1/realtime` for Bedrock models.

## Model catalog

Introduced in #64 (spec #61).

The image ships `catalog/model_prices_and_context_window.json` instead of the
catalog of the imported release ([rules and update](upstream.md#model-catalog)).
Files under `upstream/litellm` are unchanged. The image build replaces the
packaged backup file and the copy embedded in the native extension.

## Routing group discovery in OpenCode

`/v1/model/info` publishes a metadata row for each visible routing group and
complexity router. It maps the group's existing reasoning levels, token prices,
and mode to the fields OpenCode reads. `/v1/models` uses that same group mode
to select the API. Deployment management continues to use deployment rows.

For complexity routers, `router_python_core.py` intersects the reasoning
levels of the configured tier targets and the default model. An unknown
target leaves the levels unspecified. When every target has a token price,
the listing shows the highest reported rate in each direction as an estimate.

To send Azure Sol requests upstream through Responses, set
`model_info.mode: responses` on the Azure deployment. LiteLLM's existing
bridge handles Chat Completions clients on that deployment.

Database models whose upstream model has no catalog entry need
`model_info.supports_reasoning` and `model_info.reasoning_effort_levels` set
explicitly ([details](upstream.md#reasoning-metadata-on-database-models)).

## Playground voice models

Upstream's Playground opens every model with mode `realtime` on `/v1/realtime`,
with OpenAI's speech voices. GPT-Live is not served there, and Nova Sonic
refuses those voices and receives 24 kHz audio declared as 16 kHz. The proxy
is unchanged.

- New in `playground/components/`: `chat/VoicePane.tsx`,
  `chat_ui/LivePlayground.tsx`, `chat_ui/liveProtocol.ts`,
  `chat_ui/realtimeAudio.ts` and `chat_ui/realtimeVoices.ts` (voices per
  protocol with their sources).
- Endpoint `/v1/live/sessions`: `mode_endpoint_mapping.tsx`,
  `chat_ui/chatConstants.ts`, `chat_ui/EndpointUtils.tsx`,
  `chat/endpointCapabilities.ts`, `chat/dispatchRequest.ts`,
  `chat/Composer.tsx` and `chat/PlaygroundChat.tsx`. `llm_calls/fetch_models.tsx`
  keeps the `supported_endpoints` that `/model_group/info` reports.
- `chat_ui/EndpointUtils.tsx` (#79, #80): `/v1/realtime` and
  `/v1/live/sessions` hide models without a mode, such as the auto router, and
  realtime translation models, which are served only on
  `/v1/realtime/translations`. Text endpoints still list models without a mode.
- `chat_ui/RealtimePlayground.tsx`: documented Realtime voices (without the
  speech-only `fable`, `nova` and `onyx`), the reason of a closed connection,
  and for Bedrock models Amazon's voices, `input_sample_rate_hertz`, silence
  while the microphone is off and dropped speech on interruption.
- `scripts/test_playground_live.py` runs the Playground against a synthetic
  Azure and a replaced Bedrock network client.

## Dashboard fixes

- #41: tables with `fillHeight` (`components/shared/DataTable/DataTable.tsx`)
  fill the viewport only from the `md` breakpoint. On phones, the toolbar,
  banners and pagination collapsed the rows behind the sticky header; there the
  table now keeps its natural height and the page scrolls.

## Startup banner

- #55: `proxy/common_utils/banner.py` adds the subtitle line
  `noenterprise · sudo-ai.de` below the LiteLLM logo. The line is as wide as
  the logo. The proxy prints the banner at startup, the `litellm-proxy` CLI
  shell shows it, and the CLI SSO success page embeds it.

## Model price updates

Introduced in #60.

The proxy reads a `null` price in `model_info` as a request to remove that
price. The dashboard sends back the `model_info` it loaded, in which unset
prices are `null`, so saving a model could delete its prices.

- `proxy/management_endpoints/model_management_endpoints.py`: a price sent in
  `litellm_params` takes precedence over `null` in `model_info`. Backport of
  [BerriAI/litellm#48746](https://github.com/BerriAI/litellm/pull/48746) with
  its tests. Upstream includes it from 1.112.0-rc.1; drop this part with that update.
- `utils/modelPricingInfo.ts` and `modelPatchUpdateCall` in
  `components/networking.tsx`: the dashboard no longer sends unset prices in
  `model_info`. This covers data that became stale after the page was loaded,
  which the backport does not. Emptying a price field still removes the price,
  through `litellm_params`.

## Unpriced model monitoring

Introduced in #69 (spec #63).

- New package `litellm/proxy/extensions/unpriced_models/`: the
  `/unpriced-models/prtg` route, the price check of router deployments, and the
  query for recent requests with 0 USD. Registration checks for route
  collisions, and the query returns counts for every matching group.
- Hook: `proxy/proxy_server.py` (registration).
- The check reads what the router completes from the entry it registers in
  `litellm.model_cost` under the deployment ID. The modes in which LiteLLM bills
  the cost OpenRouter reports are listed in `prices.py`, and the quantities in
  the spend logs in `requests.py`. Check both lists again with each update.
- Upstream's `litellm_zero_cost_requests_total` metric is no replacement: it
  ignores models without any price and needs Prometheus.

## MCP request overhead and router usage logging

Backports of two upstream changes. Drop each one once the imported release
contains it.

- BerriAI/litellm#59342 (issue BerriAI/litellm#59176, open on 2027-01-01):
  `proxy/mcp_server/catalog.py` no longer serializes every MCP server
  configuration when an operation has no tool routes to compare. The check at
  the start of an operation still serializes them when tool routes are
  published, and `operation()` still copies all servers.
- BerriAI/litellm#62083 (merged on 2026-12-28, not in v1.116.0):
  `router_strategy/lowest_cost.py` and `router_strategy/lowest_tpm_rpm.py` skip
  successful calls without a deployment, such as MCP calls, instead of logging a
  traceback. The error messages name the correct callback.

## Removed upstream features

- #46 (issue #42): no upgrade notice. Upstream's notice points to BerriAI
  releases, which this distribution receives only through the reviewed vendor
  import, and every proxy fetches release data from the upstream changelog and
  the GitHub API. `components/Navbar/NotificationsBell/NotificationsBell.tsx`
  (the upgrade banner's successor since 1.109.5) no longer looks up a release,
  and `proxy/proxy_server.py` no longer registers `/get/latest_release_info`.
  The `useLatestReleaseInfo` hook and
  `ui_crud_endpoints/latest_release_endpoints.py` stay unused in the tree to
  keep upstream merges small.

## Update checklist

The [update procedure](upstream.md#update-to-a-selected-release) merges the
new `vendor/litellm` snapshot into `main`. Git carries these changes forward;
conflicts appear where upstream changed the same lines. For each update:

1. Run the diff command above before and after the merge, and compare both
   with this register.
2. Resolve conflicts with this register at hand. Conflicts are most likely in
   `proxy_server.py`, `proxy/_types.py`, `router.py`, `llm_http_handler.py`,
   `user_api_key_auth.py` and the dashboard model forms.
3. Check whether upstream now provides a change natively, and drop ours if so.
4. Update this register in the same pull request.

Any pull request that changes a file under `upstream/litellm` updates this
register.
