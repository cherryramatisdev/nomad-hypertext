---
title: Target implementation decisions
type: implementation-plan
status: proposed
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Target implementation decisions

This page records the concrete stack and design choices for the rewrite. It is subordinate to the [product moat](product-moat.md) (**local first, fully offline, simple software**) and fills in the open decisions listed in [Rust migration implications § Open decisions](rust-migration-implications.md#open-decisions).

**Decided stack:** a headless Rust core (`nomad-core`) using **SQLite** for durable derived state and **`fastembed-rs` / ONNX Runtime (`ort`)** with a **bundled `gte-small` ONNX model**, wrapped by a **Tauri 2** desktop shell whose frontend is the existing **Svelte** UI plus **CodeMirror 6** as a plain-text editor. No server, no sidecar, no daemon, no network on any runtime path.

## Decision summary

| Area | Decision | Why |
| --- | --- | --- |
| Core language | Rust, headless library + thin CLI | Testable without GUI; shared by shell and tests |
| Durable index | Per-workspace SQLite file in app data (`rusqlite`, `bundled`) | Transactions, one local file, versioned metadata |
| Vectors | `BLOB` in SQLite + in-memory flat snapshot for scoring | Exact search, simple, fast at note scale |
| Search | Exact cosine (dot product on normalized vectors), no ANN | Moat says measure first; exact is enough for personal corpora |
| Embedding runtime | `fastembed-rs` over `ort`, user-defined local model | Same ONNX graph family as today; no runtime download |
| Model | Bundled `Xenova/gte-small` ONNX + tokenizer (384d, mean pool, L2-normalized) | Matches existing embedding space; MIT-licensed |
| Embedding execution | Dedicated worker thread(s), bounded queue, two priorities | Keeps UI/core responsive; cancellable queries |
| Lexical search | Not in v1; SQLite FTS5 reserved for later | Add only if the IMP-10 baseline shows dense misses |
| Desktop shell | Tauri 2 (system WKWebView on macOS) | Small binary, low overhead, reuses Svelte UI and CodeMirror |
| Editor | CodeMirror 6 plain-text editor, one `EditorView` | Plain `.txt`/`.md` editing; mature IME/undo/soft-wrap |
| Block UI | Core segmentation drives editor line decorations and `#` markers | One segmentation rule; no second rendered DOM layer |
| Navigation | Typed result payloads with `NoteId`/`BlockId`; resolved in core | No text matching, no content in URLs |
| Old index | Ignore and never migrate `.dbfile.msp`; rebuild from files | Index is derived state |
| Removed scope | Tags, PDF import, OpenAI paths, standalone JS scripts | Unused or violates the moat (IMP-14) |

## Runtime topology

```mermaid
flowchart LR
  subgraph Webview["Tauri webview — Svelte + CodeMirror 6"]
    UI[Sidebar / editor / results panel / search modal / status bar]
  end

  subgraph Core["nomad-core — one process, modules"]
    SVC[App service actor]
    WS[workspace / notes]
    IDX[index: SQLite + snapshot]
    RET[retrieval]
    EMB[embedding worker]
  end

  FS[Notes folder<br/>.txt / .md only]
  DB[(index.sqlite<br/>app data)]
  RES[Read-only resources<br/>bundled model + tokenizer]

  UI <-->|"commands / view models"| SVC
  SVC --> WS --> FS
  SVC --> IDX --> DB
  SVC --> RET
  RET --> IDX
  RET --> EMB
  SVC --> EMB
  EMB --> RES
```

- The Tauri Rust process is the only process with filesystem, SQLite and inference access. The webview has no filesystem, database or network plugins.
- `nomad-core` compiles as a plain library with no GUI dependency. `src-tauri` is a thin adapter that maps Tauri commands and `Channel`s onto the core command/event API. `nomad-cli` can drive the same API for tests and index recovery.
- No notes content, vectors or model weights cross the IPC boundary. Only view models and status events do.

## Suggested repository layout

```text
crates/
  nomad-core/
    src/
      domain/        IDs, blocks, segmentation, hashes, errors, versions
      workspace/     atomic file IO, tree listing, watcher, reconcile scan
      index/         SQLite schema, transactions, vector snapshot, migrations
      embedding/     model assets, worker, queue, batching, cancellation
      retrieval/     query embedding, exact scoring, filters, ranking
      service/       command actor, event stream, lifecycle protocol
  nomad-cli/         headless commands for tests/recovery
src-tauri/           Tauri commands, channels, menu, app setup
src/                 Svelte UI (ported components, CodeMirror editor)
resources/model/     gte-small ONNX + tokenizer, checksum manifest
```

The boundaries are the ones in [Technical summary § Target boundaries](technical-summary.md#target-boundaries-for-a-rust-core); the module list is a starting shape, not a mandate to split crates prematurely. Keep one crate until build times or dependency hygiene require splitting.

---

# Rust core

## 1. Workspace and identity

### Workspace

- A workspace is the user-selected notes root. Its canonical path is stored in app settings (`config.json` in app data).
- Each workspace has one index at `<app-data>/indexes/<workspace-key>.sqlite`, where `workspace-key` is a hash of the canonical root path. The index is **not** stored inside the notes folder; the user's directory stays ordinary notes.
- The old `<notesDir>/.dbfile.msp` is ignored and never read or deleted automatically.
- If the notes root is moved, the user selects the new folder; a fresh index is built from files. If app data is lost, the index is rebuilt by scanning. Losing the index never touches notes.

### IDs

All IDs are internal to derived state; none are written into note files.

| ID | Lifetime | How assigned |
| --- | --- | --- |
| `WorkspaceId` | per index DB | Derived from canonical root path |
| `NoteId` | index lifetime | UUIDv7 on first discovery; preserved for in-app renames/moves; on external rename can be adopted when content hash uniquely matches a vanished note |
| `BlockId` | index lifetime | UUIDv7 per reconciled block; preserved by the reconciliation rule below |
| `content_hash` | stable | BLAKE3 of canonical block text (trimmed); also used as embedding-cache key |

A full rebuild regenerates note and block IDs. Search results are ephemeral and refreshed after a rebuild, so no durable consumer depends on ID stability across rebuilds.

### Note paths

Paths in the database are **relative to the workspace root** and always use `/` separators. Absolute paths exist only in memory for filesystem calls. The notes folder can be at any location; block rows never store absolute paths.

## 2. Database schema

Single SQLite connection owned by the service actor. Connection setup:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

`WAL` keeps reads/writes cheap and crash-safe; the DB plus `-wal`/`-shm` files are app-owned derived state in app data, so sidecar files inside the notes folder are never an issue.

```sql
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE notes (
  id          TEXT PRIMARY KEY,
  rel_path    TEXT NOT NULL UNIQUE,
  source_hash TEXT NOT NULL,           -- BLAKE3 of whole file bytes
  size_bytes  INTEGER NOT NULL,
  mtime_ns    INTEGER NOT NULL,
  indexed_at  INTEGER NOT NULL
);

CREATE TABLE blocks (
  id           TEXT PRIMARY KEY,
  note_id      TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  ordinal      INTEGER NOT NULL,       -- order within note
  content_hash TEXT NOT NULL,          -- BLAKE3 of canonical text
  text         TEXT NOT NULL,          -- canonical (trimmed) block text
  start_line   INTEGER NOT NULL,       -- 0-based, inclusive
  end_line     INTEGER NOT NULL,       -- 0-based, inclusive
  kind         TEXT NOT NULL,          -- 'line' | 'group'
  UNIQUE (note_id, ordinal)
);

CREATE INDEX blocks_by_hash ON blocks(content_hash);
CREATE INDEX blocks_by_note ON blocks(note_id, ordinal);

CREATE TABLE embeddings (
  content_hash TEXT PRIMARY KEY,
  vector       BLOB NOT NULL,          -- 384 × f32 little-endian, normalized
  created_at   INTEGER NOT NULL
);
```

Design points:

- **Embeddings are shared by content hash.** Identical block text maps to one vector row. Renaming a note, reordering blocks or duplicating identical lines never re-embeds.
- **Pending work is implicit.** A block is pending when its `content_hash` has no row in `embeddings`. No nullable vector column or separate queue table is needed; pending blocks are found by `LEFT JOIN ... WHERE e.content_hash IS NULL`.
- **Block metadata is committed before its vector.** Saving a note updates `notes`/`blocks` immediately in one transaction; vectors follow asynchronously. Queries only score blocks with a committed embedding.
- **`meta` holds version and space info** (all strings):

| Key | Example | Checked when |
| --- | --- | --- |
| `schema_version` | `1` | On open; mismatch triggers migration or rebuild |
| `chunker_version` | `1` | On open; mismatch triggers rebuild |
| `embedding_space` | `gte-small/onnx/q8/18dec105109b6004369799ca4761fb8fb413c64172c02147bcfac186b5c5f6cb` | On open; mismatch refuses reuse and triggers rebuild |
| `embedding_dim` | `384` | On open and on vector write |
| `embedding_pooling` | `mean` | On open |
| `embedding_normalize` | `true` | On open |
| `generation` | monotonic integer | Incremented on every committed mutation; exposed to UI |
| `last_reconciled_at` | unix ms | Diagnostics |

- Comments (`//` blocks), empty blocks and `~` delimiter lines are never stored in `blocks`.
- Tags are not extracted or stored in v1. If tags return later, they get their own explicit feature and tests.

### Incompatible state

On open, the service compares `meta` against the binary's constants and the bundled model checksum. If schema is compatible but chunker or embedding space is not, the service empties `notes`, `blocks` and `embeddings` in one transaction, updates `meta`, and starts a full scan with visible progress. It never silently mixes vectors from different spaces.

## 3. Segmentation contract

One pure function in `domain` is used by indexing, editor decorations, result highlighting and tests:

```rust
pub fn segment(text: &str) -> Vec<BlockRange>
// BlockRange { ordinal, start_line, end_line, canonical_text, kind, is_comment }
```

Rules, matching current behavior except where noted:

1. Split on `\n`. A normal non-empty line is one `line` block.
2. A line whose trimmed value is `~` toggles grouping. Lines between paired `~` markers join with `\n` into one `group` block. The `~` lines themselves are not blocks. An unclosed group flushes its buffered lines as separate line blocks.
3. Empty / whitespace-only blocks are ignored.
4. Lines whose trimmed text starts with `//` are comment blocks and are excluded from the index **in every path** (fixes the live-vs-full inconsistency, IMP-04).
5. `canonical_text` is the block text with leading/trailing whitespace trimmed. Grouped lines are joined with `\n` before trimming. Hashing and embedding use `canonical_text`.
6. If a grouped block exceeds the token limit, the model truncation behavior is preserved for now and recorded by `chunker_version`; any chunking change is a new version that forces a rebuild (IMP-12).

Line numbers are 0-based inclusive and refer to the file's `\n`-separated lines, which is exactly what the editor needs for line decorations. The renderer must never re-implement these rules; it calls the core's `segment_text` command when it needs ranges for the current buffer.

## 4. Embedding subsystem

### Model assets

- Bundle `Xenova/gte-small` at revision `5927d1727bb12db490052a1b33265ad78058de08`, specifically `onnx/model_quantized.onnx`, plus `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json` and `config.json`, under `resources/model/`. The quantized artifact matches the legacy `Supabase/gte-small` pipeline; SHA-256 `18dec105109b6004369799ca4761fb8fb413c64172c02147bcfac186b5c5f6cb` is the `embedding_space` suffix. The S0.3 parity results are in [docs/spikes/s0.3.md](spikes/s0.3.md).
- Model properties: BERT-style encoder, ~33M parameters, 384 dimensions, mean pooling, L2 normalization, no query/passage prefix, 512-token maximum. Assets are read-only resources inside the app bundle and verified against a manifest at startup. Missing or corrupt assets produce an explicit local error with a repair hint; the app never downloads a model.
- Licenses: `gte-small`/`Xenova/gte-small` MIT; ONNX Runtime MIT; `fastembed-rs` Apache-2.0/MIT. Retain license notices in the bundle.

### Runtime

- Use **`fastembed-rs`** (`TextEmbedding::try_new_from_user_defined`) with the `hf-hub`/network features disabled, loading bytes from the bundled resource directory. This gives tokenizer loading, pooling and batching on top of `ort`.
- If `fastembed-rs`'s user-defined path blocks an upgrade or asset layout we need, fall back to **`ort` directly + `tokenizers`**, keeping the same model files. That is an implementation detail behind an `Embedder` trait with one method: `embed(texts) -> Result<Vec<[f32; 384]>>`.
- Exactly one model session is created lazily per process on the embedding worker, after the window is visible. Initialization failure is surfaced, not retried forever.
- CPU threading is capped below the machine's core count so the UI process is not starved; batch size is bounded (start: 16–32 blocks per call).

### Worker and scheduling

- A dedicated worker thread (or small pool) owns the `Embedder`; the service actor never runs inference.
- Job types and priority: **interactive queries** (high) and **background indexing/rebuild** (low). A bounded queue (e.g. 512 jobs) applies backpressure; the service tracks outstanding block work and emits progress.
- Every interactive query carries a request generation. When a newer query arrives or the UI cancels, superseded pending queries are dropped; an in-flight embedding may finish but its result is discarded.
- Background block work is batched by note/reconcile batch. Each completed batch returns `(block_id, content_hash, vector)` to the service actor, which commits only if the block still exists with the same `content_hash` (otherwise the result is dropped). This makes late/stale completion harmless.
- Results are normalized once before storage; retrieval assumes unit vectors and uses a dot product.

## 5. Block identity and reconciliation

When a note's content changes (in-app save or external change), old and new block lists are reconciled inside the same transaction that updates the note:

1. Compute `new_blocks = segment(new_text)` filtered to indexable blocks, each with `canonical_text` and `content_hash`. Load old blocks ordered by `ordinal`.
2. Compute a longest-common-subsequence alignment over the two sequences of `content_hash` values. Anchored pairs keep their `BlockId`; their ordinal and line range update.
3. For remaining unmatched blocks, pair equal `content_hash` values in occurrence order (handles moves/reorders within a note and duplicates deterministically). Those pairs also keep their `BlockId`.
4. Unmatched old blocks are deleted.
5. Unmatched new blocks receive fresh UUIDv7 `BlockId`s and are inserted as pending if their `content_hash` is not already in `embeddings`.
6. Rewrite ordinals and line ranges for the final sequence.

Consequences (intentional):

- Inserting/deleting lines preserves IDs of all untouched blocks.
- Reordering blocks preserves IDs (cheap, since embeddings are keyed by content hash anyway).
- Editing one block's text yields a new `BlockId` for that block; other blocks are untouched. Stale results pointing at the old ID resolve as changed/missing instead of silently highlighting the wrong text.
- Duplicate lines get distinct IDs and are matched in occurrence order, so every result has one unambiguous target.
- Grouping changes (`~`) split or merge blocks; the resulting blocks are new/destroyed accordingly.
- Reconciliation is deterministic for a given (old blocks, new text) input and must have golden tests covering insertion, deletion, reorder, duplicates, group toggling and comment transitions.

Note-level identity is handled alongside: in-app rename/move updates `notes.rel_path` only. In-app note creation inserts a new row. External reconcile compares recorded `source_hash` to disk; deleted+added paths with a unique identical whole-file hash adopt the old `NoteId` and update the path without re-embedding blocks.

## 6. Consistency, mutation and recovery protocol

### Service actor

The service is a single logical actor owning the SQLite connection, workspace state, in-memory search snapshot and job tracking. All logical mutations flow through one command queue (`Command` in, `CoreEvent` out). Heavy work (file hashing/scans, embedding) runs off-actor and reports back; the actor commits. This serializes mutations per workspace and makes conflict cases explicit.

### Saving a note

`save_note(note_id, content, expected_source_hash)`:

1. Actor validates the note still exists and its recorded `source_hash` equals `expected_source_hash`. If not, return `Conflict { disk_source_hash }`; the caller resolves by reloading or explicitly forcing with `force: true`. This prevents silent last-writer-wins clobbering of external edits.
2. Write the file atomically: create a temp file in the same directory (`.nomad-tmp-<random>`), write bytes, flush/`sync_all`, rename over the target. Clean up leftover temp files during reconcile/startup.
3. Compute `source_hash` (BLAKE3 of bytes) and reconcile blocks in one SQLite transaction: update `notes` (`source_hash`, `size_bytes`, `mtime_ns`, `indexed_at`), apply block reconciliation, insert/delete rows, bump `generation`. Commit, swap in-memory snapshot.
4. Return `{ source_hash, blocks_meta, pending_count }` to the UI, then enqueue embedding jobs for pending blocks at low priority. When batches complete, commit embeddings, bump `generation`, swap snapshot, emit progress/ready events.
5. If step 2 or 3 fails, the file and index are left at their prior committed state (or repaired by startup reconciliation); errors are typed and surfaced.

Note metadata block rows are usable by the UI for navigation immediately; search only sees blocks whose embeddings are committed. Pending blocks are visible in the status bar count.

### Other mutations

All follow the same "path operations + index reconciliation" pattern under the actor, with intent recorded in the DB before filesystem changes when a two-step operation is unavoidable:

| Operation | Behavior |
| --- | --- |
| Create note | Validate name (no separators, no hidden temp names, collision check), create empty file, insert note row (hash of empty file). No blocks. |
| Create folder | Validate name, create directory. No index rows. |
| Rename note | Validate destination; rename file; update `notes.rel_path` in same operation; blocks and embeddings untouched. |
| Rename folder | Resolve all descendant notes first; update `rel_path` prefixes in a transaction after successful directory rename; if rename fails, roll back index update. |
| Delete note | Delete index rows in transaction and unlink file; if unlink fails, roll back (or mark and reconcile). |
| Delete folder | Resolve descendants; remove file tree; delete index rows. Reconcile cleans up any remainder. |
| Rebuild index | Start a rebuild job: clear derived tables in a transaction (keep workspace row/settings), scan all files, reconcile, enqueue embeddings; progress events; cancellable between batches. Old data stays queryable until the rebuild commit? For v1 simplicity: clear then rebuild with visible "rebuilding" state; queries return no results while rebuilding. |

A mutation log/outbox table is not needed for v1 because observable state is files plus a rebuildable index: any crash is resolved by startup reconciliation, and the full rebuild command is always the ground-truth fallback.

### Startup, reconcile and external changes

1. Open settings; if a workspace is configured, open its index, verify `meta` (rebuild if incompatible), load the snapshot, and show the window.
2. Run a workspace scan on a blocking thread: walk the notes tree (`.txt`/`.md` only, skip hidden entries, skip `.nomad-tmp-*`, skip the app's own index location—which is outside the folder anyway). For each file compute `source_hash`; compare with `notes` rows to classify added/modified/deleted/moved.
3. Apply the scan as a reconcile batch through the actor: modified notes run the full save-style reconcile transaction (without rewriting the file); added/deleted handled as above; adopt unique content-hash renames. Unchanged notes are no-ops.
4. Watch the workspace with the `notify` crate; debounce events (~300 ms), coalesce paths, ignore our own writes by comparing the new `source_hash` with the recorded one, and feed the same reconcile path. Emit `NoteChanged { note_id, rel_path, external }` and `IndexStateChanged`.
5. Re-scan on app focus as a cheap safety net for missed watcher events (low priority, skips writing).

### Crash-point guarantees

- Crash before rename: old file intact; temp file cleaned next scan.
- Crash after file rename, before index transaction: next startup sees `source_hash` mismatch and reconciles; note text is safe.
- Crash during embedding: blocks remain pending; next startup queries pending hashes and resumes.
- Crash during rebuild: `meta.state = rebuilding` marker (or empty generation) makes the next open restart the rebuild; queries return empty while rebuilding.
- Search reads an immutable in-memory snapshot swapped only after commit, so queries never observe partial transactions.

## 7. Retrieval

### Index snapshot

On open and after every committed change, the actor builds/updates an immutable snapshot:

```text
Snapshot {
  generation: u64,
  dim: 384,
  vectors: flat Vec<f32> (len = n * 384),  // contiguous for SIMD auto-vectorization
  entries: Vec<Entry>,                      // block_id, note_id, rel_path, text,
                                            // content_hash, start_line, end_line, mtime_ns
  row_of_block: HashMap<BlockId, usize>,
}
```

Rebuilds happen off the hot path (after commits) and are cheap at personal-note scale. Queries take an `Arc<Snapshot>` for a consistent read.

### Query pipeline

`search(query: SearchRequest) -> SearchResponse`:

```rust
pub struct SearchRequest {
    pub text: String,              // typed query or selected block text (supplied by UI)
    pub mode: SearchMode,          // Global | Inline
    pub threshold: Option<f32>,    // explicit; defaults chosen below
    pub limit: usize,              // default 100
    pub exclude_note_id: Option<NoteId>,
    pub exclude_block_id: Option<BlockId>,
    pub exclude_exact_text: bool,
    pub sort: Sort,                // SimilarityDesc | SimilarityAsc | RecencyDesc | RecencyAsc
    pub generation: u64,           // echoed for stale-response rejection
}
```

Steps:

1. Validate request; require non-empty trimmed text.
2. Embed `text` through the embedding worker at high priority; cancellation/generation drops superseded requests.
3. Score every snapshot entry with a committed vector: `score = dot(query_vec, block_vec)` (values are cosine similarity because vectors are normalized). Score scan is parallelized across CPU cores; at 100k × 384d it is expected in the low-tens of milliseconds or better on Apple Silicon.
4. Apply exclusion filters **before** threshold/limit: skip `exclude_note_id`, `exclude_block_id`, and exact canonical text equality when requested. This fixes the current post-filter-after-top-1000 starvation bug.
5. Keep blocks at `score >= threshold`; sort by requested order (recency uses `notes.mtime_ns`, a real timestamp); truncate to `limit`.
6. Return view models only: `{ block_id, note_id, rel_path, text, start_line, end_line, content_hash, score, mtime_ns, generation }`. Never return vectors.

Sub-1000 limits (search result UI rarely needs more than 100–200); return `total_above_threshold` as a separate count if the UI wants to show "showing 100 of N".

### Thresholds

Keep the current product defaults as explicit inputs until the IMP-10 baseline exists: **inline 0.80** (user-adjustable 0.50–0.95), **global 0.70**. Both are sent explicitly from the UI and the effective threshold is displayed in each surface (fixing the hidden global default). The baseline may later change or unify them via evidence, not by guessing.

### Result resolution

`resolve_block({ note_id, block_id, content_hash })`:

1. Ensure the note is current (if the file's hash differs from the index, reconcile it first).
2. If the block still exists with the same `content_hash`, return `Found { note_id, rel_path, block_id, start_line, end_line, content_hash }`.
3. If the note exists but the block is gone or its hash changed, return `Changed { note_id, rel_path, approximate_line: old start_line }`.
4. If the note is gone, return `Missing`.
5. The UI opens the note (flushing any pending save for the current note first), selects/highlights the returned line range on `Found`, and shows an explicit notice on `Changed`/`Missing`. No exception paths; no text equality search.

### Lexical fallback

Reserved, not implemented in v1. `blocks` and FTS5 live in the same SQLite file, so adding an FTS5 table later is a schema migration. Add it only if IMP-10 shows exact-term failures.

## 8. Files, settings and status

- Settings in app data: `config.json` containing at least `{ "workspace_root": "..." }`; recent paths optional. Written atomically.
- Model resources: read-only app bundle directory; checksum manifest shipped alongside.
- Index files: `<app-data>/indexes/<workspace-key>.sqlite` (+ WAL sidecars). Deleting an index file is safe; the next open rebuilds.
- Status model exposed to UI: `{ workspace_root, index_state: Empty | Ready | Rebuilding { done, total } | Stale(String) | Error(String), pending_blocks: usize, model_state: Missing | Loading | Ready | Error(String), generation }`.
- Errors are typed enums mapped to user-facing messages: `Io`, `Conflict`, `Validation`, `Model`, `IndexCorrupt`, `IncompatibleVersion`, `Cancelled`, `Internal`. No panics across the command boundary.

## 9. Command and event contract

Tauri commands are thin wrappers over the core service. All commands are async from the frontend's perspective and return typed results/errors.

**Commands**

| Command | Request → Response |
| --- | --- |
| `get_workspace` | → workspace info or `None` |
| `select_workspace` | `{ path }` → opens/creates index, starts reconcile, returns workspace info |
| `list_tree` | → folder tree (dirs first, `.txt`/`.md`, same date/filename title rules) |
| `read_note` | `{ note_id }` → `{ content, source_hash, mtime_ns }` (or by rel_path when opening by path) |
| `save_note` | `{ note_id, content, expected_source_hash, force? }` → `{ source_hash, blocks, pending_count, generation }` or `Conflict` |
| `create_note` / `create_folder` | `{ parent_rel_dir?, name? }` → new note/folder (date-named default for notes) |
| `rename_note` / `rename_folder` | `{ id, new_name }` → updated metadata |
| `delete_note` / `delete_folder` | `{ id }` → status |
| `segment_text` | `{ text }` → `Vec<{ ordinal, start_line, end_line, kind, is_comment, text }>` (pure, no I/O) |
| `search` | `SearchRequest` → `SearchResponse` |
| `resolve_block` | `{ note_id, block_id, content_hash }` → `Found | Changed | Missing` |
| `rebuild_index` | → starts job; progress via events; returns job id |
| `cancel_job` | `{ job_id }` → bool |
| `get_status` | → status model |

**Events** (delivered with Tauri `Channel`, ordered by the core):

- `IndexStateChanged(status)`
- `IndexProgress { job_id, done, total, phase }`
- `NoteChanged { note_id, rel_path, reason: External | Reconciled }`
- `TreeChanged` (debounced; UI refetches `list_tree`)
- `EmbeddingProgress { done, total, pending_blocks }`

Payloads are small view models. Vectors, block tables, file bytes and model data never cross IPC. Use `ipc::Response`/custom protocol only if binary transfer ever becomes necessary (e.g., future PDF import); plain `Vec<u8>` over `invoke` is forbidden because it arrives as a JSON number array.

---

# UI construction

## 10. Shell and frontend

- **Tauri 2** app, one window, macOS-first. System WKWebView renders the UI. The minimal macOS 26.6.2 arm64 release probe bundles to 11.0 MiB before model assets; remeasure the production shell and UI before setting a final size budget. The selected quantized ONNX model is 32.4 MiB.
- **Svelte + Vite + Tailwind**: keep the existing Svelte components, styling approach and retro single-window layout. SvelteKit routing is dropped (no URLs, no navigation): the app has one shell with local view state. Whether to upgrade Svelte 4 → 5 is a mechanical decision at implementation time; do not mix it with the architecture rewrite unless it is cheap.
- Only Tauri plugin needed initially is the dialog plugin for the folder picker (and optionally single-instance). No fs/http/sql/shell plugins in the frontend. All privileged operations go through core commands.
- The frontend never computes embeddings, segmentation, search filtering, scoring or sorting. It displays returned view models and sends commands.

### Screen layout (same as today)

- **Sidebar:** recursive folder tree, dirs before files, date-name parsing and sort order preserved from current behavior; refresh on `TreeChanged`; new note/folder, rename, delete actions call commands and surface errors.
- **Editor pane:** plain-text CodeMirror editor for the open note; title/breadcrumb; save status.
- **Results panel:** inline related results for the focused block (`#`), with threshold slider, exclude-same-note toggle, sort select, score histogram and result rows. Only visible when invoked.
- **Global search modal:** `⌘K` overlay with query input, effective threshold display/adjustment, result list, keyboard navigation.
- **Status bar:** save state (`saved` / `saving` / `error`), index state (`indexing n/m`, `rebuilding`, `stale/error` with retry), pending block count, model error.
- **Settings / help / about:** small dialogs, not routes: choose workspace, rebuild index (with progress and cancel), version/license info.

## 11. Editor and block decorations

- Use **CodeMirror 6** with a single `EditorView`; plain text (`plaintext`), line wrapping, no language extension required. Optional light decoration extension can dim `//` lines and `~` markers later without becoming a rendered layer.
- State in the UI: `open_note_id`, `source_hash` of last loaded/saved content, `dirty` flag, last flush state. The editor's doc is the single text buffer.
- **Autosave:** trailing debounce 500 ms after the last change; one save in flight per note; if content changes during a save, queue the latest and send once the in-flight save resolves. Flush immediately on blur, note switch, window close and app quit. On save error, keep dirty state, show error, retry with backoff; never wedge the loop.
- **Unknown external changes / conflicts:** if a save returns `Conflict`, do not overwrite. Show a banner: "File changed on disk" with **Reload from disk** (discards local edits after confirmation) and **Overwrite** (retry with `force: true`). On `NoteChanged { reason: External }` for a clean open note, reload silently; for a dirty note, show the same banner.
- **Block segmentation for the UI:** call `segment_text(current_editor_text)` through the core (debounced or on demand when hover/selection changes) to get line ranges. Never port `splitFunction.js` into the frontend.
- **`#` affordance:** shown beside the block containing the primary selection (or hovered block) as a small line gutter/line-start widget. Clicking it calls `search` with that block's `canonical_text`, `mode: Inline`, `exclude_note_id: current note`, `exclude_block_id: current block if indexed`, `exclude_exact_text: true`, and the panel's current options. Comments and `~` delimiter lines show no affordance.
- **Result highlight:** on `resolve_block` → `Found`, apply a CodeMirror line decoration over `start_line..=end_line` (background highlight) and `EditorView.scrollIntoView` for the first line; optionally add a mark decoration for matching text. The highlight is UI state keyed by `BlockId`; any edit to the highlighted range clears it. `Changed`/`Missing` shows a dismissible status notice and leaves the editor at the note's top or `approximate_line` with no block highlight.
- The current transparent `contenteditable` overlay, the rendered block copy and DOM-id highlighting are deleted. The old `src/lib/splitFunction.js` and `src/lib/index.js` logic moves to `nomad-core::domain`.

## 12. Inline and global search UX

- **Inline panel:** trigger via `#`; resets options to defaults (0.80, exclude-same-note on, sort similarity desc) per session as today; changing options re-runs the query with the same block text (core handles embedding; no renderer recomputation), and the effective threshold is always visible.
- **Global modal:** `⌘K` opens; input is debounced ~150 ms; each change increments a request generation and supersedes previous requests; responses with an older generation are ignored by the UI (and dropped in the core). Default threshold 0.70 is visible next to the input and adjustable; results show file name, snippet, similarity score and edit time. Empty/irrelevant results show a plain "no blocks above similarity 0.70" explanation.
- Present scores as **similarity**, not confidence; keep the percentage display but label it clearly (e.g., "83% similarity"). The histogram remains an inline-panel aid but must handle zero results (no division by zero).
- Result click always goes through `resolve_block`; the UI never constructs a link from text. Opening a result from another note switches the editor to that note first (flushing any pending save on the current note), then applies the highlight.
- Stale-response safety: every `search` response carries the request generation; UI keeps only the latest. Superseded query embedding jobs are cancelled at the worker when possible.

## 13. UI state boundaries

| Lives in UI | Lives in core |
| --- | --- |
| Open note id, editor buffer text, cursor/selection | Note/block IDs, segmentation, hashes |
| Panel visibility, threshold/sort/exclude controls | Filtering, thresholding, scoring, sorting, limiting |
| Highlight decoration, search modal input | Query embedding, vector scan |
| Save state presentation, conflict banner | Atomic writes, conflict detection, transactions, reconciliation |
| Tree expansion state, status text rendering | Folder listing rules, watcher, index lifecycle, progress |
| Request generation tracking | Embedding queue priority, cancellation, batching |

## 14. What is removed or deferred

- Remove: Electron/SvelteKit routes, `contenteditable` overlay and rendered block layer, Orama and `.dbfile.msp` handling, Transformers.js runtime, renderer-side block splitting/diff/filter/sort, URL-encoded note links, tag extraction/storage, PDF parsing, standalone JS import/query scripts and OpenAI code paths.
- Deferred until measured: lexical/hybrid search (FTS5), ANN index, reranking, chunking changes, note-level aggregation/diversity, mobile/Windows/Linux packaging (design keeps Tauri cross-platform possible but only macOS is targeted now).

---

# Delivery and verification

## 15. Suggested build order

Aligned with [Rust migration implications § Suggested migration order](rust-migration-implications.md#suggested-migration-order):

1. **Core domain and tests:** IDs, segmentation, canonical text, reconciliation, SQLite schema/transactions, service actor — all headless with a temp folder and `nomad-cli`.
2. **Lifecycle hardening:** atomic writes, conflicts, external reconcile/watcher, rebuild, crash-point tests, events/status.
3. **Bundled embedding spike and worker:** `fastembed-rs` user-defined `gte-small` from resources, parity vs current app (cosine ≥ 0.999 on a block corpus), offline clean-install test, latency/memory measurements.
4. **Retrieval:** snapshot, exact scan, filters/limits, resolution statuses, baseline harness (IMP-10) for thresholds.
5. **Tauri shell:** commands/channels, Svelte shell port, CodeMirror editor with decorations and highlighting, autosave/conflict UX, inline panel, `⌘K` modal, status bar.
6. **Test run:** fresh install offline, edit/close/reopen, external edit, rename/move/delete folder, crash/restart, rebuild, exact-term and known-related queries; compare against baseline.

## 16. Acceptance gates for this implementation

- **Moat gate:** with networking disabled and no model cache, install → choose folder → edit → close/reopen → external edit → rebuild → inline search → global search → result navigation all work. No runtime code path can download model files.
- **Data gate:** for every mutation and injected crash point, reopening yields notes identical to disk and an index whose blocks match `segment(file)`; renaming a note never re-embeds; incremental indexing converges to the same index as a full rebuild; duplicates and `~` grouping behave per the reconciliation tests.
- **Latency gate:** on a representative corpus, measure (a) query embedding p95, (b) exact scan p95 at 10k/50k/100k blocks, (c) UI responsiveness during full rebuild (typing/search remains usable and cancellable), (d) cold start to usable window. Set numeric budgets from the first measurements before optimizing anything.
- **Parity gate:** bundled model produces vectors matching the old app within agreed tolerance, and entity/block search behavior is no worse than the agreed baseline; thresholds remain explicit until re-baselined.
- **Simplicity gate:** one process (Tauri app), one embedded SQLite derived file per workspace in app data, no daemon/server/account/network, notes folder untouched except user note files, deleting app data rebuilds everything from notes.
- **UI correctness gate:** search never blocks typing; stale responses never replace newer results; clicking a stale/changed result produces an explicit message and never throws; save conflicts never silently overwrite; highlight always matches the block returned by `resolve_block`.

## 17. Resolved open decisions

This page resolves the open decisions in [Rust migration implications § Open decisions](rust-migration-implications.md#open-decisions):

1. **Shell:** Tauri 2 + Svelte + CodeMirror 6 (GPUI remains a future option because the core is shell-agnostic).
2. **Storage/FTS:** SQLite (`rusqlite` bundled) in app data; vectors in SQLite + memory snapshot; FTS5 reserved but not enabled.
3. **Exact vs ANN:** exact scan; ANN only after measurements show failure.
4. **Block identity / stale results:** content-hash LCS reconciliation with deterministic occurrence pairing; fresh ID on edited text; `resolve_block` returns `Found | Changed | Missing`.
5. **Syntax:** `//`, `~`, `\n` semantics preserved exactly for backward compatibility; comment exclusion unified across all paths.
6. **Tags:** dropped in v1; not stored.
7. **Beta coexistence:** new index lives in app data, so it never collides with the old `.dbfile.msp`; notes remain plain files. Do not run old and new apps' indexing on the same folder simultaneously during beta; the new app touches only its own derived data.

## Related nodes

- [Product moat and invariants](product-moat.md)
- [Technical summary](technical-summary.md)
- [Current state overview](current-state/overview.md)
- [Improvement backlog](improvement-backlog.md)
- [Rust migration implications](rust-migration-implications.md)
