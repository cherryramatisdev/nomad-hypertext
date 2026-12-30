---
title: Note management
type: feature
status: current
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Note management

**Current:** notes are ordinary files in a user-selected folder. The application adds a recursive sidebar, a text editor, autosave, and index maintenance around those files. There is no proprietary note format.

## Folder selection and boot

1. On startup, Electron’s main process reads the notes directory from `.noteDir.txt` in Electron user data and calls `initDB()` (`main.cjs:36`, `appDB.cjs:27-75`, `settings.cjs:4-6`).
2. If no notes directory is configured, `initDB()` returns without creating a database. The layout redirects to `/help`, where the user selects a folder (`src/routes/+layout.svelte:19-28`, `appDB.cjs:38-43`).
3. Selecting a folder stores its path and calls `initDB()` again (`main.cjs:212-215`). Each notes folder owns an index at `<notesDir>/.dbfile.msp`.
4. `initDB()` restores that binary snapshot if successful; on any restore error it creates a fresh Orama database and immediately persists it (`appDB.cjs:53-69`). Startup does **not** compare files against the index.

The notes-folder setting and the incremental-index timestamp are plain files in Electron user data, separate from the notes themselves (`settings.cjs:3-21`).

## Folder tree

- The renderer asks the main process to read the current folder and expanded subfolders via `read-dir` (`main.cjs:59-90`).
- Only non-hidden directories and files ending in `.txt` or `.md` are returned. Directories sort before files. Within each group, sort order is by “created time” ascending or descending (`descending` defaults to true in the sidebar).
- “Created time” is derived by parsing the filename as a date. If the whole name is not a date, the filesystem birth time is used. The displayed title is only the part before the first dot (`fileName.split(".")[0]`), even though the actual file name is preserved.
- All folder contents are fetched recursively when the sidebar refreshes, while only expanded nodes render their children (`src/routes/+layout.svelte:78-105`, `src/routes/FolderEntry.svelte:120-168`). An expanded folder’s children are stored on the in-memory tree, so the sidebar state is separate from disk.
- Notes are identified everywhere by their absolute filesystem path. The open note is encoded in the URL hash as `#/<path>` (without the leading slash in the hash).

## Editing and autosave

The note page overlays two layers in one scroll container (`src/routes/note/+page.svelte:208-229`):

- An `Overlay` renders each block as text with hover controls and highlight state (`src/Overlay.svelte:18-55`).
- A transparent `contenteditable="plaintext-only"` element binds `innerText` to `contents`; the user is effectively typing over the rendered copy.

A 500 ms interval performs the save cycle (`src/routes/note/+page.svelte:96-130`):

1. Capture `contents` at the start of the tick. Skip if there is no notes folder, the value is null, it equals the last flushed value, or a save is already running.
2. Compute `{ deleted, created }` with `diffParagraphs(lastFlushedContents || "", contentsAtStart)`.
3. Run `writeFile("/" + currentFilePath, contentsAtStart)` and `reindexFile("/" + currentFilePath, deleted, created)` **in parallel** with `Promise.all`.
4. Only after both resolve, set `lastFlushedContents` and release the in-flight guard.

Properties of this design:

- Writes are full-file replacements using `fs.promises.writeFile`, not atomic temp-file-and-rename writes (`main.cjs:97-99`).
- A save conflict is resolved as “last writer wins”. There is no file watcher, revision check, lock, or conflict UI.
- If the file write succeeds and the index call fails, the promise rejects, the in-flight guard is not reset in a `finally` block, and later autosaves can stop until the page is reloaded.
- If the renderer closes during a tick, the file and index may hold different revisions.
- The first loaded content is assigned directly to `lastFlushedContents`; existing notes are not indexed just by opening them (`src/routes/note/+page.svelte:182-199`).

### Block diff semantics

`splitText` defines the blocks and `diffParagraphs` compares them as **sets of raw strings** (`src/lib/splitFunction.js:4-33`, `src/lib/index.js:6-32`):

- Old blocks are deduplicated. New blocks are deduplicated and new blocks starting with `//` are removed.
- `deleted` = old blocks absent from the new set, trimmed. `created` = new blocks absent from the old set, trimmed.
- Duplicate blocks collapse to one indexed row. Removing one of two identical blocks produces no index change, while removing the last one deletes the row.
- Changing whitespace inside a block appears as delete + create. Merely changing surrounding blank space may map to the same trimmed index row.
- The `//` exclusion applies only to `created`. A block that becomes `// foo` deletes the old plain `foo`; a block that changes from `// foo` to `foo` is created. There is no explicit “refresh this block” operation.

See [Indexing and embeddings](indexing-and-embeddings.md#mutation-flows) for what the main process does with these lists.

## Mutation flows

| Action | Filesystem behavior | Index behavior | Main gap |
| --- | --- | --- | --- |
| New note | Creates an empty file named with `toDateString()`; collisions add `-2`, `-3`, etc. | None until text is typed or a reindex runs. | Empty file is not represented in the index, which is expected. |
| New folder | `mkdirSync` at the prompted name. | None. | No name validation or error surfaced to the UI. |
| Rename note | Appends the original extension to the new name and calls `fs.renameSync` (`main.cjs:152-160`). | `renameIndicesForFile` re-embeds every block and updates `parent` in memory. | Re-embedding is unnecessary, no persistence is called, and rows can be lost if embedding fails. |
| Rename folder | Collects descendant files, computes new paths by string replacement, renames directory (`main.cjs:161-189`). | Starts `renameIndicesForFile` for each descendant. | Promises are not returned from `map`, so index work is not awaited before the directory rename. No persistence. |
| Delete note | Removes index rows for the path, then `unlinkSync` (`main.cjs:121-124`). | `deleteIndicesForFile` calls `removeMultiple`. | No persistence, so deleted rows can return on restart. File deletion can still succeed if index cleanup fails. |
| Delete folder | Recursively collects files, starts index deletion, then `rmSync` (`main.cjs:127-150`). | Intended to delete every descendant file’s rows. | The `deleteIndicesForFile` calls are not returned/awaited before recursive deletion. No persistence. |
| Move note externally | File moves outside the app. | None automatically. | The index retains the old absolute path until manual clear/reindex. |

Folder and note identities are therefore path-based; there is no stable identity that survives a move.

## Opening a search result

Search results link to `note?search=<encoded block content>#<parent path>` (`src/SearchResultDisplay.svelte:8-15`). After navigation, the note page splits the loaded file, trims each block, and uses `indexOf` to find the first exact match (`src/routes/note/+page.svelte:131-166`). It then highlights that block by DOM ID and scrolls it into view.

Limitations:

- If the target block changed after indexing or does not exist, `indexOf` returns `-1`. The guard checks only `null`/`undefined`, so execution reaches `getElementById("editor-block--1")`, which is absent, and `range.selectNodeContents(null)` throws.
- Duplicate identical blocks in the target resolve to the first occurrence only.
- The link depends on both text equality and path equality; a stale `parent` opens or highlights nothing useful.
- The hash route and search parameter are also carrying user content and absolute paths through a URL, rather than an ID.

## Rust implications

- Treat the filesystem as an external, concurrently modified source of truth. Introduce stable note and block identities independent of text and path, or explicitly define content-addressed identity and its duplicate behavior.
- Route every mutating UI action through one application service that coordinates file change and index change with a documented ordering, atomic write strategy, and recovery on startup.
- Do not persist/re-embed whole notes when a path changes. Path is metadata; block identity and content hash should remain stable.
- Keep folder operations transactional at the service level: resolve all targets, apply index changes, then rename/remove, or record an intent that can be reconciled on next launch.
- Validate filenames and selected paths, reject collisions, and return structured errors to the UI instead of updating optimistic in-memory state.

## Related nodes

- [Current state overview](overview.md)
- [Indexing and embeddings](indexing-and-embeddings.md)
- [Similarity search](similarity-search.md)
- [Technical summary](../technical-summary.md)
- [Improvement backlog](../improvement-backlog.md)
