#!/usr/bin/env python3
"""Load a checked catalog the way a running gateway does: served over HTTP to a released image."""

import argparse
import subprocess
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
URL = "http://catalog:8080/model_prices_and_context_window.json"


def docker(*parts, check=True):
    return subprocess.run(["docker", *parts], check=check, text=True, capture_output=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("checked", type=Path, help="directory with the catalog and source.json")
    args = parser.parse_args()
    checked = args.checked.resolve()
    prefix = "litellm-catalog-" + uuid.uuid4().hex[:8]
    server = prefix + "-catalog"
    mount = f"type=bind,src={checked},dst=/checked,readonly"
    # Internal network: the image can reach the candidate and nothing else.
    docker("network", "create", "--internal", prefix)
    try:
        docker("run", "-d", "--name", server, "--network", prefix, "--network-alias", "catalog",
               "--mount", mount, "--entrypoint", "python", args.image,
               "-m", "http.server", "8080", "--bind", "0.0.0.0", "--directory", "/checked")
        probe = "import urllib.request; urllib.request.urlopen('http://localhost:8080/source.json', timeout=2)"
        for _ in range(60):
            if docker("exec", server, "python", "-c", probe, check=False).returncode == 0:
                break
            time.sleep(1)
        else:
            raise SystemExit("the catalog server did not start")
        test = ROOT / "tests/deployment_patches/test_model_catalog.py"
        result = subprocess.run(
            ["docker", "run", "--rm", "--network", prefix, "--mount", mount,
             "--mount", f"type=bind,src={test},dst=/tests/test_model_catalog.py,readonly",
             "-e", "LITELLM_LOCAL_MODEL_COST_MAP=False", "-e", "LITELLM_MODEL_COST_MAP_URL=" + URL,
             "-e", "CANDIDATE_CATALOG_URL=" + URL, "-e", "CHECKED_CATALOG_DIR=/checked",
             "--entrypoint", "python", args.image, "/tests/test_model_catalog.py", "-v", "RuntimeCandidateCatalogTests"],
            check=False)
        raise SystemExit(result.returncode)
    finally:
        docker("rm", "-f", server, check=False)
        docker("network", "rm", prefix, check=False)


if __name__ == "__main__":
    main()
