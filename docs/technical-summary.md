---
title: Technical summary
type: architecture
status: current
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Technical summary

**Current:** a small Electron application with a SvelteKit renderer and nearly all privileged behavior in the Electron main process. Notes are plain files, the vector database is an in-process Orama instance persisted as a binary snapshot, and embeddings come from a local Transformers.js pipeline. There is no server process.

## Runtime topology

```mermaid
flowchart LR
  subgraph Renderer["Renderer process — SvelteKit"]
    UI[Sidebar / note editor / search UI]
    STATE[Svelte stores and component state]
    UI --> STATE
  end

  subgraph Main["Electron main process"]
    IPC[ipcMain handlers]
    DB[appDB.cjs<br/>Orama instance + snapshot persistence]
    EMB[appEmbeddings.cjs<br/>Transformers.js gte-small]
    FS[Node fs / dialogs / shell]
    SET[settings.cjs<br/>userData dotfiles]
    IPC --> DB
    DB --> EMB
    IPC --> FS
    IPC --> SET
  end

  N[Notes folder<br/>.txt / .md + .dbfile.msp]
  PRE[preload.js<br/>contextBridge API]
  STATE --> PRE --> IPC
  FS <--> N
  DB <--> N
```

- **Main process:** `main.cjs` creates the window, registers IPC handlers and loads `appDB.cjs`. `appDB.cjs` owns the single mutable Orama database, file indexing rules and embedding calls. `settings.cjs` reads/writes paths under Electron `userData`. `appEmbeddings.cjs` owns the model pipeline configuration.
- **Preload:** `preload.js` exposes `window.electronAPI` with explicit async methods that invoke IPC channels (`preload.js:1-31`). The renderer does not import Node modules directly.
- **Renderer:** Svelte 4 + SvelteKit with static adapter, Tailwind styling. Routes include `/` (folder/note shell), `/note`, `/appsettings`, `/help`, `/about`, `/pagenotfound`. Notes are addressed through the URL hash; search adds a query parameter carrying block text.
- **Packaging:** Electron Forge with Vite/SvelteKit. Production loads `build/index.html` through a `file://` URL; development loads Vite on port 5173 (`main.cjs:38-44`). macOS packaging is the documented target.

The split is directionally clean — privileged APIs are in main and exposed through preload — but domain rules are not confined there: note splitting also exists in the renderer (`src/lib/splitFunction.js`), result filtering/sorting happens in renderer components, and index continuation decisions are spread across IPC handlers.

## Source map

| Area | Primary files | Responsibility |
| --- | --- | --- |
| Desktop lifecycle and privileged operations | `main.cjs` | Window creation, IPC registration, filesystem CRUD, directory reindex, note-query bridge. |
| Preload bridge | `preload.js` | Named methods for renderer-to-main calls. |
| Index, segmentation application, embeddings orchestration | `appDB.cjs` | Orama schema/restore, chunk insertion, diff-based reindex, directory scan, vector query, persistence. |
| Embedding runtime | `appEmbeddings.cjs` | `Supabase/gte-small` feature extraction with mean pooling and normalization. |
| Persisted settings | `settings.cjs` | Notes directory path and last-fetched timestamp files in Electron user data. |
| Block splitting | `src/lib/splitFunction.js` | Line/group delimiter rules shared by overlay and index paths. |
| Diffing | `src/lib/index.js` | Set-based old/new block comparison and `//` filtering for live edits. |
| App shell and sidebar | `src/routes/+layout.svelte`, `FolderEntry.svelte` | Redirect when unconfigured, recursive folder tree, refresh, keyboard shortcuts. |
| Note editor | `src/routes/note/+page.svelte`, `src/Overlay.svelte` | Load note, overlay blocks, autosave loop, inline search, result highlight. |
| Search UI | `SearchModal.svelte`, `SearchFilters.svelte`, `SearchResultDisplay.svelte`, `Histogram.svelte` | Global query input, inline controls, result rows, score display. |
| Settings | `src/routes/appsettings/+page.svelte` | Change folder, run directory reindex, clear index, export path. |
| Standalone CLI / experiments | `db.mjs`, `embedding.mjs`, `query.mjs`, `importFromDirectory.mjs`, `parsePDF.mjs`, `exegesis_script.mjs`, `test.sh` | Separate import/query workflow, not used by the Electron app. |

## Data model

The durable domain state is the filesystem. The index is a flat collection of block documents with no note table, block table, history, or relationship table.

| Entity | Identity today | Fields | Persistence |
| --- | --- | --- | --- |
| Notes folder | Absolute path in `.noteDir.txt` | Path | Dotfile in Electron user data. |
| Note | Absolute path; used as `parent` in every block | File contents, file times from filesystem | `.txt`/`.md` file. |
| Block | Orama-generated per-insert ID; no stable ID across edits | Trimmed text, vector, parent path, tags, intended edit time | Row inside `.dbfile.msp` snapshot. |
| Index metadata | None inside the index | Last directory scan timestamp outside the index | `.dbfile.msp` plus `.lastFetchedDate.txt` in user data. |
| Search result | Not stored | Score + copy of block document | Ephemeral renderer state. |

The important omissions are **block identity**, **source revision/hash**, **embedding/model version**, and **index schema version**. The data model itself is the root cause of several issues listed in the backlog.

## Main flows

### Startup and folder selection

`app.on("ready")` → `createWindow()` → `initDB()` reads the configured notes folder → restore Orama from `<notesDir>/.dbfile.msp` or create a blank database → renderer loads → layout reads the notes path, refreshes the tree, or redirects to `/help`. No filesystem-to-index reconciliation occurs.

### Edit → save → index

```mermaid
sequenceDiagram
  participant R as Note renderer
  participant M as Electron main
  participant F as Notes filesystem
  participant D as Orama DB
  participant E as Embedding pipeline
  R->>R: every 500 ms, diff lastFlushed vs contents
  par Write file
    R->>M: write-file(path, full contents)
    M->>F: writeFile (non-atomic, full replace)
  and Update index
    R->>M: reindex-file(path, deleted, created)
    M->>D: search parent path
    M->>D: remove rows whose content is in deleted
    M->>E: embed each created block
    E-->>M: normalized 384-d vector
    M->>D: insert new documents
    M->>F: persist entire DB binary
    M->>F: write lastFetched timestamp
  end
  R->>R: lastFlushed = captured contents
```

The two branches are not a transaction. Their only synchronization is waiting for both promises before allowing the next autosave tick.

### Inline related-content search

`#` click → embed clicked block → Orama `searchVector` (threshold, up to 1000) → renderer drops exact-same text and optionally same note → renderer sorts → sidebar columns, score histogram and links render.

### Global search

`⌘K` → each keystroke embeds the field → default threshold 0.7, up to 1000 hits → results render immediately. No debounce, cancellation or stale-response check exists.

### Result navigation

Result click → URL with content in `search` and absolute path in hash → target note reads file → split and trim blocks → first string equality wins → range selection, highlight and scroll. Failures on stale/missing/duplicate content are described in [Note management](current-state/note-management.md#opening-a-search-result).

### External files and reindex

Settings “reindex notes” → recursively list `.txt`/`.md` → select files with `mtime` newer than global last-fetched time → for up to five files at once, replace all rows for each file → persist once → advance timestamp unconditionally. There is no file watcher and no startup reconciliation.

## Intended vs actual invariants

| Intended invariant | Actual status |
| --- | --- |
| Every indexed block exists in its source file with the same text. | Not guaranteed: non-atomic save/index, failures after delete, external edits without reindex. |
| Every non-comment, non-empty block in a note is indexed (directly or as a group). | Not guaranteed: embedding failures are swallowed; full reindex includes `//` while live diff excludes it. |
| Deleting/renaming a note is reflected after restart. | Not guaranteed: index mutations for these operations are not persisted. |
| One block has one stable identity across edits and moves. | Not implemented: rows are matched by parent + content; renames re-embed and rewrite. |
| Thresholds and ranking mean the same thing in all search surfaces. | Not implemented: inline defaults to 0.80, global to 0.70; global has no threshold UI. |
| Date sorting uses the indexed edit time. | Not implemented reliably: schema says `editDate`, inserts/sort use `editTime`. |
| App works offline from first launch. | Not guaranteed: model availability depends on a cache under the app path. |

## Architectural assessment

**Strengths**

- Minimal number of runtime components; no service to deploy or administer.
- Plain files preserve user ownership and make the app aligned with local-first/offline goals.
- Preload exposes a narrow named surface instead of raw Node APIs.
- Model and vector store are local, keeping sensitive note content on-device.
- The codebase is small enough that a well-tested Rust core can replace the main-process domain logic without reverse-engineering a large system.

**Structural weaknesses**

- Main-process globals (`db`, persistence functions, settings) have no explicit lifecycle or ownership.
- The application service is implicit across IPC handlers, renderer code and database functions; no single component enforces write ordering or invariants.
- Derived index state is treated as durable state rather than a versioned projection of files.
- Large CPU-bound work (embedding, full reindex) runs on the same main process that services IPC and window lifecycle.
- Schema, segmentation and query rules have duplicated or divergent definitions between live and full paths.
- No automated tests protect the data lifecycle or retrieval behavior. `test.sh` is a manual scratch script with destructive `rm` commands.

## Target boundaries for a Rust core

These are recommendations derived from the current design and the [product moat](product-moat.md):

1. **Core domain:** note/block identity, segmentation, diffing, metadata, error model.
2. **Notes repository:** atomic file writes, path operations, external-change observation, recovery.
3. **Index projection:** transactional updates and durable embedded storage; rebuildable from notes.
4. **Embedding worker:** bundled, offline model; single initialized runtime; bounded work and cancellation.
5. **Retrieval:** query embedding, exact or approximate vector search, filters, lexical fallback, ranking; defined independently of any UI.
6. **Desktop shell:** window, IPC/commands, rendering and user feedback only. Shell choice is replaceable.

The detailed mapping and migration order are in [Rust migration implications](rust-migration-implications.md).

## Related nodes

- [Current state overview](current-state/overview.md)
- [Note management](current-state/note-management.md)
- [Indexing and embeddings](current-state/indexing-and-embeddings.md)
- [Similarity search](current-state/similarity-search.md)
- [Improvement backlog](improvement-backlog.md)
- [Product moat and invariants](product-moat.md)
