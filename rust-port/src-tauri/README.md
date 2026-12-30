# src-tauri (placeholder)

Reserved for the Tauri 2 adapter crate that maps Tauri commands and channels
onto the `nomad-core` command/event API (`docs/implementation.md § 10–12`).

The actual scaffold lands with the Tauri packaging spike (S0.3) and the
adapter/command contract milestone (S5.1). It is listed under `exclude` in the
workspace `Cargo.toml` until then so the headless workspace builds without GUI
dependencies.
