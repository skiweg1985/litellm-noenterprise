#!/bin/sh
# Build the native stage of the Dockerfile and copy its output to <directory>/out.
# Pass that directory as `--build-context native=<directory>` to skip compiling it again.
set -eu
target=${1:?usage: build_native.sh <directory>}
image=litellm-noenterprise-native:ci
docker build --platform linux/amd64 --progress plain --target native -t "$image" .
container=$(docker create "$image")
trap 'docker rm "$container" >/dev/null' EXIT
mkdir -p "$target"
docker cp "$container:/out" "$target/out"
test -s "$target/out/_native.abi3.so"
test -n "$(ls "$target/out/notices")"
