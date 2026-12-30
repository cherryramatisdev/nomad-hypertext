---
title: Indexing and embeddings
type: feature
status: current
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Indexing and embeddings

**Current:** each note is split into text blocks. Each non-empty block is embedded locally with `Supabase/gte-small` into a normalized 384-dimensional vector and inserted as one Orama document. The index is persistent in memory and stored as a binary Orama snapshot beside the notes.

## Segmentation

`splitText` in `src/lib/splitFunction.js:4-33` is the single segmentation rule used by both the editor diff and the indexer:

- Input is split on `\n`. A normal line is one block.
- A line whose trimmed value is `~` toggles grouping. Lines between an opening and closing `~` are joined with `\n` and emitted as one block. The `~` lines themselves are emitted but skipped by `processSegment`.
- An unclosed grouping flushes its buffered lines as separate blocks.
- Empty blocks are ignored by `processSegment`; `~` blocks are also ignored there (`appDB.cjs:77-80`).

Consequences:

- “Paragraph” usually means “line”, not a blank-line-delimited paragraph. Long wrapped lines are one block; a list or dialogue is many tiny blocks unless the user adds `~` markers.
- There is no token-aware chunking, overlap, or context window around a block. A grouped block may exceed the embedding model’s effective input length and be truncated by the model.
- Comment handling differs by path: live diffs exclude **new** blocks starting with `//`, but `processSegment` does not, so full reindexing inserts them (`src/lib/index.js:10-14`, `appDB.cjs:77-105`).

## What gets stored

`initDB` declares this Orama schema (`appDB.cjs:58-68`):

| Field | Type | Actual value |
| --- | --- | --- |
| `parent` | string | Absolute path of the source note. This is the join key back to the file. |
| `tags` | string[] | Every `[[...]]` token in the block, brackets stripped. Extracted but never queried. |
| `embedding` | vector[384] | Normalized block embedding. |
| `content` | string | Trimmed block text. This is the only searchable text field. |
| `editDate` | number | Declared but not populated by inserts. |

Documents are inserted with `parent`, `tags`, `embedding`, `content`, and `editTime` (`appDB.cjs:93-100`). Orama generates document IDs. The `editDate`/`editTime` mismatch means the intended timestamp field does not match the schema; recency sorting in the UI reads `document.editTime` and is therefore unreliable ([Similarity search](similarity-search.md#sorting-and-display)). `clearDB` recreates the database with a schema that omits the date field altogether (`appDB.cjs:291-302`).

There is no persisted record of embedding model name, model revision, vector dimension, tokenizer settings, chunking version, file hash, or schema version. Changing any of those without rebuilding `.dbfile.msp` can produce incomparable vectors or restore failures.

## Embedding model

The runtime path is `appEmbeddings.cjs:9-23`:

- Library: `@xenova/transformers` (Transformers.js).
- Task/model: `feature-extraction`, `Supabase/gte-small`.
- Pooling: mean; normalization: true. Output is converted from a typed array to a plain array of length 384, matching `vector[384]`.
- Cache directory: `${app.getAppPath()}/.cache`, set on every call. In development this is near the repository; in a packaged application it may be inside a read-only or asar-backed app directory.
- The pipeline is created inside the call to `getHFEmbedding` rather than retained as a module singleton. Whether this is cheap depends on Transformers.js internal caching; at minimum it repeats import/pipeline resolution on every block or query.
- Code and inference run in Electron’s main process, because `appDB.cjs` is required by `main.cjs`. There is no worker thread, queue, batching API, or GPU/accelerator strategy.
- The CLI scripts duplicate this logic in `embedding.mjs` (using `./.cache`) and also retain unused OpenAI code paths; they are not part of the app flow.

Model downloads are a first-run concern. Search is local once the model files exist, but the README’s “does not need an internet connection” claim holds only after the model has been fetched and cached in a writable location.

## Mutation flows

All index operations run against one module-level Orama instance in the main process (`appDB.cjs:29`).

### Startup restore

`initDB()` restores `.dbfile.msp` if possible, otherwise creates a fresh database and persists it. It does not scan notes, validate paths, or reconcile rows with files. A corrupt/unreadable snapshot is replaced without migration or backup.

### Full-file indexing

`indexFile(filePath, contents)` (`appDB.cjs:178-195`):

1. Finds existing rows by exact `parent` using `searchDBExact`.
2. Calls `removeMultiple` for all of those IDs **without awaiting it**.
3. Splits text and calls `processSegment` for every block concurrently via `Promise.all`.
4. Each block is embedded sequentially within its own promise, then inserted. Embedding or insertion errors are caught and logged per block, so partial indexing still resolves successfully.
5. `indexFile` itself does not persist. Its caller does.

`searchDBExact` is implemented as a full-text Orama search on `parent` with `exact: true` and `limit: 9999`, followed by JavaScript equality filtering (`appDB.cjs:260-277`). It is not an index lookup by path. If tokenization or the limit prevents a row from being returned, that row is invisible to later cleanup.

### Incremental file update

`reindexFile(filePath, deletedContent, newContent)` (`appDB.cjs:147-174`):

1. Fetch all current rows for `parent`.
2. Delete rows whose trimmed `content` is in `deletedContent` via awaited `removeMultiple`.
3. Embed and insert every block in `newContent` concurrently.
4. Persist the whole database binary and update the global last-fetched timestamp.

This is the path used by autosave. Matching by block text means edits are delete+insert by value, not update by ID. If an insertion fails after deletions succeed, the previous content is gone from the index. Persistence is unconditional even when zero rows change.

### Directory reindex

“Reindex notes” calls `indexDirectory(directory)` (`appDB.cjs:214-258`):

- Recursively lists all files, keeps `.txt`/`.md`, and selects files whose `mtime` is newer than the timestamp in `LAST_FETCHED_DATE_FILE`. On a missing/invalid timestamp it starts from the epoch.
- Processes up to five files concurrently (`pLimit(5)`). Within each file, blocks are embedded concurrently.
- Persists once at the end, then writes the current time as the last-fetched value even if some file operations failed.
- Does not process files with older or preserved timestamps (for example, copied archives), and can miss a file modified during a long run if its new `mtime` is still older than the completion timestamp.
- The same global timestamp is also advanced by every autosave (`appDB.cjs:173`), coupling live edits to the external-import heuristic.

### Rename, delete, clear

| Operation | Implementation | Persisted? | Failure/identity issue |
| --- | --- | --- | --- |
| Delete note | `deleteIndicesForFile` → `removeMultiple` | No | Rows can reappear after restart until a later persist. |
| Rename note | `renameIndicesForFile` → re-embed every row, `updateMultiple` | No | Unnecessary embedding; partial vector generation can lose updates; path changed without persistent record. |
| Rename/delete folder | Called for descendant files by main process | No | Calls not awaited consistently; filesystem may change before index finishes. |
| Clear index | Recreate empty DB, persist, reset timestamp to epoch | Yes | No confirmation before clearing in the UI. |

`updateMultiple` is used with old IDs and new documents, preserving IDs in memory. None of these operations emits a persist call.

## Persistence and concurrency model

- Orama is an in-memory database. `persistToFile(db, "binary", dbPath)` serializes the whole database to `<notesDir>/.dbfile.msp` (`appDB.cjs:45-49`, `appDB.cjs:172`, `appDB.cjs:252`).
- Persistence replaces a whole snapshot; it is not a transaction log and is not coordinated with file writes.
- Multiple operations can overlap: autosave ticks, manual reindex, rename/delete, folder switching and query embedding all share the main process and module-level `db`. There is no mutex, operation queue, generation counter, or serialization around persistence. A renderer-side guard prevents overlapping autosave ticks in one note, but not other IPC calls.
- `indexFile`’s unawaited removal can race with its inserts and with the caller’s persistence. An older removal may not be reflected in a snapshot written just after the inserts.
- Closing the app does not attempt a final flush; persistence depends on whichever operation last called it.

## Cost model

- Embedding is CPU-bound and runs once per block at index time and once per query (including every keystroke in global search).
- File-level concurrency is capped at five, but each file launches all of its block embeddings at once, so a long note can saturate the worker pool and memory.
- Renaming a file recomputes every block embedding; renaming a folder recomputes all descendants.
- Reindexing a large import blocks/degrades the main process; the settings page warns that the app may be unresponsive (`src/routes/appsettings/+page.svelte:81-105`).
- Nothing tracks workspace size, row counts, embedding latency, failures, or stale rows as metrics.

## Rust implications

- Model the index as a versioned projection: store embedding model ID/revision, dimension, chunker version and schema version. Refuse to query or silently replace an incompatible index.
- Define one serialized write coordinator per notes folder. It should own file mutation, block diffing, vector upsert/delete, and snapshot/transaction commit, instead of letting IPC handlers touch the DB directly.
- Persist by stable block ID, not by matching content or by a full-text search for `parent`. Prefer transactionally durable storage and incremental updates over whole-file binary snapshots.
- Make block extraction deterministic and shared by indexing, diffing and highlighting. Honor comment and grouping rules identically in every path.
- Treat embedding as an async worker service with a single loaded model, bounded batching, cancellation and explicit error results. Keep the UI and IPC event loop responsive.
- Record an update intent or source revision so startup can detect and repair divergence. Reindexing must be idempotent and failure must be observable.
- Never advance a global timestamp on partial failure, and do not use timestamps as the sole source of truth for what is indexed.

## Related nodes

- [Note management](note-management.md)
- [Similarity search](similarity-search.md)
- [Technical summary](../technical-summary.md)
- [Improvement backlog](../improvement-backlog.md)
