---
title: Rust migration implications
type: migration-guide
status: proposed
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Rust migration implications

This page translates the current system into requirements and boundaries for a Rust implementation. It is a guide, not a commitment to specific crates. Everything here is subordinate to the [product moat](product-moat.md): **local first, fully offline, simple software**.

## What must survive the migration

| Product behavior | Why it matters | Current reference |
| --- | --- | --- |
| Notes remain ordinary `.txt`/`.md` files in a user-chosen folder. | User ownership, local-first, external editing and backup. | [Note management](current-state/note-management.md#folder-selection-and-boot) |
| The app remains useful without the index; rebuilding is always possible from files. | Derived state must be disposable. | [Indexing and embeddings](current-state/indexing-and-embeddings.md) |
| Blocks are the retrieval unit; `~` groups lines and `//` hides blocks from search. | Core authoring vocabulary and the semantic-link UX. | [Indexing and embeddings § Segmentation](current-state/indexing-and-embeddings.md#segmentation) |
| Inline related content and global search both work on a fresh offline install. | The main feature moat. | [Similarity search](current-state/similarity-search.md) |
| Local model, local index, no account or server. | Privacy and offline simplicity. | [Product moat](product-moat.md) |
| Results navigate to the exact source block with clear handling if it moved. | Trust in hyperlinks. | [Note management § Opening a search result](current-state/note-management.md#opening-a-search-result) |

Listening for changes and supporting external edits are improvements needed to make “local first” honest, not new scope.

## What must not be ported literally

These are implementation defects, not requirements:

- Matching index rows by `parent` + block text, and querying `parent` through full-text search to clean it up.
- Re-embedding content to rename a file or folder.
- Persisting only on some operations, whole-DB binary snapshots with no commit protocol, and global uncoordinated mutation of the database.
- Storing no model/schema/chunker version in the index.
- Silent per-block indexing failure and time-based “indexed up to here” heuristics.
- Carrying block text and paths in a URL as the target identity.
- Different threshold/comment semantics between live and full indexing paths.
- Running CPU-heavy inference and all persistence on the thread that owns UI IPC.
- Duplicating core logic across runtime, renderer and CLI scripts.

## Proposed domain model

Start with explicit types whose invariants can be tested:

```text
NotesRoot                 selected directory; identity of the workspace
NoteId                    stable identity independent of path
BlockId                   stable identity independent of text, ordinal and path
SourceRevision            content hash / observed version of a note file
Block                     id, note_id, ordinal, raw text, content hash, kind, group id, tags
EmbeddingSpace            model id + revision + dimension + normalization + tokenizer revision
IndexGeneration           schema + chunker + embedding-space versions and write sequence
IndexState                Fresh | Pending(blocks) | Stale(error) | Rebuilding(progress)
SearchHit                 BlockId, NoteId, path, text, score, rank explanation
```

Two identity choices need an explicit decision and tests before coding storage:

1. **Note identity:** persistent ID stored in an app-owned manifest keyed by path vs. path-derived identity. A manifest helps moves inside the app but adds state and must be rebuilt when external tools move files. A simpler path-based note identity with stable block IDs may be sufficient if stale references are repaired by content/path lookup.
2. **Block identity across full-text replacement:** how inserting/editing/deleting lines maps old blocks to new ones. The simplest viable approach is deterministic reconciliation within a note using ordinals, exact-text matches and content hashes; more elaborate editor CRDTs are unnecessary unless real editing tests show otherwise. Duplicate blocks and reorderings must be specified.

Keep the model small. Do not create graph nodes/edges, embeddings entities or note tables beyond what retrieval and navigation require.

## Recommended core boundaries

| Boundary | Owns | Must not own |
| --- | --- | --- |
| `domain` | IDs, blocks, segmentation, diff/reconcile rules, errors, versions | Filesystem, DB, UI, model runtime |
| `workspace` / `notes` | Reading/writing files atomically, directory operations, observing external changes, mapping paths ↔ IDs | Vector ranking or model loading |
| `index` | Durable block/index store, metadata/model versions, transactions, migration/rebuild | Deciding what a block means or how tokens split |
| `embedding` | One bundled model runtime, tokenizer, batching, cancellation, vector output | Persistence, ranking, UI feedback |
| `retrieval` | Candidate query, filtering, exact vector scoring, optional lexical matching, sorting/aggregation | Rendering and navigation side effects |
| `app service` | Serializing mutations, commit/recovery protocol, orchestrating workspace + embedding + index, exposing commands/queries | Window details or transport-specific types |
| desktop shell | Commands/events, views, user input, progress and errors | Domain rules, direct database access, inference |

The core should compile and be testable as a plain library/CLI with no GUI, network or Electron runtime. That is both a testing asset and a simplicity check.

## Storage and indexing direction

Requirements for the replacement index:

- Durable and transactional per logical update; no whole-database rewrite required for one block.
- Stores stable IDs, source path, content hash, timestamps, tags if retained, vector, and nullable/embedding state for pending work.
- Stores and verifies embedding-space, chunker and schema versions. Incompatible state triggers a rebuild, never silent reuse.
- Rebuild/update is idempotent. A crash at any point is recoverable.
- Supports lexical search eventually, but only add it if evaluation shows dense-only misses exact terms.

A simple starting point is an **embedded single-file database** owned by the app, with metadata and 384-dimensional vectors stored together and exact cosine scoring in Rust over in-memory vectors. For personal note collections this is likely smaller and simpler than operating an ANN index or an external vector database; validate size/latency on a representative corpus before assuming either way. Full-text indexing can be added through the same embedded store if needed.

Do not keep the Orama binary format. Rebuild the new index from the notes on first open. The old `.dbfile.msp` can be left untouched during rollout and deleted only after migration is verified; it is never the source of truth.

## Embedding runtime direction

- Ship a fixed model compatible with the current `gte-small` embedding space (or deliberately select another after a baseline), its tokenizer and runtime libraries inside the application bundle.
- Load one instance lazily on a background worker. Use bounded queues/batches and cancellation; expose progress/backpressure to the app service.
- Output normalized 384-dimensional vectors today; make dimension/model metadata explicit so changing them is a rebuild, not a schema failure.
- Verify checksums at build/package time. At runtime, a missing/corrupt model is a clear local error, not a download attempt.
- Candidate Rust runtime approaches (for example ONNX Runtime bindings or Candle) should be evaluated on packaging size, macOS arm64/x64 support, CPU latency, license and offline asset handling. This is an implementation spike, not an upfront commitment.

## Consistency and recovery design

The hard problem is coordinating three things that cannot share a native transaction: a note file, a vector index, and (if separate) an app manifest. Pick and document one ordering.

A simple model that fits the moat:

1. Serialize mutations per notes folder through a command queue.
2. Write changed note files atomically (temp file + rename with safe permissions) and record the note's new source revision.
3. Extract blocks and compute embeddings outside the write lock where possible.
4. Commit index changes in one local transaction keyed by note ID/revision.
5. On startup or before reading, compare recorded revisions and repair stale/missing entries from files.

For deletions/renames, commit the intent or completed index transaction alongside an operation record so a crash can be resolved by reconciliation. Do not depend on a fragile order where neither side can be recovered without re-embedding everything. A full rebuild command must always remain available as the ground-truth fallback.

Search reads should use a consistent snapshot/generation. Writes and queries must not observe partially deleted or partially inserted notes.

## Suggested migration order

0. **Lock the moat and behavior.** Turn agreements from this graph into executable tests: segmentation examples, note CRUD, comment/group behavior, exact-term cases, restart persistence, offline clean-install core flow. This can begin before Rust code.
1. **Build a headless Rust core.** Implement domain types, segmentation/diff, note repository and an app service over a temporary directory. Validate with property/integration tests and a small CLI. No UI, model or ANN yet.
2. **Implement durable local index and lifecycle.** Add stable IDs, transactional updates, version metadata, startup reconciliation, full rebuild, crash-point tests. This is the main migration risk; finish it before UI work.
3. **Integrate the bundled embedding worker.** Verify model parity, normalized vectors, batching, cancellation, packaging and offline operation. Run the retrieval baseline against the old app's outputs where comparable.
4. **Implement retrieval and port UX semantics.** Inline/global modes, consistent filters/thresholds, sorting, history/navigation and result highlighting by ID. Add lexical fallback only from evaluation evidence.
5. **Choose and build the thin desktop shell.** Keep commands/events stable and UI-specific state outside the core. Port features incrementally; no second database or side server.
6. **Migrate users by rebuilding.** On opening a notes folder in the Rust app, scan files and build a new versioned index beside/replacing only app-owned derived data. Never convert notes. Keep a clean fallback to the old app while in beta; because both operate on the same plain files, users must not run both indexers on the same folder simultaneously.

## Acceptance gates for the Rust version

- **Moat gate:** clean install with networking disabled passes edit, close/reopen, external edit, rebuild, inline search, global search, result navigation and recovery tests.
- **Data gate:** for every mutation sequence and injected crash point, reopening yields notes identical to disk and an index whose rows correspond to current blocks; a full rebuild reaches the same state.
- **Latency gate:** the UI remains responsive during a large reindex; query p95 and memory are measured on a representative corpus and meet an agreed local budget.
- **Quality gate:** retrieval metrics are no worse than the agreed baseline for exact, related and irrelevant queries; regressions block release.
- **Simplicity gate:** no daemon, external service, account, network dependency or unreviewed native sidecar. Packaging produces one user-installable application plus recoverable local data.

## Open decisions

These should be resolved with small spikes/tests, not assumed in a rewrite. The concrete choices made for the target implementation are recorded in [Target implementation decisions](implementation.md#17-resolved-open-decisions):

1. Shell strategy: keep the Svelte UI via a Rust-backed desktop shell, or rebuild the UI in a Rust-native toolkit. The core boundaries above are independent of this.
2. Embedded storage engine and whether lexical FTS lives in the same store.
3. Exact vector scan vs. approximate index, based on measured corpus size and latency.
4. Block identity reconciliation and what “open a stale result” should do.
5. Whether `//` and `~` syntax stays exactly as is or is cleaned up while retaining backward compatibility with existing notes.
6. Whether tags are implemented or removed; if retained, what tag UI/retrieval means.
7. Beta coexistence: index filename/versioning and preventing two app versions from writing the same derived state.

## Related nodes

- [Product moat and invariants](product-moat.md)
- [Current state overview](current-state/overview.md)
- [Technical summary](technical-summary.md)
- [Improvement backlog](improvement-backlog.md)
