# Legacy behavior fixtures

This directory freezes the current Electron app's behavior as checked-in JSON
fixtures before any legacy code is deleted (milestone **M0 / S0.2**). The
fixtures are the parity oracle for the Rust migration: segmentation (S1.2),
reconciliation (S1.3), folder listing (S2.2), model/retrieval parity (S0.3 /
S4.2) and the IMP-10 baseline (S4.4).

Everything here is local, private-safe and offline. The generator executes the
unmodified legacy JavaScript with stubbed dependencies; it never loads a model,
starts Electron or touches the network.

## Layout

| Path | Role |
| --- | --- |
| `generate.mjs` | Deterministic Node script that runs legacy functions and writes the two golden JSON files. Requires the legacy sources. |
| `validate.mjs` | Schema/cross-file validation functions used by tests and reusable by later milestones. Does not import legacy source files. |
| `canonical-blocks.mjs` | Frozen local copy of the legacy segmentation/canonical block rules used to validate query labels against the corpus. |
| `fixture.test.mjs` | `node:test` suite: schema validation, malformed-fixture rejection, coverage, determinism when legacy sources exist. |
| `segmentation.json` | Goldens for `splitText`, `diffParagraphs`, `processSegment`, and full-vs-live index paths. |
| `tree-listing.json` | Goldens for the `read-dir` IPC handler: filtering, titles, date parsing, sort order. |
| `queries.json` | Hand-authored labeled query set (`exact-term`, `related`, `irrelevant`) over the corpus. |
| `corpus/` | Small, synthetic, private-safe note corpus used by the query labels and later retrieval/embedding parity checks. |

## Commands

```sh
mise install                         # select the project-pinned Node.js 22 tool
mise exec -- node fixtures/generate.mjs           # regenerate segmentation.json + tree-listing.json
mise exec -- node fixtures/generate.mjs --check   # verify checked-in goldens match generator output
mise exec -- node --test fixtures/fixture.test.mjs
```

The fixture tooling requires Node.js 22 or newer; `mise.toml` pins the Node.js
major version used by these commands.

`--check` exits non-zero if a checked-in golden differs from a fresh run. The
CLI writes LF-only JSON with two-space indentation and a trailing newline.

## Legacy sources exercised

| Fixture field | Legacy source | How the generator runs it |
| --- | --- | --- |
| `splitText` | `src/lib/splitFunction.js:4-33` (`splitText`, plus `SPLIT_DELIM`/`GROUP_DELIM` from lines 1-2) | Imports the unmodified ES module. |
| `diffParagraphs` | `src/lib/index.js:6-32` (`diffParagraphs`) | Imports the unmodified ES module; a Node resolve hook only supplies the extensionless `./splitFunction` specifier that Vite normally resolves. |
| `processSegment` | `appDB.cjs:77-105` (`processSegment`) | Compiles the unmodified `appDB.cjs` source in memory against stubbed Electron, Orama, settings and embedding modules; appends an in-memory export and sets `GROUP_DELIM` to the legacy `~` exactly as `initDB` does. Only deterministic observable fields are recorded (`embeddedText`, inserted `parent`/`content`/`tags`); `editTime` and the vector are excluded. |
| `read-dir` | `main.cjs:59-90` (`ipcMain.handle("read-dir", ...)`) | Loads the unmodified `main.cjs` with stubbed Electron/logging/appDB/settings and a deterministic virtual `fs`, triggers its captured `app.on("ready")` callback to register handlers, then invokes the real `read-dir` handler. |

`Date` values returned by `read-dir` are JSON-serialized as ISO-8601 UTC
strings (e.g. `2024-01-15T00:00:00.000Z`).

## Determinism

`generate.mjs` contains no wall-clock reads, randomness or machine-specific
paths:

- All segmentation inputs are constants; the >512-token group is generated
  with 600 deterministic `token<N>` lines.
- The `read-dir` probe uses a virtual directory tree with fixed `birthtime` /
  `mtime` values, and calls the handler at the synthetic path `/notes`.
- No `editTime`, vectors, temporary paths or host timestamps are recorded.

The test suite calls the generator twice and compares serialized JSON bytes,
and also runs `generate.mjs --check` against the checked-in files. This
regeneration check is skipped automatically when any legacy source file
(`src/lib/splitFunction.js`, `src/lib/index.js`, `appDB.cjs`, `main.cjs`) is
absent, so the checked-in JSON stays validatable with `node:test` after the
legacy code is removed. The generator module is imported lazily only when that
test runs.

## Fixture schemas

All fixture files carry `schemaVersion: 1`. Unknown extra fields are allowed,
but every field described below is required unless marked optional.

### Known divergence blocks

Any legacy case that the target design intentionally fixes has an optional
`knownDivergence` object:

```json
{
  "improvement": "IMP-04",
  "description": "Why legacy behavior diverges from the target.",
  "expectedTarget": { "...": "structured target behavior for the new implementation" }
}
```

`improvement` matches `IMP-<two digits>` and points at the backlog item that
specifies the new behavior. `expectedTarget` mirrors the shape of the adjacent
legacy `expected` value so S1/S2 tests can assert the fixed result directly.
When the target removes a field, that field is omitted from `expectedTarget`:
for example, `process-trims-and-extracts-tags` omits `insert.tags` because v1
neither extracts nor stores tags (IMP-14 / implementation §2, §14).

### `segmentation.json`

Top level:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `1` | Schema version. |
| `generator` | string | `fixtures/generate.mjs`. |
| `legacySources` | object | Human-readable source references for `splitText`, `diffParagraphs`, `processSegment`. |
| `constants` | object | `splitDelim` (`"\n"`) and `groupDelim` (`"~"`). |
| `splitText` | array | `splitText` cases. |
| `diffParagraphs` | array | `diffParagraphs` cases. |
| `processSegment` | array | `processSegment` cases. |
| `indexPaths` | array | Full-index vs live-reconcile path cases. |

Every case array has unique string `id` values and a `description` string.

- **`splitText[]`**: `{ id, description, input: string | null, expected: string[], knownDivergence? }`.
  `input` is passed straight to legacy `splitText`; `expected` is its returned
  array. `split-null-input` records `null -> []`.
- **`diffParagraphs[]`**: `{ id, description, oldContent: string, newContent: string, expected: { deleted: string[], created: string[] }, knownDivergence? }`.
  `expected` is the raw return of legacy `diffParagraphs`.
- **`processSegment[]`**: `{ id, description, segment: string, fileName: string, expected, knownDivergence? }`.
  `expected` is `{ indexed: boolean, embeddedText: string | null, insert: { parent: string, content: string, tags: string[] } | null }`.
  When `indexed` is `false`, both `embeddedText` and `insert` are `null`; when
  `true`, `insert.parent === fileName`.
- **`indexPaths[]`**: `{ id, description, content: string, expectedLegacy, knownDivergence? }`.
  `expectedLegacy` is
  `{ fullIndexEntries: IndexedEntry[], liveDiff: { deleted: string[], created: string[] }, liveReconcileEntries: IndexedEntry[] }`
  where `IndexedEntry` is `{ content: string, tags: string[] }`. The full path is
  `splitText(content)` piped through `processSegment`; the live path is
  `diffParagraphs("", content).created` piped through `processSegment`.

### `tree-listing.json`

Top level:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `1` | Schema version. |
| `generator` | string | `fixtures/generate.mjs`. |
| `legacySource` | string | `main.cjs read-dir IPC handler (main.cjs:59-90)`. |
| `virtualTree` | object | Virtual directory table: `{ "/notes": VirtualEntry[] }`. |
| `cases` | array | Invocations of the legacy `read-dir` handler. |
| `titleCases` | array | Display-title rule cases. |

- **`VirtualEntry`**: `{ name: string, isDir: boolean, birthtime: ISO-8601 string, mtime: ISO-8601 string }`.
- **`cases[]`**: `{ id, description, directory: string, descending: boolean | null, expected: ReadDirEntry[] }`.
  `descending: null` means the argument was omitted (legacy default is
  `false`). `directory` must be a key in `virtualTree`.
  `ReadDirEntry` is `{ name, path, createdTime, modifiedTime, isDir }`, where
  `path === directory + "/" + name` and timestamps are ISO-8601 UTC strings.
  Expectations encode the legacy rules: hidden names are filtered, only `.txt`
  / `.md` (case-sensitive last extension) files and directories are listed,
  directories sort first, then each group sorts by `createdTime` ascending
  (`descending !== true`) or descending.
- **`titleCases[]`**: `{ id, fileName: string, expectedTitle: string }`.
  `expectedTitle` is `fileName.split(".")[0]`, matching `read-dir`'s
  `fileNameWithoutExtension` rule (`main.cjs:73`) used both for the displayed
  title and date parsing.

### `queries.json`

Top level:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `1` | Schema version. |
| `corpusRoot` | `"corpus"` | Relative path to the checked-in corpus. |
| `queries` | array | Labeled queries with unique `id`s. |

- **`queries[]`**: `{ id, kind: "exact-term" | "related" | "irrelevant", query: string, expectedRelevant: RelevantBlock[] }`.
- **`RelevantBlock`**: `{ note: string, blockText: string }`.
  `note` is a safe relative `.txt`/`.md` path under `corpus/`;
  `blockText` must be an exact canonical non-comment block in that note
  (trimmed, non-empty, not `~`, not starting with `//`, groups keeping their
  joined `\n`). `exact-term` and `related` queries must have at least one
  expected block; `irrelevant` queries must have an empty list.

## Coverage map

| Required behavior | Fixture IDs |
| --- | --- |
| Lines | `split-lines`, `diff-lines` |
| Empty lines | `split-empty-lines`, `diff-trailing-blank-line`, `process-skips-empty` |
| Closed `~` group | `split-closed-group`, `split-whitespace-tilde`, `process-grouped-block`, `index-comments-full-vs-live` |
| Unclosed `~` group | `split-unclosed-group` |
| `//` transitions both directions | `diff-comment-add`, `diff-comment-remove`, `diff-plain-to-comment`, `diff-comment-to-plain`, `diff-indented-comment`, `process-indexes-comment-legacy` |
| Duplicates | `split-duplicates`, `diff-duplicates`, `diff-duplicates-remove-one`, `index-duplicates-full-vs-live` |
| Whitespace | `split-whitespace`, `diff-whitespace`, `process-trims-and-extracts-tags` |
| >512-token group | `split-over-512-token-group` (600 deterministic lines joined into one group block) |
| Tree: dirs first / sort | `read-dir-ascending-default`, `read-dir-descending` |
| Tree: date-name parsing / birth-time fallback | `read-dir-ascending-default`, `read-dir-descending` (`2024-01-15.md`, `2023-12-31.meeting.notes.md`, `plain-note.md`, `draft.v1.txt`, …) |
| Tree: title split on first dot | `title-single-dot`, `title-multiple-dots`, `title-non-date`, `title-no-dot`, `title-dot-at-start` |
| Labeled query set | `queries.json`: 4 `exact-term`, 4 `related`, 3 `irrelevant` |

## Known divergences tagged in fixtures

| Fixture ID | Tag | Target behavior (from docs) |
| --- | --- | --- |
| `diff-comment-remove` | `IMP-04` | Target never indexes `//` comments, so removing an old comment produces no diff. |
| `diff-comment-to-plain` | `IMP-04` | Target excludes the old comment and creates the new plain block `"note"`. |
| `diff-indented-comment` | `IMP-04` | Target checks trimmed text for `//`, so indented comments are excluded in every path. |
| `diff-duplicates` | `IMP-04` | Target keeps duplicates distinct: LCS deletes `"unique"` and creates `["dup", "new"]`. |
| `diff-duplicates-remove-one` | `IMP-04` | Target gives duplicate blocks distinct identities, so removing one deletes one block. |
| `diff-whitespace` | `IMP-04` | Target compares canonical trimmed text, so surrounding whitespace changes are not a block change. |
| `diff-trailing-blank-line` | `IMP-04` | Target ignores empty blocks, so a trailing blank line is not a block change. |
| `process-trims-and-extracts-tags` | `IMP-14` | Target v1 does not extract or store tags; the trimmed block is embedded/inserted without `tags`. |
| `process-indexes-comment-legacy` | `IMP-04` | Target segmentation excludes `//` blocks from full indexing too. |
| `index-comments-full-vs-live` | `IMP-04` | Full rebuild and incremental reconcile both exclude comments and produce identical blocks. |
| `index-duplicates-full-vs-live` | `IMP-04` | Target reconciliation keeps duplicate lines as distinct blocks and full/incremental paths converge. |

## Corpus and baseline notes

`corpus/` contains three small synthetic notes (`brewing.md`,
`garden.txt`, `travel/checklist.md`) with plain lines, groups, a comment block
and nested folder layout. The content is generic and private-safe: no personal
data, credentials, real names or user notes. It is checked into the repository
and needs no network or model download to validate.

`queries.json` labels one or more source blocks for `exact-term` and `related`
queries and an empty set for `irrelevant` queries. Later milestones use this
set for legacy-vs-Rust embedding parity (S0.3 / S3.4), retrieval tests (S4.2 /
S4.3) and the IMP-10 evaluation baseline (S4.4). Query labels are validated
against the corpus using the frozen local canonical-block rules in
`canonical-blocks.mjs` (a checked-in mirror of the legacy segmentation rules),
so a label that points at a missing, comment or non-canonical block fails the
test suite without depending on legacy source files.

## Validation rules enforced by `fixture.test.mjs`

- JSON schema/structure validation over all checked-in fixture files, including
  ID uniqueness, timestamp formats, sort order, dirs-before-files and the
  directory/extension filters.
- Negative tests proving malformed segmentation, tree and query fixtures are
  rejected (wrong schema version, bad types, duplicate IDs, bad IMP tag, bad
  date, wrong sort order, hidden entries, files before dirs, invalid kind,
  irrelevant query with expected blocks, missing/traversal/comment blocks).
- Coverage test asserting every required case ID in the map above exists, and
  asserting every known divergence listed above carries its declared `IMP` tag.
- Determinism test building fixtures twice and asserting byte-identical JSON,
  plus `generate.mjs --check` against the checked-in files. Skipped cleanly
  (via `t.skip`) when legacy source files are absent.
- Query/corpus validation ensuring every labeled block exists as a canonical
  non-comment block in the checked-in corpus, using the frozen local
  `canonical-blocks.mjs` helper rather than importing legacy source modules.
