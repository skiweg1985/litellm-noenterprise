#!/usr/bin/env python3
"""Verify the Playground's voice models against an isolated provider fixture."""
import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.request
import uuid
from pathlib import Path

PACKAGE = "/opt/venv/lib/python3.12/site-packages/litellm"
LOG = "/tmp/bedrock-fixture.jsonl"
CONFIG = """model_list:
  - model_name: fixture-voice
    litellm_params:
      model: azure/fixture-live-deployment
      api_base: https://provider
      api_key: fixture-voice-provider-sentinel
    model_info:
      base_model: azure/gpt-live-1
  - model_name: fixture-realtime
    litellm_params:
      model: azure/fixture-realtime-deployment
      api_base: https://provider
      api_key: fixture-voice-provider-sentinel
      realtime_protocol: GA
    model_info:
      base_model: azure/gpt-realtime-2.1
  - model_name: fixture-nova
    litellm_params:
      model: bedrock/amazon.nova-2-5-sonic
      aws_region_name: eu-north-1
      aws_access_key_id: fixture
      aws_secret_access_key: fixture-voice-provider-sentinel
general_settings:
  master_key: sk-voice-fixture-only
litellm_settings:
  num_retries: 0
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("--source-overlay", type=Path, help="Development only: repository whose built dashboard and price list to mount")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    prefix = "litellm-ne-voice-" + uuid.uuid4().hex[:8]
    containers = []

    # Tests that do not test catalog loading use the bundled catalog, so their result does not depend on the publication.
    def docker(*parts, check=True):
        if parts[:1] == ("run",):
            parts = ("run", "-e", "LITELLM_LOCAL_MODEL_COST_MAP=True", *parts[1:])
        return subprocess.run(["docker", *parts], check=check, text=True, capture_output=True)

    def run(name, *parts):
        full = prefix + "-" + name
        containers.append(full)
        return docker("run", "-d", "--name", full, "--network", prefix, "--network-alias", name, *parts)

    def wait_for(check, description, seconds=150):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                if check():
                    return
            except (OSError, ValueError):
                pass
            time.sleep(1)
        raise RuntimeError(description + " did not become ready")

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with tempfile.TemporaryDirectory(prefix=prefix) as tmp:
        tmp = Path(tmp)
        (tmp / "config.yaml").write_text(CONFIG)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=provider",
                        "-addext", "subjectAltName=DNS:provider", "-keyout", str(tmp / "key.pem"), "-out", str(tmp / "cert.pem")],
                       check=True, capture_output=True)
        for name in ("config.yaml", "key.pem", "cert.pem"):
            (tmp / name).chmod(0o644)
        tmp.chmod(0o755)
        tls = ["--mount", f"type=bind,src={tmp},dst=/fixture,readonly"]
        source = ["--mount", f"type=bind,src={root / 'tests/playground_live'},dst=/playground_live,readonly"]
        overlay = []
        if args.source_overlay:
            repository = args.source_overlay.resolve()
            # The proxy may rewrite the dashboard files at startup, so it gets a copy.
            shutil.copytree(repository / "upstream/litellm/ui/litellm-dashboard/out", tmp / "out")
            overlay = ["--mount", f"type=bind,src={tmp / 'out'},dst={PACKAGE}/proxy/_experimental/out",
                       "--mount", f"type=bind,src={repository / 'catalog/model_prices_and_context_window.json'},dst={PACKAGE}/model_prices_and_context_window_backup.json,readonly"]
        database = "postgresql://fixture:fixture-only@db:5432/litellm"
        try:
            docker("network", "create", prefix)
            run("db", "-e", "POSTGRES_USER=fixture", "-e", "POSTGRES_PASSWORD=fixture-only", "-e", "POSTGRES_DB=litellm", "postgres:17-alpine")
            wait_for(lambda: docker("exec", prefix + "-db", "pg_isready", "-U", "fixture", check=False).returncode == 0, "database", 60)
            docker("run", "--rm", "--network", prefix, "-e", "DATABASE_URL=" + database, "--entrypoint", "prisma", args.image, "db", "push", "--schema=/app/schema.prisma", "--skip-generate")
            run("provider", "--user", "0", *tls, *source, "--entrypoint", "python", args.image, "/playground_live/provider.py", "/fixture/cert.pem", "/fixture/key.pem")
            run("proxy", "-p", "127.0.0.1::4000", *overlay, *tls, *source,
                "-e", "PYTHONPATH=/playground_live/site", "-e", "BEDROCK_FIXTURE_LOG=" + LOG,
                "-e", "SSL_CERT_FILE=/fixture/cert.pem", "-e", "LITELLM_LOCAL_MODEL_COST_MAP=True",
                "-e", "DATABASE_URL=" + database, "-e", "UI_USERNAME=admin", "-e", "UI_PASSWORD=fixture-dashboard-only",
                "-e", "LITELLM_DANGEROUSLY_PERMIT_WEAK_OR_UNSET_MASTER_KEY=true",
                args.image, "--config", "/fixture/config.yaml", "--host", "0.0.0.0", "--port", "4000")
            port = docker("inspect", prefix + "-proxy", "--format", '{{(index (index .NetworkSettings.Ports "4000/tcp") 0).HostPort}}').stdout.strip()
            base = "http://127.0.0.1:" + port

            def healthy():
                if docker("inspect", prefix + "-proxy", "--format", "{{.State.Status}}").stdout.strip() == "exited":
                    raise RuntimeError("proxy exited during startup: " + docker("logs", prefix + "-proxy").stderr[-2000:])
                with opener.open(base + "/health/liveliness", timeout=2) as response:
                    return response.status == 200
            wait_for(healthy, "proxy")
            ui = root / "upstream/litellm/tests/e2e/ui"
            result = subprocess.run([str(ui / "node_modules/.bin/playwright"), "test", "--config", "playwright.playground-live.config.ts"],
                                    cwd=ui, env={**os.environ, "VOICE_PROXY_URL": base})
            fetch = "import ssl,urllib.request; print(urllib.request.urlopen('https://provider/control', context=ssl._create_unverified_context()).read().decode())"
            azure = json.loads(docker("exec", prefix + "-proxy", "python", "-c", fetch).stdout)
            log = docker("exec", prefix + "-proxy", "cat", LOG, check=False).stdout
            nova = [json.loads(line) for line in log.splitlines()]
            if result.returncode:
                print("Azure fixture saw:", json.dumps(azure, indent=1))
                print("Bedrock fixture saw:", json.dumps(nova, indent=1))
                raise SystemExit(result.returncode)
            verify(azure, nova)
            logs = docker("logs", prefix + "-proxy")
            for marker in ("fixture-voice-provider-sentinel", "openai-insecure-api-key."):
                assert marker not in logs.stdout + logs.stderr, f"{marker} appeared in proxy logs"
            print("PASS: GPT-Live, Realtime and Nova Sonic sessions from the Playground, no credential in the logs")
        finally:
            for name in reversed(containers):
                docker("rm", "-f", "-v", name, check=False)
            docker("network", "rm", prefix, check=False)


def verify(azure, nova):
    def only(events, **match):
        return [e for e in events if all(e.get(k) == v for k, v in match.items())]

    assert not only(azure, kind="refused"), azure
    start = only(azure, kind="live.start")[0]
    assert start["type"] == "session.start" and start["model"] == "fixture-live-deployment", start
    assert start["voice"] == "flitz" and start["delegation"] == {"type": "client"}, start
    assert start["fields"] == ["audio", "delegation", "instructions", "model"], start
    rate = only(azure, kind="live.audio")[0]["rate"]
    assert 19000 < rate < 29000, f"GPT-Live received {rate:.0f} samples per second instead of 24000"
    appended = [e["event"] for e in only(azure, kind="live.event") if e["event"]["type"] == "session.commentary.append"]
    assert [e["delegation_id"] for e in appended] == ["item_fixture"], appended
    kinds = [e["event"]["type"] for e in only(azure, kind="live.event")]
    assert "session.input_audio.mute" in kinds and "session.input_audio.unmute" in kinds, kinds
    assert only(azure, kind="live.close"), azure

    update = only(azure, kind="realtime.update")[0]["session"]
    assert update["audio"]["output"]["voice"] == "alloy" and "input_sample_rate_hertz" not in update, update
    assert only(azure, kind="realtime.audio") and only(azure, kind="realtime.response"), azure

    assert {e["voice"] for e in only(nova, event="promptStart")} == {"lennart"}, nova
    audio = only(nova, event="audio")[0]
    assert audio["declared"] == 24000, audio
    assert 0.8 < audio["measured"] / audio["declared"] < 1.2, audio
    assert only(nova, event="silenceAfterSpeech") and only(nova, event="sessionEnd"), nova


if __name__ == "__main__":
    main()
