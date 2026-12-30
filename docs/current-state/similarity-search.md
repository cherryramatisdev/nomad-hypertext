---
title: Similarity search
type: feature
status: current
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Similarity search

**Current:** retrieval is pure dense-vector nearest-neighbor search over block embeddings. The selected block or typed query is embedded with the same model used at index time; Orama returns scored blocks above a similarity threshold; the renderer applies a few filters and sort orders. There is no keyword, tag, metadata, or hybrid retrieval path.

## Entry points

| Entry point | Query text | Default filter | Default limit | UI |
| --- | --- | --- | --- | --- |
| Inline related content | The text of the clicked block, including any grouped lines. | Similarity ≥ 80% (user-adjustable 50–95%), exclude same note, drop exact same text. | 1000 before local filtering. | Sidebar on the note page; `#` button beside each non-comment, non-group-delimiter block (`src/Overlay.svelte:35-50`). |
| Global search | The current text in the `⌘K` field, embedded on every keystroke. | Similarity ≥ 70% (not adjustable in the modal). | 1000. | Modal overlay with result list (`src/SearchModal.svelte:12-43`). |

Both call the same IPC method, `vectorQuery(query, threshold)`, which invokes `queryDB(query, similarity, limit)` (`main.cjs:200-202`, `appDB.cjs:280-289`). The modal omits the threshold argument, so the main-process default of `0.7` applies; the inline sidebar passes `threshold / 100`. The two surfaces can therefore disagree about whether the same block is a match.

## Retrieval pipeline

1. **Embed the query.** `queryDB` calls `getEmbedding(query)` in the main process. This is the same `gte-small` pipeline and normalization used for indexed blocks ([Indexing and embeddings](indexing-and-embeddings.md#embedding-model)).
2. **Vector search.** Orama `searchVector` is called with `property: "embedding"`, `similarity`, and `limit: 1000`. It returns hits sorted by score descending, each with `document` and `score`.
3. **Post-filter in the renderer.**
   - Drop any hit whose trimmed `content` equals the trimmed selected block (only relevant inline).
   - If `excludeFromSamePage` is true, drop hits where `document.parent === "/" + currentFilePath` (inline only; default true).
   - Global search applies no same-note filtering.
4. **Sort in the renderer.** Inline results can be re-sorted by similarity ascending/descending or by `editTime` ascending/descending. Global results keep Orama’s order.
5. **Display.** Each hit shows the file name derived from `parent`, optional edit time, a percentage, and the block text. Inline results also update a histogram of scores.

Because post-filtering happens after the top-1000 retrieval, a note with many highly similar blocks to itself can reduce or exhaust inline results even when other notes above the threshold exist.

## Score and threshold semantics

- Block and query vectors are L2-normalized, so the score is a cosine-similarity-style value in the vector search sense, not a probability or confidence.
- The UI presents `Math.trunc(score * 100)%` as “match” (`src/SearchResultDisplay.svelte:22`). A score of `0.83` is rendered as `83% match` with no explanation that it is a similarity threshold. This overstates calibration: absolute similarity values depend on the model, text length, language and domain, and a “high” value does not mean the ideas are logically related.
- Inline defaults to 80%, with presets 80% (“medium”), 85% (“strong”), 90% (“very strong”) and a number input bounded 50–95 (`src/SearchFilters.svelte:41-80`). These labels are product assertions; nothing in the repository measures precision or recall at those cutoffs.
- The global default is not shown to the user and is lower than the inline default. Query text and block text have different length and context, so their score distributions need not align.
- `Histogram.svelte` divides the selected inline threshold-to-100 range into ten bands and visually weights counts. It is a display aid, not calibration. With zero results it divides by zero in `percentage`, and scores below the threshold are absent by construction.

## Sorting and display

Inline sort functions live in `src/routes/note/+page.svelte:41-56`:

- Similarity sorts compare `score`; the parameter names are swapped but the comparators produce descending for “most similar” and ascending for “least similar”.
- Recency sorts read `document.editTime ?? 0`. The Orama schema declares `editDate`, while inserts provide `editTime`; inserts therefore do not align with the declared numeric field. Combined with rows restored from older snapshots that may not carry the field, recency order is likely to collapse to insertion-order/all-zero behavior.
- Filters are rendered reactively and call `refreshResults()` whenever the component initializes or its bound values change. The search re-embeds the focused block for each change (`src/SearchFilters.svelte:32-38`).
- The filter panel is closed by default, although the note page still stores and applies threshold/sort/exclude defaults. In `+page.svelte:36-37`, the intended comment says sort by date while the actual default constant is `MOST_SIMILAR`, so the implemented default is similarity order.

Global search has no sort control, no threshold control, no load/error state, and no request de-duplication. Its reactive statement runs `fetchResults()` for every non-empty value change (`src/SearchModal.svelte:12-17`). Each keystroke triggers embedding in the main process; older responses can arrive after newer ones and overwrite `searchResults`.

## Linking from a result

`SearchResultDisplay` builds a link of the form:

```text
note?search=<URL-encoded result content>#<parent path>
```

When opened, the note page loads the target file, splits it again, trims blocks, finds the first block equal to the query text, highlights it and scrolls it into view (`src/routes/note/+page.svelte:131-166`). This is text-content addressing, not identity addressing. Its current failure modes are detailed in [Note management § Opening a search result](note-management.md#opening-a-search-result). A stale index, edited block, duplicated block or non-existent target can therefore produce a wrong highlight or a runtime exception.

## Quality assessment

What the design does well:

- Query and document use identical embedding and normalization, which is the right baseline for semantic matching.
- Block-level retrieval can connect a short idea directly to the relevant passage rather than returning a whole note.
- Threshold filtering and same-note exclusion are simple controls users can reason about.

What is unproven or weak:

- **No quality baseline.** There is no test set of notes and known-related blocks; precision, recall, threshold behavior and score distributions have never been measured.
- **No lexical path.** Exact names, code identifiers, rare terms and short literal phrases that dense embeddings handle poorly cannot be recovered through a keyword fallback.
- **Block boundaries are naive.** Single lines may be too short to carry meaning; grouped blocks may exceed the model context and lose their ending. No surrounding context or heading is embedded.
- **Pure top-k paragraphs.** Global search can return many blocks from one long note. There is no note-level aggregation, diversity rule or deduplication by source.
- **Latency is on the hot path.** Every global keystroke and every filter refresh embeds text in the main process. Repeated pipeline setup and lack of cancellation amplify cost.
- **Result semantics are overstated.** “Match %” suggests truth rather than similarity, and the UI gives no explanation of why a result appeared or which threshold was used in global search.

## Rust implications

- Separate the retrieval service into: query embedding, candidate search, filters, ranking/aggregation, and serialization to the UI. Make filters and limits explicit inputs rather than renderer post-processing after top-1000.
- Start with a baseline evaluation harness before changing the algorithm: labeled related pairs, exact-term queries, empty/irrelevant queries, and score distributions per model and block type. Use it to choose thresholds and whether hybrid lexical+dense retrieval is needed.
- Preserve inline and global behavior as distinct use cases with visible, consistent thresholds; do not let one default silently differ.
- Represent result targets as stable IDs plus path and optional content hash, so navigation does not parse a URL containing note text. Return an explicit “target changed/deleted” outcome to the UI.
- Make embedding requests cancellable and stale-safe (request generation or latest-wins); debounce global input; keep inference off the UI-critical thread.
- If recency is part of ranking, store a real timestamp field and define whether it is file modification time or index time.

## Related nodes

- [Note management](note-management.md)
- [Indexing and embeddings](indexing-and-embeddings.md)
- [Technical summary](../technical-summary.md)
- [Improvement backlog](../improvement-backlog.md)
