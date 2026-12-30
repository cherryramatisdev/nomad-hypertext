---
title: Improvement backlog
type: backlog
status: proposed
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Improvement backlog

This is a prioritized list of changes needed to make the current product trustworthy and to prepare for a Rust implementation. It is constrained by the [product moat](product-moat.md): **local first, fully offline, simple software**. None of these items requires a server, hosted model, or user-managed daemon.

Priority meanings:

- **P0** — correctness or a violated product invariant; fix before relying on the index.
- **P1** — reliability, latency and user trust for daily use.
- **P2** — retrieval quality improvements that should follow a measured baseline.
- **P3** — engineering hygiene and simplification.

## Priority order

1. Make note/index mutations correct, durable and recoverable (`IMP-01`–`IMP-04`, `IMP-13`).
2. Guarantee the offline contract on a clean install (`IMP-05`).
3. Reconcile external state and make behavior observable (`IMP-06`, `IMP-09`).
4. Make query behavior consistent and responsive (`IMP-07`, `IMP-08`).
5. Measure retrieval, then improve matching and chunking (`IMP-10`–`IMP-12`).
6. Delete or finish unused surface (`IMP-14`).

## P0 — Correctness and product invariants

### IMP-01 — One coordinator for file and index writes

**Problem:** Autosave writes the file and updates the index in parallel with no transaction or recovery ([Note management § Editing and autosave](current-state/note-management.md#editing-and-autosave)). Snapshot persistence happens at arbitrary points. Crashes, embedding errors and overlapping operations leave the index disagreeing with disk.

**Outcome:** A single application service owns every mutation for a notes folder. Each operation has a defined commit order, persists its index change, and can be recovered on startup. No IPC handler or renderer mutates the index directly.

**Acceptance criteria:**

- Killing the process before, during and after a write never loses saved note text and never leaves an index entry pointing to nonexistent text after recovery.
- A failed embedding leaves either the previous indexed version or an explicit “pending/stale” state; it never silently drops a block and reports success.
- Queries observe a consistent snapshot while a write is in progress.
- Autosave failures surface an error and continue retrying rather than permanently wedging the loop.

### IMP-02 — Give blocks and notes stable identity

**Problem:** Index rows are matched by `parent` + content; navigation encodes block text in a URL. Edits delete/reinsert by value and renames re-embed everything. Duplicate blocks are ambiguous and stale links fail ([Similarity search § Linking from a result](current-state/similarity-search.md#linking-from-a-result)).

**Outcome:** Persistent IDs for notes and blocks, plus content hashes/revisions for detecting change. Paths and ordinal positions are metadata. Search results carry IDs and navigation resolves an ID, with explicit handling for missing or changed targets.

**Acceptance criteria:**

- Moving or renaming a note updates metadata without recomputing embeddings.
- Reordering blocks and editing one block do not disturb other block identities.
- Duplicate block text within a note is addressed unambiguously.
- Opening a stale result reports that the block changed/deleted, or opens its closest saved location, without throwing.

**Design question to settle first:** how block identity is maintained when the editor regenerates the entire text and a user inserts or deletes lines. A simple CRDT/stable editor model is not required; a defined reconciliation rule with tests is.

### IMP-03 — Persist and order deletes, renames and folder operations

**Problem:** Delete and rename index mutations never call `persistToFile`; folder renames/deletes do not await all index work; filesystem and index changes can diverge (`appDB.cjs:113-145`, `main.cjs:127-189`).

**Outcome:** All mutations use the `IMP-01` coordinator and are durable. Folder operations precompute targets and complete index/filesystem changes as one recoverable operation.

**Acceptance criteria:**

- Delete/rename then immediate restart leaves no old rows or paths in the index.
- A failed folder operation produces a clear rollback or a startup-reconcilable state, never a half-updated tree.
- Collisions and invalid names are rejected before any state changes.

### IMP-04 — Make segmentation, comments and schema identical in every path

**Problem:** Live diff excludes new `//` blocks but full indexing inserts them. Segmentation and diff live in separate files/processes. The schema declares `editDate`, inserts use `editTime`, and clear omits the field ([Indexing and embeddings § Segmentation](current-state/indexing-and-embeddings.md#segmentation)).

**Outcome:** One versioned segmentation rule produces typed blocks, including comment/group metadata. Full rebuilds and incremental updates produce identical index contents. The timestamp field exists in schema, insert data and query code.

**Acceptance criteria:**

- Golden tests cover lines, empty lines, closed/unclosed `~` groups, `//` comments, duplicate blocks and whitespace changes.
- Indexing a note twice is idempotent, and incremental updates converge to the same result as a full rebuild.
- Comment blocks never become searchable, regardless of path.
- Recency sort reflects a real, same-named timestamp and survives restart.

### IMP-05 — Make “fully offline from a clean install” true

**Problem:** `appEmbeddings.cjs` resolves `Supabase/gte-small` at runtime and points the cache at `${appPath}/.cache`. That can require network access on first use and may target a non-writable location in a packaged app.

**Outcome:** Model/tokenizer assets are bundled and versioned with the app, loaded from read-only resources, and require no network. Writable caches are in user data. Missing or corrupt assets yield a clear local error with a repair path.

**Acceptance criteria:**

- On a clean machine with networking disabled, install → choose folder → reindex → search works.
- No code path on startup, editing, indexing or searching makes a network request.
- The model ID, revision and vector dimension are recorded in index metadata and verified on open.

## P1 — Reliability, consistency and responsiveness

### IMP-06 — Reconcile notes and index on startup and external changes

**Problem:** Startup only restores the index; “reindex notes” is a manual timestamp heuristic that can miss copied files, modifications during a run, and partial failures ([Indexing and embeddings § Directory reindex](current-state/indexing-and-embeddings.md#directory-reindex)).

**Outcome:** At startup and through cheap local watching/scanning, detect added, removed and modified notes and reconcile them. A manual “Rebuild index” performs a deterministic full rebuild. Progress and stale state are visible.

**Acceptance criteria:**

- Editing a file outside the app is reflected without “clear index”.
- A reindex interrupted halfway resumes or restarts safely and does not claim completion.
- Copied files with preserved timestamps are detected by content/state comparison, not only `mtime`.
- No network or platform-specific cloud API is required.

### IMP-07 — Define retrieval semantics outside the renderer

**Problem:** Orama returns up to 1000 hits before same-note/exact filtering; inline and global thresholds differ; global input embeds every keystroke without debounce or stale-request protection; inline filter changes re-embed; recency sorting is broken ([Similarity search § Retrieval pipeline](current-state/similarity-search.md#retrieval-pipeline)).

**Outcome:** One retrieval API accepts query text or block ID, explicit threshold/limit, filters, sort and request generation. Filtering and aggregation happen in the core before the limit. Global search debounces, cancels superseded work and ignores stale responses.

**Acceptance criteria:**

- The effective threshold is visible and consistent for the same query mode.
- Same-note exclusion does not reduce result count below the requested limit when other candidates exist.
- Typing quickly issues at most one in-flight embed per latest value and never displays an older response after a newer one.
- No embedding happens in the renderer; UI components only render returned view models.

### IMP-08 — Isolate embedding in a bounded worker

**Problem:** Embedding inference runs in the Electron main process; the pipeline is resolved per call; file concurrency is capped but per-file block concurrency is unbounded; rename re-embeds everything.

**Outcome:** A single initialized embedding runtime lives off the UI/IPC-critical path, with a bounded queue, batching where useful, cancellation and backpressure. Covered by `IMP-02` for avoiding rename work.

**Acceptance criteria:**

- A large reindex leaves the window responsive and can be cancelled.
- Only one model instance is loaded per process; jobs have bounded queue/memory.
- Query latency and resource usage are measured on a representative corpus.

### IMP-09 — Surface indexing and save state; validate operations

**Problem:** Save/index errors are logged or swallowed; the guard can stop autosave after a rejected write; settings give no progress or result; new folder/name input is unvalidated; clearing the index has no confirmation.

**Outcome:** Simple visible state such as “saved”, “saving”, “indexing n/m”, “index stale/error” and actionable retry/rebuild. All mutations return structured outcomes. Validation happens before mutation.

## P2 — Retrieval quality (measure first)

### IMP-10 — Build a local retrieval evaluation baseline

**Problem:** Thresholds, labels and the claim that `gte-small` block search works are unmeasured. There is no test corpus or relevance definition.

**Outcome:** A small, private-by-default local harness (generated or user-provided notes, no telemetry) measures exact-term lookup, known-related blocks, irrelevant-query behavior, score distributions, latency and failure examples for full rebuilds and incremental states. This is a development tool, not a runtime dependency.

**Acceptance criteria:**

- Metrics are reproducible for a fixed model/chunker/index version.
- Thresholds are chosen from distributions and task trade-offs, with regressions visible in CI.
- The report states where pure dense retrieval fails (names, code, short blocks, long groups).

### IMP-11 — Improve ranking only where the baseline justifies it

**Problem:** Pure dense retrieval has no exact/keyword recovery, and “match %” overstates similarity.

**Outcome:** Evidence-driven adjustments using simple local components. Candidate options: hybrid lexical + vector scoring, threshold calibration, clearer wording such as “similarity” rather than “match”, and a visible no-results explanation. Add lexical search only if exact-term cases fail; add reranking only if simpler scoring is insufficient.

**Acceptance criteria:**

- Any added scoring path improves agreed metrics without an unacceptable offline footprint or latency.
- The user can tell why a result appeared and can find exact names/terms reliably.
- No hosted search or reranker is introduced.

### IMP-12 — Improve block construction and result diversity

**Problem:** Lines are often too short and grouped blocks can exceed the model window; global results can be dominated by one note.

**Outcome:** Evaluate paragraph-aware chunking, headings/context, overlap and length limits on the baseline corpus. Add simple note-level diversity or aggregation only if it improves the task results.

**Acceptance criteria:**

- Chunking is deterministic, versioned and shared by indexing, highlighting and navigation.
- Long grouped content is not silently truncated without a documented policy.
- Global results give a useful spread across notes when appropriate.

## P3 — Engineering hygiene

### IMP-13 — Automated tests and crash/recovery CI

**Problem:** No test suite; only a manual `test.sh` that removes `.dbfile.msp` and cache. Lifecycle bugs are therefore invisible.

**Outcome:** Unit tests for segmentation/diff/identity, service-level tests against temporary folders, failure injection for IO and embeddings, integration tests through the command boundary, and an offline packaging test. Tests run locally and in CI without network.

**Acceptance criteria:** P0 invariants from this backlog are executable tests, including restart persistence and crash points between filesystem and index commits.

### IMP-14 — Finish or remove unused surface

**Problem:** Tags are extracted but never used; standalone `embedding.mjs` duplicates app embedding logic and contains an unused OpenAI path; `db.mjs`, import/query scripts and PDF parsing are outside the app flow; `tags` and `editDate` schema drift exists; some UI state is commented or misleading.

**Outcome:** Keep one supported model-runtime path and one core implementation. Remove dead external-provider code and experimental scripts unless they have a clear offline developer workflow. Either implement tag retrieval or stop storing tags. Documentation matches actual behavior.

## Simplify rather than over-engineer

Until measurements require otherwise, do **not** add:

- a local server process, external vector database, or managed service;
- cloud embeddings or hosted inference;
- approximate nearest-neighbor infrastructure before exact in-process search is shown to be too slow at realistic corpus sizes;
- a plugin system, event bus or generic workflow engine to solve what a write coordinator and typed command API can handle;
- cross-device sync, accounts or collaboration as part of the migration.

The simplest acceptable target is one local application with an embedded core: plain note files, a rebuildable local index, one bundled embedding model, exact vector search, and optional simple lexical matching if the baseline demands it.

## Related nodes

- [Product moat and invariants](product-moat.md)
- [Current state overview](current-state/overview.md)
- [Technical summary](technical-summary.md)
- [Rust migration implications](rust-migration-implications.md)
