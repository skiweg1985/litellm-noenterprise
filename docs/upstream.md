# Import and build the upstream baseline

## Reviewed source

The baseline is LiteLLM 1.109.5, revision
`f26789439848ef8ef84b84d5d117cf1efab81ebe`.
[Source release](https://github.com/BerriAI/litellm/releases/tag/v1.109.5).

`upstream/policy.json` pins the archive digest, included paths, exclusions, and
reviewed license notices. `upstream/manifest.json` records each original file's
SHA-256 and executable bit. `upstream/litellm` contains selected original bytes
on the `vendor/litellm` branch. Integration branches may apply narrow changes
there; those changes are separate commits, not new vendor provenance.

The root source license assigns content outside `enterprise/` to MIT. We also
reviewed nested notices and explicit source headers. The import excludes:

- `enterprise/` and its `litellm/proxy/enterprise` symlink;
- the prebuilt dashboard, which is rebuilt from selected source;
- old proxy-extras distribution archives and incidental test caches/archives;
- the Apache-2.0 NVIDIA capability classifier, excluded when the selection was
  limited to MIT; the license rule below would now allow it after review;
- unrelated source areas, including the separately Apache-licensed Terraform provider.

### License rule

The selection excludes LiteLLM's enterprise code. Beyond that, it is not
limited to MIT. Imported files may use MIT or another permissive open-source
license, for example Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, or the
SIL Open Font License 1.1 for fonts. Files stay excluded if they use a copyleft
license (GPL, LGPL, AGPL, MPL, EUPL), a source-available license, or LiteLLM's
enterprise license. Including such a file needs its own decision in a pull
request.

A license other than MIT is reviewed once, in the pull request that first imports
it:

1. Add its notice file and SHA-256 to `licenses` in `upstream/policy.json`.
2. Make sure the image ships the license text under
   `/usr/share/licenses/litellm-noenterprise`.
3. Add it to the list below.

Accepted licenses besides MIT:

- Crates linked into the native Rust extension, since 1.109.5: Apache-2.0
  (also with LLVM-exception), BSD-2-Clause, BSD-3-Clause, BSL-1.0, CC0-1.0,
  CDLA-Permissive-2.0, ISC, MIT-0, 0BSD, Unicode-3.0, Unlicense, and Zlib.
  `scripts/collect_crate_notices.py` holds this list and rejects other
  identifiers. The image ships the notices under
  `/usr/share/licenses/litellm-noenterprise/rust/`.
- SIL Open Font License 1.1 for the Geist font in the dashboard chat
  (`ui/litellm-dashboard/src/components/chat/moyai/FONT-LICENSE.txt`), since
  1.109.5. The image ships it under
  `/usr/share/licenses/litellm-noenterprise/dashboard/moyai/`.

All required copyright and permission notices are retained. Normal third-party
runtime dependencies keep their own open-source licenses.

A filename/notice scan is a regression check, not a substitute for reviewing a
new release. The importer rejects a changed archive, changed notices, license
files missing from the policy, and unreviewed links before writing files. It also
stops at every SPDX header other than MIT. Until `scripts/import_upstream.py`
reads accepted identifiers from the policy, a permissive SPDX header needs a
change to the importer.

## Reproduce the import

Use Python 3.12 or newer. Download the pinned archive outside the repository:

```sh
curl -fL https://codeload.github.com/BerriAI/litellm/tar.gz/f26789439848ef8ef84b84d5d117cf1efab81ebe -o /tmp/litellm-source.tar.gz
python3 scripts/import_upstream.py --archive /tmp/litellm-source.tar.gz --output /tmp/litellm-import --manifest /tmp/litellm-manifest.json
cmp upstream/manifest.json /tmp/litellm-manifest.json
python3 scripts/audit_source.py
```

The staging output must be absent or empty. Do not unpack an unfiltered archive
into this repository or fetch upstream Git history into it.

A normal full clone can run the audit directly: it uses local `vendor/litellm`
when present, otherwise `origin/vendor/litellm`. For a checkout that fetched only
one branch, fetch this project's reviewed vendor branch explicitly:

```sh
git fetch origin refs/heads/vendor/litellm:refs/remotes/origin/vendor/litellm
python3 scripts/audit_source.py
```

The history audit rejects shallow checkouts. Use `git fetch --unshallow origin`
first, or configure CI checkout with full history (`fetch-depth: 0`). Missing
snapshots or history refs fail with recovery guidance. Use `--vendor-ref` to
select a particular reviewed snapshot and `--history-ref` to select the history
being audited; these options do not relax the full-history requirement.

## Build and check the image

```sh
docker build -t litellm-noenterprise:1.109.5 .
python3 -m unittest discover -s tests/baseline -v
python3 scripts/audit_image.py litellm-noenterprise:1.109.5
python3 scripts/smoke_image.py litellm-noenterprise:1.109.5
```

The [baseline workflow](../.github/workflows/baseline.yml) runs these checks on
native Linux AMD64 runners with complete project history. Pull requests build
and test the image. A manual run on `main` can also publish the tested image
to GHCR. Use the `Linux AMD64 baseline` result as the AMD64 validation evidence.
No provider credentials or repository secrets are needed.

The image uses digest-pinned Python, Node, and uv images, a hash-locked Python
dependency set, and the upstream npm lock. The dashboard is built from source
with Node 24 and npm 11, satisfying its declared engine requirements. Its
`.npmrc` is present during `npm ci`, enforcing engine checks and disabling
dependency lifecycle scripts. No package rebuild exceptions are needed.
LiteLLM and proxy-extras are built locally with dependency installation disabled,
so upstream's proxy extra cannot reinstall `litellm-enterprise`. The image uses
our setuptools packaging metadata instead of upstream's maturin build.

Since 1.109.5, `import litellm` needs the native extension
`litellm.rust_bridge._native`. A separate stage on a digest-pinned Rust image
builds it from `litellm-rust/crates/python-bridge` with `cargo build --locked`.
Crates come from crates.io as pinned in upstream's `Cargo.lock`. The library is
copied into the Python package as `_native.abi3.so`; the Rust toolchain and crate
sources stay out of the runtime image. The Rust image uses the same Debian
release as the Python base, so the library links against a matching glibc.

`scripts/collect_crate_notices.py` reads `cargo metadata`, follows the normal and
build dependencies of the bridge, and copies each crate's license and notice
files to `/usr/share/licenses/litellm-noenterprise/rust/` with a `manifest.json`
of names, versions, declared licenses, and document checksums. It stops the
build when a linked crate declares a license outside the accepted list below.
Crates that publish no notice document are marked for review in the manifest; no
license text is invented for them. The image audit imports the extension and
verifies the crate document hashes.

The Prisma client, CLI, and engines are generated at build time. Runtime uses an
unprivileged user and the cached Prisma CLI.

The project's MIT license is retained at
`/usr/share/licenses/litellm-noenterprise/LICENSE`; the upstream LiteLLM license
remains separately at `/usr/share/licenses/litellm/LICENSE`. The image audit
compares both documents byte for byte with their repository sources.

The image retains Node's complete license and third-party notices plus a
conservative collection from installed dashboard npm packages. These documents
are available under `/usr/share/licenses/litellm-noenterprise` and at
`/ui/third-party-notices/manifest.json` with source-relative document links.
The manifest records package identities, declared licenses, authors, and document
checksums. Collection includes build-only packages; it does not imply their code
is shipped. Only notice documents and metadata are copied, not dashboard
`node_modules` or npm build tooling. Python distribution and Prisma notices are
retained with their installed packages.

Pinned supplements in `runtime/licenses` retain source-release license files
omitted from the published Heroicons and Next.js ESLint packages. Additional
upstream MIT documents for `format` and `toggle-selection` are marked as later
supplements, alongside the original package declarations and README attribution.
The standard CC0-1.0 text accompanies the original `highlightjs-vue` declaration;
its later upstream license differs and is not applied to this package. These
supplements are not presented as files from those package releases.
Packages with only a README or no notice are explicitly marked for review. The `client-only` marker
package publishes an empty default browser export and an MIT declaration but no
notice document; no license text is invented for it. The collection is evidence
for notice retention, not a certification of all dependency license obligations.
The image audit verifies document hashes, and the smoke check downloads a notice
through the running UI. Running all baseline command tests also requires Node.js.

`runtime/requirements.in` is generated from the reviewed upstream core, proxy,
extra-proxy and bedrock-realtime dependency lists, excluding the two locally
built packages. From upstream's `proxy-runtime` extra it takes only the pinned
`opentelemetry-api`, `opentelemetry-sdk` and `opentelemetry-exporter-otlp`
(HTTP and gRPC exporters), so the `otel` and `langfuse_otel` callbacks load.
The Langfuse SDK and the other `proxy-runtime` packages are not included.
After dependency changes, regenerate and review the lock:

```sh
python3 scripts/runtime_requirements.py
uv pip compile runtime/requirements.in --python-version 3.12 --universal --generate-hashes -o runtime/requirements.lock
```

This build supports the standard proxy baseline, not every upstream optional
extra. Capability classification is unavailable because its implementation is
excluded; selecting it returns a configuration error. Normal routing loads
without that module. Live provider compatibility is not established by the
controlled smoke service. Base-image OS package repositories can change, so the
build is not claimed to produce byte-identical OCI images.

The image audit checks every saved final-image layer and installed Python
packages for excluded LiteLLM enterprise paths. Source selection, local package
builds, and dependency locks prevent those paths entering intermediate build
stages. Do not replace the base with an upstream LiteLLM image.

### Get the image from CI

A run builds the Linux AMD64 image once, uploads it as `untested-image`, and runs
the test groups on it in parallel. The compiled native extension comes from the
cache if none of its inputs changed. `Linux AMD64 baseline` passes only if every
job passed.

#### Pull from GHCR

Start the **Baseline image** workflow on `main`. After **Linux AMD64 baseline**
passes, **Publish tested image to GHCR** pushes the same image, tagged with the
first 12 characters of the commit. Copy the full `@sha256:` reference from that
job's summary.

```sh
gh workflow run baseline.yml --ref main
```

The GHCR package is public, like the repository. The image is built from the
public source and contains no credentials, certificates or deployment settings,
so pulling needs no sign-in. Pull by digest, not by tag, so the server gets
exactly the tested image.

```sh
docker pull ghcr.io/skiweg1985/litellm-noenterprise@sha256:DIGEST_FROM_SUMMARY
```

Change only the service's `image:` line in the Compose override to the same
reference, then apply the existing Compose configuration.

```yaml
image: ghcr.io/skiweg1985/litellm-noenterprise@sha256:DIGEST_FROM_SUMMARY
```

#### Download the artifact

Manual runs also upload the tested image as `litellm-noenterprise-amd64`.

```sh
gh run download <run-id> -n litellm-noenterprise-amd64 -D image
(cd image && sha256sum -c SHA256SUMS)
zstd -dc image/litellm-noenterprise-amd64.tar.zst | docker load
```

The archive contains the image that was tested, tagged with the first 12
characters of the commit. GitHub keeps it for 14 days. `untested-image` is the
same archive right after the build, for a test instance that does not wait for
the tests. GitHub keeps it for one day. Anyone signed in to GitHub
can download it, so the image must never contain credentials or deployment
configuration.

## Model catalog

The image ships its own model catalog in `catalog/`. It is built from a fixed
upstream commit and can be newer than the imported release:

- `model_prices_and_context_window.json`: the shipped catalog.
- `source.json`: the upstream commit and the SHA-256 of both files.

The image loads the [published catalog](#publish-and-monitor-the-catalog) at
startup. If the fetch fails, for example without network access, it uses the
bundled catalog. A deployment that sets `LITELLM_LOCAL_MODEL_COST_MAP=True`
uses only the bundled catalog.

`scripts/update_model_catalog.py` applies these rules:

- New and changed entries are taken over, including every price change. Prices are
  not reviewed one by one. The report lists unusual changes: a price disappears,
  becomes 0, starts from 0, or changes by more than a factor of 2.
- Entries that upstream removed keep their last state, so a deployment in use
  does not lose its price.
- The run stops if more than 5 percent of the known entries have unusual price
  changes, for example after a unit mistake. `--allow-mass-change` accepts them.
- Entries with `alias_of` are left out because 1.109.5 cannot resolve them.
- `fallback_generalizations` stays at the state of the imported release: these
  rules change request behavior.
- Invalid input, or a catalog with fewer than 95 percent of the previous entries,
  stops the run before any file is written.
- Prices must be finite, non-negative numbers, including values inside tiers
  and price maps. Off-peak schedule fields can contain text, and so can
  `effective_at` and `source` in `scheduled_pricing`. LiteLLM 1.109.5 does not
  apply scheduled prices; the catalog keeps them for later releases.

### Reasoning metadata on database models

Database deployments whose upstream model has no entry in the catalog get no
reasoning metadata from LiteLLM. `/v1/model/info` and `/model_group/info` then
report no reasoning support or effort levels, and OpenCode shows neither a
reasoning model nor effort variants.

Set the fields on the deployment's `model_info` (dashboard **Model Info** or
`PATCH /model/{model_id}/update`):

```json
"supports_reasoning": true,
"reasoning_effort_levels": ["none", "low", "high", "max"]
```

Choose the levels the provider accepts. OpenRouter lists them in
`GET /api/v1/models` under `reasoning.supported_efforts`; some models also
accept `max` or `xhigh`.
Stored `model_info` takes precedence over catalog fields. The update reloads
the model; clients see the fields at their next model discovery.

### Publish and monitor the catalog

`model-catalog.yml` on `main` checks daily. Start an additional check with
`gh workflow run model-catalog.yml --ref main`. After the catalog rules pass,
`scripts/test_catalog_candidate.py` serves the candidate over HTTP to the latest
image that passed every test on `main` and was published to GHCR. The check passes
only if that image loads it as `source: remote` with every entry and the expected
revision, as a running gateway would. It builds no image; the bundled fallback
inside an image is checked by the image CI. Before first publication, apply
an active branch ruleset targeting `model-catalog` that blocks deletion and
force pushes but permits the publisher to create the branch and fast-forward
it. Leave `main` protection in place. Do not initialize the branch from `main`
or merge it back. The workflow compares against the bundle on its first run.
Verify the schedule, job permissions and ruleset during rollout.

Each changed publication records the catalog, `source.json` and `report.json`
in one commit at the root of `model-catalog`. A successful unchanged check
creates no commit. Monitor the workflow from another system, for example by
running this command daily and alerting on any nonzero exit:

```sh
python3 scripts/check_catalog_staleness.py
```

Exit 1 means no successful scheduled or manual run on `main` in the last three
days. Exit 2 means the monitor could not determine the status. Monitoring from
outside Actions catches a stopped schedule, including GitHub disabling it after
60 days of repository inactivity.

### Runtime loading

The image sets both variables. A deployment needs to set them only to use
another URL. Older images load only the bundle; set both variables in their
deployment and restart with the **same image**:

```sh
LITELLM_LOCAL_MODEL_COST_MAP=False
LITELLM_MODEL_COST_MAP_URL=https://raw.githubusercontent.com/skiweg1985/litellm-noenterprise/model-catalog/model_prices_and_context_window.json
```

Keep the deployment's normal worker count and shared proxy database. For a
two-worker test instance, use `litellm --num_workers 2`. The installed-image
test runs two separately addressable proxy processes so it can verify each
worker directly. With administrative access:

1. Read `GET /model/cost_map/source` on each worker. Expect `source: remote`,
   the configured URL and a `source_revision` matching the catalog's Git blob
   ID (`git rev-parse origin/model-catalog:model_prices_and_context_window.json`
   after fetching the branch). This is not the upstream commit in `source.json`.
2. Set `POST /schedule/model_cost_map_reload?hours=6`. Read
   `GET /schedule/model_cost_map_reload/status` and check `scheduled`,
   `interval_hours`, and, after a run, `last_run` and `next_run`.
3. Use `POST /reload/model_cost_map` for an immediate reload. Allow time for
   workers to poll the database, then check the source revision and changed
   price on each worker (`GET /public/litellm_model_cost_map`). One successful
   response through a load balancer does not establish convergence.

Confirm direct HTTPS access to the raw file host, the actual worker count, and
startup time and memory with the full catalog on a test instance first. The
catalog is loaded at startup only; periodic reloads need the schedule in step 2.

A failed fetch at startup uses the bundled catalog (`source: local` with a
`fallback_reason`). Transient failures may recover through a background retry.
A failed manual reload returns HTTP 502 and keeps the loaded prices. Confirm
the active revision and price rather than assuming a failed reload used the
bundle. Obtain separate approval for each change to a running gateway.

### Roll back or refresh the bundle

To roll back publication, set the repository variable
`MODEL_CATALOG_PAUSE_PUBLISHING=true`, let any in-flight publication finish,
then restore all three files from a known good publication in a **new commit**
on the data branch. Checks and reports continue while publishing is paused.
Reload and verify the restored blob on each worker before unpausing. Resume
publishing only when a new check would not reintroduce the problem.

To return a gateway to its bundle, cancel its schedule with
`DELETE /schedule/model_cost_map_reload`, set `LITELLM_LOCAL_MODEL_COST_MAP=True`
and restart the same image. Check for `source: local` and
`is_env_forced: true`.

Before an image release, refresh the fallback in a PR on `main` using one
reviewed publication. Verify the SHA-256 against its source record and run the
catalog and installed-image checks:

```sh
git fetch origin refs/heads/model-catalog:refs/remotes/origin/model-catalog
publication=$(git rev-parse origin/model-catalog)
git show "$publication:model_prices_and_context_window.json" > catalog/model_prices_and_context_window.json
git show "$publication:source.json" > catalog/source.json
python3 -m unittest discover -s tests/baseline -v
python3 scripts/test_model_catalog_runtime.py "$IMAGE"  # built from this checkout
```

When importing a new upstream release, regenerate the bundle with
`scripts/update_model_catalog.py`. Pass the catalog at the selected upstream
commit with `--upstream` and `--revision`, and the last published catalog with
`--previous`. This keeps the new release's fallback rules. `tests/baseline`
fails while `catalog/` misses a release entry or carries different rules.

## Verified baseline

Validation on 2026-11-01 used an ARM64 Docker host and the image built from this
branch. The image startup and controlled chat request passed. The rebuilt
personal connection page and OAuth routes were present, and anonymous personal
credential access was denied. The image audit inspected all final image
layers, confirmed no enterprise distribution was installed, and checked retained
UI/audio assets. No live identity-provider or authenticated personal MCP flow is
claimed by these checks.

A repeated import produced the same manifest. A disposable Git exercise with two
successive vendor snapshots preserved an independent change in the same file
while merging an upstream update; vendor ancestry remained reachable.

## Update to a selected release

1. Create an update branch from current `origin/main`; review the selected
   release's source and licensing outside the repository.
2. Update the policy and import into an empty staging directory. Review the
   inventory and exclusions. Keep import-tool changes separate from source bytes.
3. On `vendor/litellm`, replace the selected source tree, policy, and manifest
   with the new import, including removals. Commit only that reviewed snapshot.
4. Merge `vendor/litellm` into the update branch with a normal merge commit.
   Resolve conflicts in independent patches and update build dependencies.
   [Changes from upstream](customizations.md) lists every patch and the files
   it touches. Update the [model catalog](#model-catalog).
5. Run source, image, runtime, and feature checks. Push the vendor/update branches
   and open a PR targeting protected `main`.
6. Merge through the PR with a merge commit. Do not squash or rebase away vendor
   ancestry: later three-way imports depend on the common vendor parent.

Never rewrite `main` or a published vendor history. Preserve existing project
documentation when updating the source snapshot. Check the resulting runtime,
not only whether Git resolved the merge.
