#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export REPO_ROOT="$repo_root"
profile='(version 1)(allow default)(deny network*)'

if ! command -v sandbox-exec >/dev/null 2>&1; then
  echo "sandbox-exec is required to prove network isolation on macOS" >&2
  exit 1
fi

sandbox-exec -p "$profile" /bin/bash -euo pipefail -c '
python3 - <<"PY"
import errno
import socket

try:
    with socket.create_connection(("1.1.1.1", 443), timeout=3):
        pass
except OSError as exc:
    if exc.errno != errno.EPERM:
        raise SystemExit(f"network canary failed for an unexpected reason: {exc}")
    print("network canary: blocked by sandbox (EPERM)")
else:
    raise SystemExit("network canary unexpectedly connected to 1.1.1.1:443")
PY

cd "$REPO_ROOT/rust-port"
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --offline -- -D warnings
cargo test --workspace --offline

cd "$REPO_ROOT"
node --test fixtures/fixture.test.mjs
'
