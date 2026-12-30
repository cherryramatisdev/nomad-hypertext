# nomad-hypertext Rust port

Rust/Tauri replacement for the Electron app that lives at the repository root.
The legacy app stays at the root as the parity/reference implementation until
M6 (`docs/implementation.md`, `docs/rust-migration-implications.md`).

## Layout

```text
rust-port/
  Cargo.toml            workspace manifest (nomad-core, nomad-cli)
  Cargo.lock            checked in for reproducible/offline builds
  rust-toolchain.toml   pinned toolchain (MSRV 1.98, rustfmt + clippy)
  rustfmt.toml, clippy.toml
  .cargo/config.toml    cargo aliases (lint, test-offline, ...)
  justfile              fmt / clippy / test / offline-test / build
  crates/nomad-core/    shell-agnostic library
  crates/nomad-cli/     headless CLI for tests and index recovery
  src-tauri/            placeholder for the Tauri adapter (S0.3 / S5.1)
  resources/model/      placeholder for bundled gte-small ONNX + tokenizer
  THIRD_PARTY_NOTICES.md  license inventory and notices policy
```

## Common commands

```sh
cd rust-port
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo test --workspace --offline
cargo run --bin nomad-cli -- --version
```

With `just` installed: `just check` runs fmt-check, clippy and offline-test.

Cargo aliases in `.cargo/config.toml` mirror these: `cargo fmt-check`,
`cargo lint`, `cargo test-offline`, `cargo bin --version`.

## Offline CI

`.github/workflows/offline-rust.yml` runs the Rust format, Clippy and test
checks plus the legacy fixture schema suite on macOS. The workflow first runs
`cargo fetch --locked` to populate the Cargo source cache, then
`scripts/check-offline-ci.sh` runs every check inside a macOS sandbox that
denies network access. Its canary attempts a direct connection to `1.1.1.1:443`
and requires the sandbox's `EPERM` denial before running tests. Cargo lint and
test commands also use `--offline`, so a missing cached dependency fails rather
than downloading during validation.

The workflow caches `~/.cargo/registry` and `~/.cargo/git` using the runner OS
and `rust-port/Cargo.lock` hash. On a cold cache, the locked fetch step downloads
the exact sources before the network-denied checks; subsequent runs restore that
cache. Keep `Cargo.lock` checked in and update it with intentional dependency
changes. Vendor dependencies only if clean-runner network bootstrap becomes
unavailable or the release policy requires fully checked-in sources; the current
cache-plus-lockfile flow keeps the repository smaller while making the offline
test phase reproducible.

## Licenses

See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Shipped licenses live
under `rust-port/licenses/` once third-party code or model assets are added.
