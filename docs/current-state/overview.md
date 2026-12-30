---
title: Current state overview
type: node
status: current
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Current state overview

**Current:** Nomad Hypertext is a local-first macOS desktop writing application. A user writes plain-text notes in a selected folder and explores semantic relationships between blocks through local embeddings and vector search. There are no accounts, tags-as-navigation, manual backlinks, sync, or server component.

Upstream framing: the README describes it as “a writing app built around semantic search” where notes are indexed into a local vector database and clicking a paragraph reveals related content (`README.md:7-25`).

**Binding direction:** the product moat is **local first, fully offline, simple software**. The overview records where the current implementation falls short of that direction; [Product moat and invariants](../product-moat.md) defines the non-negotiable rules and decision test.

## Capability map

| Capability | Status | Details |
| --- | --- | --- |
| Choose a notes folder | Implemented | The folder path is saved in Electron user data. A separate index is created per notes folder. See [Note management](note-management.md#folder-selection-and-boot). |
| Browse a folder tree | Implemented | Directories and `.txt`/`.md` files are read from disk and shown in a recursive sidebar. |
| Create, rename, delete notes and folders | Implemented with index consistency gaps | Operations are filesystem-first in intent, but index updates happen in memory, are not always persisted, and are not atomic with the filesystem change. See [Note management](note-management.md#mutation-flows). |
| Edit notes | Implemented | A transparent `contenteditable` editor overlays a rendered block view. Autosave runs on a 500 ms interval. |
| Index existing notes | Implemented, manual | “Reindex notes” in settings walks modified `.txt`/`.md` files. Choosing a folder does not automatically index its existing files. |
| Generate embeddings | Implemented | `Supabase/gte-small` via `@xenova/transformers`, mean-pooled, normalized, 384 dimensions. See [Indexing and embeddings](indexing-and-embeddings.md). |
| Block-level semantic links | Implemented | The `#` control beside a block searches for similar indexed blocks. See [Similarity search](similarity-search.md#entry-points). |
| Global semantic search | Implemented | `⌘K` embeds the query and shows matching blocks from all indexed notes. |
| Filter and sort results | Implemented | Similarity threshold, exclude-same-note, and sort by similarity or edit time. Recency sorting is unreliable because of a schema/field-name mismatch. |
| Follow a result | Implemented, fragile | A result opens `note?search=<block text>#<file path>`; the target note finds the block by matching its trimmed text. There is no durable block ID. |
| Offline use | Intended, not guaranteed on first run | Runtime search is local, but the model must already be available in the cache. The cache location is inside the application path. |
| Tags | Partial / unused | `[[tag]]` text is extracted from each block and stored, but no UI or query path uses tags. |
| Ignore blocks with `//` | Partial / inconsistent | Live edits omit `//` blocks when diffing, but a full reindex does not. |
| Group blocks with `~` | Implemented | Paired `~` lines combine their contents into one indexed block. Unclosed groups are split into individual lines. |
| Automated tests | Not implemented | There is no test suite. `test.sh` is a manual script that deletes local index/cache files and runs the standalone CLI import/query scripts. |

## Main feature loops

### 1. Notes are edited on disk

The renderer displays the folder tree and a note editor. On an interval it compares the current text with the last flushed text, computes changed blocks, writes the file, and calls the main process to update the index. Details: [Note management](note-management.md#editing-and-autosave).

### 2. Blocks become vectors

The indexer splits note text, computes an embedding for each non-empty block, and inserts a document with `parent`, `tags`, `embedding`, `content`, and (intended) edit time. Details: [Indexing and embeddings](indexing-and-embeddings.md#segmentation).

### 3. Related blocks are retrieved

Inline or global text is embedded with the same model. Orama returns vector neighbors above a similarity threshold and a limit. The renderer filters, sorts and displays the hits. Details: [Similarity search](similarity-search.md#retrieval-pipeline).

## Important boundaries today

- **Desktop only in practice.** Electron Forge is configured with macOS `zip` packaging; although Linux/Windows makers are declared, the README says macOS only and path handling assumes `/` separators.
- **Source text only.** Only `.txt` and `.md` are listed and indexed. PDF parsing and directory import scripts exist, but are outside the app’s runtime flow.
- **One active notes folder at a time.** Switching folders changes the active path and calls `initDB`, which restores or creates the index at the new folder’s root.
- **In-memory vector database.** Orama holds the active index in Electron’s main process and writes it to disk as a binary snapshot. There is no external database service.
- **No background file watching.** External edits are picked up only when the user runs “reindex notes”; startup restores the index but does not reconcile it with disk.

## Related nodes

- [Product moat and invariants](../product-moat.md)
- [Note management](note-management.md)
- [Indexing and embeddings](indexing-and-embeddings.md)
- [Similarity search](similarity-search.md)
- [Technical summary](../technical-summary.md)
- [Improvement backlog](../improvement-backlog.md)
