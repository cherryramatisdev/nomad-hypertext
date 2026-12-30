# Third-party notices and license inventory

This file is the canonical inventory for third-party code, models and binary
assets distributed with the Rust port. Full license texts for shipped
components will be collected under `rust-port/licenses/` as each dependency is
pinned; this inventory is updated whenever a dependency or asset is added.

## Planned runtime components

| Component | Role | License | Source |
| --- | --- | --- | --- |
| `gte-small` model (Xenova/gte-small) | Embedding model (ONNX + tokenizer) in `resources/model/` | MIT | https://huggingface.co/Xenova/gte-small |
| ONNX Runtime | Inference runtime (via `ort` / `fastembed-rs`) | MIT | https://github.com/microsoft/onnxruntime |
| `fastembed-rs` | Rust embedding wrapper | Apache-2.0 OR MIT | https://github.com/Anush008/fastembed-rs |

## Rust crates

All crates used by `nomad-core` / `nomad-cli` must use permissive licenses
compatible with MIT/Apache-2.0. Generate the current list from `Cargo.lock`
(for example with `cargo metadata` or `cargo deny`) when dependencies are added,
and record any non-trivial notices here.

Current workspace crates (`nomad-core`, `nomad-cli`) have no third-party
dependencies.

## Frontend / shell (added in later milestones)

| Component | License |
| --- | --- |
| Tauri 2 | Apache-2.0 OR MIT |
| `tauri-plugin-dialog` | Apache-2.0 OR MIT |
| Svelte | MIT |
| CodeMirror 6 | MIT |

## Checklist for adding a dependency

1. Confirm the license is MIT / Apache-2.0 / BSD / ISC / similarly permissive.
2. Add it to the table above with role, license and source URL.
3. If the license requires attribution or notice text, add the full text under
   `rust-port/licenses/<crate-or-asset>.txt` and reference it here.
4. Model/binary assets also get their checksum in `resources/model/manifest.json`.
