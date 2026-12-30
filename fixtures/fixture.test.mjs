import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  FIXTURE_FILES,
  readFixture,
  validateCheckedInFixtures,
  validateQueriesFixture,
  validateSegmentationFixture,
  validateTreeListingFixture,
} from "./validate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const LEGACY_SOURCE_FILES = [
  "src/lib/splitFunction.js",
  "src/lib/index.js",
  "appDB.cjs",
  "main.cjs",
];

function findMissingLegacySourceFiles() {
  return LEGACY_SOURCE_FILES.filter(
    (relativePath) => !fs.existsSync(path.join(REPO_ROOT, relativePath)),
  );
}

const REQUIRED_SPLIT_CASES = [
  "split-lines",
  "split-empty-lines",
  "split-closed-group",
  "split-whitespace-tilde",
  "split-unclosed-group",
  "split-duplicates",
  "split-whitespace",
  "split-over-512-token-group",
];

const REQUIRED_DIFF_CASES = [
  "diff-lines",
  "diff-trailing-blank-line",
  "diff-comment-add",
  "diff-comment-remove",
  "diff-plain-to-comment",
  "diff-comment-to-plain",
  "diff-indented-comment",
  "diff-duplicates",
  "diff-duplicates-remove-one",
  "diff-whitespace",
];

const REQUIRED_PROCESS_CASES = [
  "process-trims-and-extracts-tags",
  "process-grouped-block",
  "process-skips-empty",
  "process-skips-group-delim",
  "process-indexes-comment-legacy",
];

const REQUIRED_INDEX_PATH_CASES = [
  "index-comments-full-vs-live",
  "index-duplicates-full-vs-live",
];

const REQUIRED_TREE_CASES = [
  "read-dir-ascending-default",
  "read-dir-descending",
];

const REQUIRED_TITLE_CASES = [
  "title-single-dot",
  "title-multiple-dots",
  "title-non-date",
  "title-no-dot",
  "title-dot-at-start",
];

const REQUIRED_DIVERGENCES = [
  ["diffParagraphs", "diff-comment-remove", "IMP-04"],
  ["diffParagraphs", "diff-comment-to-plain", "IMP-04"],
  ["diffParagraphs", "diff-indented-comment", "IMP-04"],
  ["diffParagraphs", "diff-duplicates", "IMP-04"],
  ["diffParagraphs", "diff-duplicates-remove-one", "IMP-04"],
  ["diffParagraphs", "diff-whitespace", "IMP-04"],
  ["diffParagraphs", "diff-trailing-blank-line", "IMP-04"],
  ["processSegment", "process-trims-and-extracts-tags", "IMP-14"],
  ["processSegment", "process-indexes-comment-legacy", "IMP-04"],
  ["indexPaths", "index-comments-full-vs-live", "IMP-04"],
  ["indexPaths", "index-duplicates-full-vs-live", "IMP-04"],
];

test("checked-in fixtures match their schemas", () => {
  const { segmentation, treeListing, queries } = validateCheckedInFixtures();

  assert.deepEqual(
    readFixture(FIXTURE_FILES.segmentation),
    segmentation,
  );
  assert.deepEqual(readFixture(FIXTURE_FILES.treeListing), treeListing);
  assert.deepEqual(readFixture(FIXTURE_FILES.queries), queries);
});

test("fixture coverage includes every required legacy case", () => {
  const { segmentation, treeListing, queries } = validateCheckedInFixtures();

  const splitIds = new Set(segmentation.splitText.map((item) => item.id));
  for (const id of REQUIRED_SPLIT_CASES) {
    assert.ok(splitIds.has(id), `missing splitText case ${id}`);
  }

  const diffIds = new Set(segmentation.diffParagraphs.map((item) => item.id));
  for (const id of REQUIRED_DIFF_CASES) {
    assert.ok(diffIds.has(id), `missing diffParagraphs case ${id}`);
  }

  const processIds = new Set(segmentation.processSegment.map((item) => item.id));
  for (const id of REQUIRED_PROCESS_CASES) {
    assert.ok(processIds.has(id), `missing processSegment case ${id}`);
  }

  const indexPathIds = new Set(segmentation.indexPaths.map((item) => item.id));
  for (const id of REQUIRED_INDEX_PATH_CASES) {
    assert.ok(indexPathIds.has(id), `missing indexPaths case ${id}`);
  }

  const treeCaseIds = new Set(treeListing.cases.map((item) => item.id));
  for (const id of REQUIRED_TREE_CASES) {
    assert.ok(treeCaseIds.has(id), `missing tree listing case ${id}`);
  }

  const titleCaseIds = new Set(treeListing.titleCases.map((item) => item.id));
  for (const id of REQUIRED_TITLE_CASES) {
    assert.ok(titleCaseIds.has(id), `missing title case ${id}`);
  }

  const longGroup = segmentation.splitText.find(
    (item) => item.id === "split-over-512-token-group",
  );
  assert.ok(longGroup.expected.length === 3);
  assert.ok(longGroup.expected[1].split("\n").length > 512);

  const kinds = new Set(queries.queries.map((item) => item.kind));
  assert.deepEqual([...kinds].sort(), ["exact-term", "irrelevant", "related"]);
});

test("every required case and known divergence is present", () => {
  const { segmentation, treeListing } = validateCheckedInFixtures();

  const divergences = [
    ...segmentation.diffParagraphs,
    ...segmentation.processSegment,
    ...segmentation.indexPaths,
  ].filter((item) => item.knownDivergence);

  assert.ok(divergences.length > 0);
  for (const item of divergences) {
    assert.match(item.knownDivergence.improvement, /^IMP-\d{2}$/);
    assert.ok(item.knownDivergence.description.length > 0);
    assert.ok(item.knownDivergence.expectedTarget);
  }

  for (const [collection, id, improvement] of REQUIRED_DIVERGENCES) {
    const item = segmentation[collection].find((entry) => entry.id === id);
    assert.ok(item, `missing ${collection} case ${id}`);
    assert.ok(
      item.knownDivergence,
      `missing knownDivergence on ${collection} case ${id}`,
    );
    assert.equal(
      item.knownDivergence.improvement,
      improvement,
      `unexpected improvement tag on ${collection} case ${id}`,
    );
  }

  const treeEntries = treeListing.cases[0].expected;
  assert.ok(treeEntries.some((entry) => entry.isDir));
  assert.ok(
    treeEntries.some(
      (entry) => entry.name === "2023-12-31.meeting.notes.md" &&
        entry.createdTime === "2023-12-31T00:00:00.000Z",
    ),
  );
});

test("fixture generation is deterministic and matches checked-in JSON bytes", async (t) => {
  const missingLegacyFiles = findMissingLegacySourceFiles();
  if (missingLegacyFiles.length > 0) {
    t.skip(
      `legacy source files are absent; skipping regeneration check: ${missingLegacyFiles.join(", ")}`,
    );
    return;
  }

  const { buildFixtures } = await import("./generate.mjs");
  const first = await buildFixtures();
  const second = await buildFixtures();

  assert.deepEqual(first.serialized, second.serialized);

  const cliOutput = execFileSync(
    process.execPath,
    [path.join(HERE, "generate.mjs"), "--check"],
    { encoding: "utf8" },
  );
  assert.match(cliOutput, /fixtures match the legacy generator output/);
});

test("checked-in fixture validation does not import legacy modules", () => {
  const blockedLegacyUrls = LEGACY_SOURCE_FILES.map((relativePath) =>
    pathToFileURL(path.join(REPO_ROOT, relativePath)).href,
  );
  const script = `
    import { registerHooks } from "node:module";
    import path from "node:path";
    import { pathToFileURL } from "node:url";

    const repoRoot = process.env.FIXTURE_TEST_REPO_ROOT;
    const blocked = new Set(
      ${JSON.stringify(blockedLegacyUrls)},
    );

    registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        if (blocked.has(resolved.url)) {
          throw new Error(\`legacy module imported: \${resolved.url}\`);
        }
        return resolved;
      },
    });

    const { validateCheckedInFixtures } = await import(
      pathToFileURL(path.join(repoRoot, "fixtures/validate.mjs")).href
    );
    validateCheckedInFixtures();
    console.log("fixture validation ok");
  `;

  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      env: { ...process.env, FIXTURE_TEST_REPO_ROOT: REPO_ROOT },
    },
  );
  assert.match(output, /fixture validation ok/);
});

test("schema validation rejects malformed segmentation fixtures", () => {
  const valid = readFixture(FIXTURE_FILES.segmentation);

  const wrongSchema = structuredClone(valid);
  wrongSchema.schemaVersion = 2;
  assert.throws(() => validateSegmentationFixture(wrongSchema), /schemaVersion/);

  const badExpected = structuredClone(valid);
  badExpected.splitText[0].expected = "not-an-array";
  assert.throws(() => validateSegmentationFixture(badExpected), /expected/);

  const badProcess = structuredClone(valid);
  badProcess.processSegment[0].expected = {
    indexed: true,
    embeddedText: null,
    insert: null,
  };
  assert.throws(() => validateSegmentationFixture(badProcess), /embeddedText/);

  const duplicateId = structuredClone(valid);
  duplicateId.diffParagraphs[1].id = duplicateId.diffParagraphs[0].id;
  assert.throws(() => validateSegmentationFixture(duplicateId), /duplicate id/);

  const badDivergence = structuredClone(valid);
  badDivergence.indexPaths[0].knownDivergence.improvement = "BUG-1";
  assert.throws(() => validateSegmentationFixture(badDivergence), /IMP-/);
});

test("schema validation rejects malformed tree listing fixtures", () => {
  const valid = readFixture(FIXTURE_FILES.treeListing);

  const badDate = structuredClone(valid);
  badDate.cases[0].expected[0].createdTime = "not-a-date";
  assert.throws(() => validateTreeListingFixture(badDate), /createdTime/);

  const wrongOrder = structuredClone(valid);
  [wrongOrder.cases[0].expected[0], wrongOrder.cases[0].expected[1]] = [
    wrongOrder.cases[0].expected[1],
    wrongOrder.cases[0].expected[0],
  ];
  assert.throws(() => validateTreeListingFixture(wrongOrder), /sort order/);

  const hiddenEntry = structuredClone(valid);
  hiddenEntry.cases[0].expected[0].name = ".hidden.md";
  hiddenEntry.cases[0].expected[0].path = "/notes/.hidden.md";
  assert.throws(() => validateTreeListingFixture(hiddenEntry), /hidden/);

  const fileBeforeDir = structuredClone(valid);
  const firstFile = fileBeforeDir.cases[0].expected.findIndex((entry) => !entry.isDir);
  [fileBeforeDir.cases[0].expected[0], fileBeforeDir.cases[0].expected[firstFile]] = [
    fileBeforeDir.cases[0].expected[firstFile],
    fileBeforeDir.cases[0].expected[0],
  ];
  assert.throws(() => validateTreeListingFixture(fileBeforeDir), /directories must sort before files/);

  const missingEntry = structuredClone(valid);
  missingEntry.cases[0].expected.pop();
  assert.throws(
    () => validateTreeListingFixture(missingEntry),
    /entries derived from virtualTree/,
  );

  const wrongTimestamp = structuredClone(valid);
  wrongTimestamp.cases[0].expected[0].modifiedTime =
    "2024-01-01T00:00:00.000Z";
  assert.throws(
    () => validateTreeListingFixture(wrongTimestamp),
    /does not match the entry derived from virtualTree/,
  );
});

test("schema validation rejects malformed queries or labels", () => {
  const valid = readFixture(FIXTURE_FILES.queries);

  const badKind = structuredClone(valid);
  badKind.queries[0].kind = "unknown-kind";
  assert.throws(() => validateQueriesFixture(badKind), /kind/);

  const irrelevantWithExpected = structuredClone(valid);
  irrelevantWithExpected.queries.find((item) => item.kind === "irrelevant")
    .expectedRelevant.push({
      note: "brewing.md",
      blockText: "Use a 1:15 coffee to water ratio for pour-over.",
    });
  assert.throws(
    () => validateQueriesFixture(irrelevantWithExpected),
    /irrelevant queries must have no expected blocks/,
  );

  const missingBlock = structuredClone(valid);
  missingBlock.queries[0].expectedRelevant[0].blockText = "This block does not exist.";
  assert.throws(() => validateQueriesFixture(missingBlock), /canonical non-comment block/);

  const traversal = structuredClone(valid);
  traversal.queries[0].expectedRelevant[0].note = "../generate.mjs";
  assert.throws(() => validateQueriesFixture(traversal), /safe relative/);

  const commentBlock = structuredClone(valid);
  commentBlock.queries[0].expectedRelevant[0].blockText =
    "// This comment must never become a searchable block.";
  assert.throws(() => validateQueriesFixture(commentBlock), /canonical non-comment block/);
});

test("query labels cannot read corpus notes through an escaping symlink", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-corpus-"));
  const corpusRoot = path.join(tempRoot, "corpus");
  const externalNote = path.join(tempRoot, "outside.md");
  fs.mkdirSync(corpusRoot);
  fs.writeFileSync(externalNote, "external content\n");
  fs.symlinkSync(externalNote, path.join(corpusRoot, "linked.md"));

  const fixture = {
    schemaVersion: 1,
    corpusRoot: "corpus",
    queries: [
      {
        id: "external-note",
        kind: "exact-term",
        query: "external content",
        expectedRelevant: [
          { note: "linked.md", blockText: "external content" },
        ],
      },
    ],
  };

  try {
    assert.throws(
      () => validateQueriesFixture(fixture, { corpusRoot }),
      /note path escapes the corpus root/,
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
