---
title: Product moat and invariants
type: principle
status: binding
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Product moat and invariants

**Non-negotiable for every change and for the Rust migration:**

> **Local first. Fully offline. Simple software.**

The README states that Nomad Hypertext “only works on Mac” today, uses a local vector database and local embedding model, and “does not need an internet connection to function” (`README.md:7-25`). That direction is the product’s moat. The current implementation does not yet satisfy all three properties literally; see [Gaps in the current implementation](#gaps-in-the-current-implementation).

## What each property means

### Local first

- The user’s notes folder is the durable source of truth and remains ordinary `.txt`/`.md` files readable and editable without Nomad Hypertext.
- The index is disposable derived state that can be rebuilt from the folder. Losing it must not lose notes or semantic structure the user cannot regenerate.
- Core features work against files already on the machine. There is no account, hosted workspace, telemetry dependency, or server-held state required to open, edit, index, or search notes.
- Sync or backup tools may operate on the folder externally, but the application must not depend on a specific cloud service and must detect or recover from external changes.

### Fully offline

- After installation, opening, editing, indexing, searching, and navigating related notes must work with no network connection.
- The embedding model, tokenizer, and required runtime assets ship with the application or are installed as an explicit, verified local package. First use must not require downloading a model.
- No runtime API calls to embedding providers, telemetry, update checks, error reporting, or license servers on the critical path. Optional update checks, if ever added, must be opt-in/off by default and must never gate functionality.
- “Offline” includes the index: vector search, persistence, and recovery are local operations.

### Simple software

- One application, one notes folder, plain files. A new user should be able to choose a folder, write, and click `#` without understanding databases, models, servers, or background daemons.
- Prefer the smallest architecture that meets correctness and latency needs: embedded storage, in-process core logic, no separately administered service. Do not add a local server, external database, message queue, or service manager just to satisfy a rewrite.
- Derived state stays explainable: visible indexing status, clear errors, deterministic rebuild. No hidden network or background behavior.
- Complexity must earn its place through a measured user need. In particular, do not add approximate nearest-neighbor infrastructure or hybrid search machinery before a baseline shows that simple embedded search is insufficient.
- A Rust core should still be usable as a simple library/CLI for tests and recovery, with the desktop shell as a thin adapter rather than the home of core rules.

## Decision test for proposals

A proposed feature or refactor is acceptable only if all answers are “yes”:

1. Can the user access and keep their notes without the app or any service?
2. Does every core flow work with networking disabled, from a clean install?
3. Can the behavior be explained and operated without administering another process or external dependency?
4. If it introduces derived data, can the user delete and deterministically rebuild it from the notes folder?
5. If it adds complexity (ANN index, model runtime, database, background worker, native module), is there a measured requirement and a simple fallback?

If a proposal requires a hosted service, a mandatory online model, a daemon the user must manage, or opaque state that cannot be rebuilt, reject it or redesign it to remain local, offline, and simple.

## Gaps in the current implementation

| Principle | Current gap | Evidence |
| --- | --- | --- |
| Local first | Notes are files, but the index is not reliably disposable/rebuildable in practice: delete/rename are not persisted, and rebuild has comment/timestamp inconsistencies. | `appDB.cjs:113-145`, `appDB.cjs:214-258` |
| Local first | The index lives inside the notes folder and stores absolute paths; moving the folder can invalidate every `parent` even though notes are intact. | `appDB.cjs:27-35`, `appDB.cjs:93-100` |
| Fully offline | The model is resolved by name through Transformers.js at runtime; cache is set to `${appPath}/.cache`, with no bundling/verification described. A fresh install may need a download, or fail if the app path is not writable. | `appEmbeddings.cjs:9-23` |
| Fully offline | No test asserts that all core flows succeed with the network disabled and a clean cache. | No automated test suite |
| Simple software | The core is spread across Electron main-process globals, renderer-side filtering/sorting and ad hoc caches; correctness depends on coordination the user cannot see. | `appDB.cjs`, `src/routes/note/+page.svelte` |
| Simple software | Users get no indexing status, error surface, or explicit recovery besides “clear index” and “reindex notes”. | `src/routes/appsettings/+page.svelte:80-124` |

## Consequences for the Rust migration

- Port the **product behavior and local-first file contract**, not the current persistence bugs.
- Bundle the model with the app and load it from a read-only resource directory; write only indexes/caches to a per-user app-data path. Prove offline operation in a test with the network disabled.
- Keep notes in place and rebuild the new index from files. Do not require importing notes into a new proprietary format or migrating the Orama binary as the source of truth.
- Start with embedded storage and exact vector search in-process. Evaluate approximate indexes, external vector databases or extra processes only after measuring a concrete scale/latency failure.
- Treat every background task (embedding, reindexing, recovery) as an internal worker owned by the app, not as a user-managed service.
- Any UI shell decision — keeping a webview with a Rust sidecar or using a Rust-native shell — must preserve one-install, no-daemon operation. The core should not depend on which shell is chosen.

## Related nodes

- [README](README.md)
- [Current state overview](current-state/overview.md)
- [Improvement backlog](improvement-backlog.md)
- [Rust migration implications](rust-migration-implications.md)
