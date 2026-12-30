---
name: milestone-issue-workflow
description: >-
  End-to-end workflow for delivering a milestone issue in the nomad-hypertext
  repository: inspect the milestone, pick the next actionable issue, explore the
  issue and its referenced docs before coding, implement only what the issue and
  docs require, verify every stated check, isolate work on a branch with atomic
  commits, and open a proof-backed pull request that closes the issue. Use when
  the user asks to work on a milestone, start/implement an issue, prepare or
  push a PR for issue work, or asks how delivery works in this project.
---

# Milestone issue workflow

This repository migrates the legacy Electron app (at the repo root) to a Rust/Tauri
app under `rust-port/` through milestones (M0, M1, ...) tracked as GitHub issues.
The issue body is the contract; the docs are the specification; the PR is the proof.

## Ground rules

- **Issue + docs are the contract.** Never invent scope beyond what the issue
  asks or what `docs/` specifies. If they conflict, stop and surface it.
- **Legacy app stays untouched until M6.** Do not edit or delete legacy files
  unless the issue explicitly says so. Verify it still builds when relevant.
- **Moat gate:** no runtime network, daemon, account, or note-file migration.
  No runtime code may download models or assets.
- **Preserve user work.** Inspect `git status` before staging; never delete or
  stage unrelated/untracked files without checking with the user.
- **No proof, no PR.** Every "How to verify", "Test plan", and issue subtask
  must be checked with real command output.

## 1. Choose the issue

1. Orient yourself:
   ```sh
   git status
   git log --oneline -5
   gh issue list --state open --limit 50
   ```
2. Identify the target milestone (from the user, or the earliest open milestone)
   and list its issues in milestone/issue-number order:
   ```sh
   gh issue list --milestone "<milestone title>" --state open
   gh api repos/:owner/:repo/milestones
   ```
   Look at the milestone description too (e.g. the M0 outcome statement).
3. Pick the **first actionable** issue:
   - Respect dependencies: check `blocked-by`, `blocking`, and sub-issues in the
     issue view (`gh issue view <n>`). Do not start a blocked issue unless the
     user says to.
   - Prefer the lowest-numbered unblocked issue in the milestone.
   - If the user says "the first one", confirm what "first" means if the
     milestone ordering is ambiguous.
4. Read the **entire issue**: subtasks, References, How to verify, Test plan
   (Automated tests / Legacy parity / Moat check), labels, size.

## 2. Explore docs and project before coding

Read the docs the issue links, plus the obvious top-level context:

- `docs/implementation.md` — authoritative target design and layout. Quote exact
  section names/headings in the PR.
- `docs/current-state/*.md` — current legacy behavior (parity oracle).
- `docs/improvement-backlog.md` — `IMP-*` fixes; note when a fixture intentionally
  diverges from legacy behavior.
- `docs/product-moat.md` — invariants and moat requirements.
- `docs/rust-migration-implications.md` — migration order and open decisions.
- `rust-port/README.md`, `justfile`, workspace `Cargo.toml`, existing crates.

Then inspect the actual code you will touch. For legacy behavior, read
`src/lib/`, `appDB.cjs`, `main.cjs`, etc. and identify the exact functions the
issue refers to.

Before editing, write down (mentally or in scratch):
- which issue subtasks map to which files;
- which documentation sections are being implemented;
- which checks will prove it.

## 3. Implement minimally and correctly

- Stay within the issue's `area:*` and scope. Do not opportunistically refactor.
- Follow existing project conventions and the module layout in
  `docs/implementation.md § Suggested repository layout`.
- For Rust work under `rust-port/`:
  - Keep `nomad-core` shell-agnostic (no GUI dependency).
  - Keep `Cargo.lock` checked in; builds and tests must work with `--offline`.
  - Update `rust-port/THIRD_PARTY_NOTICES.md` when adding third-party
    dependencies/assets (gte-small MIT, ONNX Runtime MIT, fastembed-rs
    Apache-2.0/MIT, etc.).
  - Toolchain/MSRV is pinned in `rust-port/rust-toolchain.toml`.
- Keep code formatted (`cargo fmt --all`) and warning-free.

## 4. Verify against the issue

Run every check named in the issue, plus relevant project-wide ones. For Rust:

```sh
cd rust-port
just check          # fmt-check + clippy -D warnings + offline tests
just build
cargo run --offline --bin nomad-cli -- --version
```

Also run any smoke tests, fixture validation, legacy builds (`npm run build`),
or layout checks the issue lists. Capture the exact commands and output for
the PR. If a check is unavailable locally (e.g. `just` missing), either install
it or run the equivalent cargo commands and clearly note the proof.

Re-read the issue line by line and tick each subtask and verification bullet.
Any unchecked item blocks the PR unless explicitly out of scope and explained.

## 5. Branch and atomic commits

Only do this when the user asks to isolate/deliver (or after finishing, if asked).
Never commit directly on `main`.

```sh
git checkout -b <issue-id>-<short-slug>   # e.g. s0.1-rust-workspace-scaffold
```

Split work into **atomic commits** that each build/read coherently:

- Group by logical change, e.g.:
  1. `feat(scope): ...` — source/workspace/tests
  2. `chore(scope): ...` — tooling, scripts, config
  3. `docs(scope): ...` — docs, placeholders, notices
- Use imperative subject lines; body explains why and key details.
- Verify the staged file list per commit; do not sweep unrelated files in.
- Check `git status` is clean after committing (build artifacts must be ignored).

## 6. Open the PR

Push the branch and open a PR on GitHub (`gh`, not GitLab — origin is GitHub):

```sh
git push -u origin <branch>
gh pr create --base main --head <branch> \
  --title "<Issue ID> <issue title>" \
  --body-file <file> \
  --label migration --label size:S --label area:core
```

Copy the issue's labels. The PR body must let a reviewer verify everything
without guessing:

- **Summary** + `Closes #<issue>`.
- **Documentation implemented**: exact doc file + section headings/line refs
  and how each maps to the changes; list which issue subtasks it covers.
- **Commits**: hashes + subjects (proves atomicity).
- **Verification**: fenced terminal blocks with real command output, plus
  offline/lockfile proof, layout checks, smoke test output.
- **Issue test plan checklist**: Automated tests, Legacy parity, Moat check.
- Any caveats (e.g. tool installed mid-session, unrelated untracked file
  included intentionally).

Use a temp body file to avoid shell quoting problems. After creating, return
the PR URL to the user.

## Quick checklist

- [ ] Milestone inspected; issue is unblocked and matches user intent
- [ ] Issue body + linked docs read; spec mapped to files
- [ ] Implementation limited to issue scope; legacy untouched
- [ ] All issue verification commands run and captured
- [ ] Branch created off `main` with atomic commits
- [ ] PR body documents doc sections, commits, proof, and test plan
- [ ] PR labels match issue; `Closes #N` present
