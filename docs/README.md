---
title: Nomad Hypertext Knowledge Graph
type: map
status: current
snapshot: 2026-12-30
commit: 7f5a5d8
---

# Nomad Hypertext — knowledge graph

This directory describes the application as it exists today and turns those findings into constraints for a Rust migration. It is a graph of small, linked notes rather than one long specification.

> **Snapshot:** repository state at commit `7f5a5d8` (2026-12-30). Statements marked **Current** describe implemented behavior. Statements marked **Target** or **Rust implication** are recommendations, not existing behavior.

## Graph

```mermaid
flowchart TD
  README[README: map] --> MOAT[Product moat: local, offline, simple]
  README --> STATE[Current state overview]
  README --> TECH[Technical summary]
  README --> IMPROVE[Improvement backlog]
  README --> RUST[Rust migration implications]
  README --> IMPL[Target implementation decisions]

  STATE --> NOTES[Note management]
  STATE --> INDEX[Indexing and embeddings]
  STATE --> SEARCH[Similarity search]

  NOTES --> INDEX
  NOTES --> SEARCH
  INDEX --> SEARCH
  INDEX --> TECH
  SEARCH --> TECH
  NOTES --> TECH

  MOAT --> IMPROVE
  MOAT --> RUST
  NOTES --> IMPROVE
  INDEX --> IMPROVE
  SEARCH --> IMPROVE
  TECH --> IMPROVE

  IMPROVE --> RUST
  TECH --> RUST
  RUST --> IMPL
  IMPROVE --> IMPL
```

## Nodes

| Node | Page | Question it answers |
| --- | --- | --- |
| Home | `README.md` | Where do I start, and how are the notes connected? |
| Product moat | [product-moat.md](product-moat.md) | What must every change preserve: local first, fully offline, simple software? |
| Current state | [current-state/overview.md](current-state/overview.md) | What is the product, and which capabilities exist today? |
| Note management | [current-state/note-management.md](current-state/note-management.md) | How are notes stored, navigated, edited, renamed and deleted? |
| Indexing and embeddings | [current-state/indexing-and-embeddings.md](current-state/indexing-and-embeddings.md) | What becomes a vector, how is it produced, and when is the index updated? |
| Similarity search | [current-state/similarity-search.md](current-state/similarity-search.md) | How do inline and global search match, filter, rank and open results? |
| Technical summary | [technical-summary.md](technical-summary.md) | How do the Electron, Svelte, filesystem, vector-store and model pieces fit together? |
| Improvement backlog | [improvement-backlog.md](improvement-backlog.md) | What is broken or risky, in what order should it change, and how do we know it is fixed? |
| Rust migration implications | [rust-migration-implications.md](rust-migration-implications.md) | Which boundaries and invariants must survive a Rust rewrite? |
| Target implementation decisions | [implementation.md](implementation.md) | Which concrete core/UI stack and protocols implement the migration? |

## Binding product constraints

The moat is **local first, fully offline, simple software**. It is a design constraint, not a positioning statement: notes stay plain files, core functionality works with networking disabled from a clean install, and the product stays one local app without a server or user-managed service. See [Product moat and invariants](product-moat.md) for the decision test and current gaps.

## Core mental model

1. **Files are the source of truth.** A user selects a notes directory containing `.txt` and `.md` files. Folders are real directories in that tree.
2. **The index is supposed to be derived state.** `.dbfile.msp` is an Orama database stored at the root of the notes directory, but today it is updated and persisted separately from file writes.
3. **The retrieval unit is a block, not a note.** Blocks normally correspond to lines; `~` pairs group lines into one block; `//` is intended to hide a block from retrieval.
4. **One embedding model serves both sides.** Every indexed block and every query is embedded with `Supabase/gte-small` as a normalized 384-dimensional vector.
5. **Two search loops use the same index.** Inline `#` searches with the current block's vector and excludes the current note by default. Global search (`⌘K`) embeds typed text and searches all indexed blocks.
6. **A result is opened by its text, not by a stable identity.** The target note locates and highlights the matching block by string comparison, which makes linking dependent on content remaining unchanged.

## Reading paths

- **Understand the product:** [Current state](current-state/overview.md) → [Note management](current-state/note-management.md) → [Indexing](current-state/indexing-and-embeddings.md) → [Search](current-state/similarity-search.md).
- **Plan a rewrite:** [Product moat](product-moat.md) → [Technical summary](technical-summary.md) → [Improvement backlog](improvement-backlog.md) → [Rust migration implications](rust-migration-implications.md) → [Target implementation decisions](implementation.md).
- **Review a change:** Find the affected capability page, check its invariants, then check the matching `IMP-*` items in the [backlog](improvement-backlog.md).

## The central assessment

The semantic-hyperlink idea and the local-first storage choice are good foundations. The main weakness is not the choice of vector search; it is that the currently implemented index is an **unreliable projection of the notes**. Updates are non-atomic, link targets have no stable identity, several mutations are never persisted, and retrieval quality has no evaluation baseline. A Rust migration should first make the notes-to-index lifecycle correct and testable, then preserve or improve retrieval behavior.

See [Improvement backlog § Priority order](improvement-backlog.md#priority-order) and [Rust migration implications § Suggested migration order](rust-migration-implications.md#suggested-migration-order).
