# litellm-noenterprise

An independent open-source LiteLLM distribution with reproducible source imports
and a container build that excludes LiteLLM enterprise code. The initial baseline
is **LiteLLM 1.109.5**.

## Status

The reviewed upstream snapshot and independent build tooling are implemented.
The dashboard is rebuilt from source. The image ships a
[checked model catalog](docs/upstream.md#model-catalog) that can be newer than
the imported release. The image loads the checked `model-catalog` branch at
startup and falls back to the bundled catalog. Operators can
[schedule six-hour reloads](docs/upstream.md#runtime-loading) independently of
an image update.
[Generic OIDC identity](docs/identity.md)
now supports browser sessions and provider-token API access with claim-based
admission, stable accounts, and ordered role mapping. User administration supports
[reviewed links to existing accounts](docs/identity.md#link-an-existing-account)
without changing their IDs or history. Configure OIDC in
**Admin Settings → SSO Settings**, or use deployment files. An optional
Microsoft Entra ID preset fills
browser sign-in defaults without changing access rules or API settings.
Discovery metadata and API-token scopes share one configuration. Personal MCP connections reuse the
existing managed OAuth and client-supplied modes with per-server claim rules,
protected persistent credentials, refresh and disconnect. The existing
`/ui/connect/` page supports personal connection management without administration
access, including mobile controls and reconnect guidance. See
[personal connection usage and browser checks](docs/identity.md#manage-personal-connections).

[Independent provider extensions](docs/extensions.md) add integrated ChatGPT
subscription creation, naming, connection and retirement in the dashboard,
model creation with fixed subscriptions, ordered reserves or distributed requests,
optional bulk assignment with a review of each change,
subscription attempt and skip logs, observed usage by subscription and connection revision,
quota monitoring, monitoring of models without a price, dashboard controls for subscription access and price-weighted fair use,
personal subscription usage with allowances and reset times,
provider compatibility fixes,
parallel streamed tool-call handling, OpenRouter native image generation in the
Playground, GPT-Live voice sessions on Azure over WebSocket or WebRTC with client delegation,
continuous speech translation with Azure Realtime Translate,
Nova Sonic voice sessions on Bedrock in Bedrock's own event format, GPT-Live and Nova Sonic
voice chat in the Playground, and an
optional OpenRouter classifier.
No subscription or external deployment is configured by default.

## Build and verify

```sh
docker build -t litellm-noenterprise:1.109.5 .
python3 -m unittest discover -s tests/baseline -v
python3 scripts/audit_source.py
python3 scripts/audit_image.py litellm-noenterprise:1.109.5
python3 scripts/smoke_image.py litellm-noenterprise:1.109.5
python3 scripts/test_model_catalog_runtime.py litellm-noenterprise:1.109.5
python3 scripts/test_identity.py litellm-noenterprise:1.109.5
python3 scripts/test_extensions.py litellm-noenterprise:1.109.5
```

The smoke check starts isolated local containers, sends a proxy request to a
controlled upstream service, and checks the rebuilt personal connection page.
It requires no live provider credentials.

See [how to pull a tested image by digest from GHCR](docs/upstream.md#pull-from-ghcr).

See [source provenance, build limitations, and updates](docs/upstream.md) and
[existing MCP capabilities](docs/upstream-capabilities.md).
[Changes from upstream](docs/customizations.md) lists every deviation from
LiteLLM 1.109.5, the pull request that introduced it, and the files it touches.

## Work

Track work in [GitHub Issues](https://github.com/skiweg1985/litellm-noenterprise/issues).
Changes reach protected `main` through pull requests; branch conventions are in
[AGENTS.md](AGENTS.md#git-workflow). Preserve vendor ancestry with merge commits.

Next: validate the configured Entra tenant and intended MCP clients with authorized access. Controlled-service tests do not establish live interoperability.
