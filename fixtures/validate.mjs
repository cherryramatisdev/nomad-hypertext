import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalBlocks } from "./canonical-blocks.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const FIXTURE_FILES = {
  segmentation: path.join(HERE, "segmentation.json"),
  treeListing: path.join(HERE, "tree-listing.json"),
  queries: path.join(HERE, "queries.json"),
  corpusRoot: path.join(HERE, "corpus"),
};

const SCHEMA_VERSION = 1;
const QUERY_KINDS = new Set(["exact-term", "related", "irrelevant"]);

function fail(where, message) {
  throw new Error(`${where}: ${message}`);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertObject(value, where) {
  if (!isPlainObject(value)) fail(where, "expected an object");
}

function assertArray(value, where) {
  if (!Array.isArray(value)) fail(where, "expected an array");
}

function assertString(value, where, { allowEmpty = false } = {}) {
  if (typeof value !== "string") fail(where, "expected a string");
  if (!allowEmpty && value.length === 0) fail(where, "expected a non-empty string");
}

function assertStringOrNull(value, where) {
  if (value !== null) assertString(value, where, { allowEmpty: true });
}

function assertBoolean(value, where) {
  if (typeof value !== "boolean") fail(where, "expected a boolean");
}

function assertSchemaVersion(value, where) {
  if (value !== SCHEMA_VERSION) {
    fail(where, `expected schemaVersion ${SCHEMA_VERSION}`);
  }
}

function assertStringArray(value, where) {
  assertArray(value, where);
  value.forEach((item, index) => {
    assertString(item, `${where}[${index}]`, { allowEmpty: true });
  });
}

function assertIsoDate(value, where) {
  assertString(value, where);
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed) || new Date(parsed).toISOString() !== value) {
    fail(where, "expected an ISO-8601 UTC timestamp");
  }
}

function assertUniqueIds(items, where) {
  const seen = new Set();
  items.forEach((item, index) => {
    const itemWhere = `${where}[${index}]`;
    assertObject(item, itemWhere);
    assertString(item.id, `${itemWhere}.id`);
    if (seen.has(item.id)) fail(`${itemWhere}.id`, `duplicate id ${item.id}`);
    seen.add(item.id);
  });
}

function validateKnownDivergence(value, where) {
  if (value === undefined) return;
  assertObject(value, where);
  assertString(value.improvement, `${where}.improvement`);
  if (!/^IMP-\d{2}$/.test(value.improvement)) {
    fail(`${where}.improvement`, "expected an IMP-* identifier like IMP-04");
  }
  assertString(value.description, `${where}.description`);
  assertObject(value.expectedTarget, `${where}.expectedTarget`);
}

function validateIndexedEntry(value, where) {
  assertObject(value, where);
  assertString(value.content, `${where}.content`);
  assertStringArray(value.tags, `${where}.tags`);
}

export function validateSegmentationFixture(fixture) {
  assertObject(fixture, "segmentation");
  assertSchemaVersion(fixture.schemaVersion, "segmentation.schemaVersion");
  assertString(fixture.generator, "segmentation.generator");

  assertObject(fixture.legacySources, "segmentation.legacySources");
  for (const key of ["splitText", "diffParagraphs", "processSegment"]) {
    assertString(fixture.legacySources[key], `segmentation.legacySources.${key}`);
  }

  assertObject(fixture.constants, "segmentation.constants");
  assertString(fixture.constants.splitDelim, "segmentation.constants.splitDelim");
  assertString(fixture.constants.groupDelim, "segmentation.constants.groupDelim");

  assertArray(fixture.splitText, "segmentation.splitText");
  assertUniqueIds(fixture.splitText, "segmentation.splitText");
  fixture.splitText.forEach((item, index) => {
    const where = `segmentation.splitText[${index}]`;
    assertString(item.description, `${where}.description`);
    assertStringOrNull(item.input, `${where}.input`);
    assertStringArray(item.expected, `${where}.expected`);
    validateKnownDivergence(item.knownDivergence, `${where}.knownDivergence`);
  });

  assertArray(fixture.diffParagraphs, "segmentation.diffParagraphs");
  assertUniqueIds(fixture.diffParagraphs, "segmentation.diffParagraphs");
  fixture.diffParagraphs.forEach((item, index) => {
    const where = `segmentation.diffParagraphs[${index}]`;
    assertString(item.description, `${where}.description`);
    assertString(item.oldContent, `${where}.oldContent`, { allowEmpty: true });
    assertString(item.newContent, `${where}.newContent`, { allowEmpty: true });
    assertObject(item.expected, `${where}.expected`);
    assertStringArray(item.expected.deleted, `${where}.expected.deleted`);
    assertStringArray(item.expected.created, `${where}.expected.created`);
    validateKnownDivergence(item.knownDivergence, `${where}.knownDivergence`);
  });

  assertArray(fixture.processSegment, "segmentation.processSegment");
  assertUniqueIds(fixture.processSegment, "segmentation.processSegment");
  fixture.processSegment.forEach((item, index) => {
    const where = `segmentation.processSegment[${index}]`;
    assertString(item.description, `${where}.description`);
    assertString(item.segment, `${where}.segment`, { allowEmpty: true });
    assertString(item.fileName, `${where}.fileName`);

    assertObject(item.expected, `${where}.expected`);
    assertBoolean(item.expected.indexed, `${where}.expected.indexed`);
    if (item.expected.indexed) {
      assertString(item.expected.embeddedText, `${where}.expected.embeddedText`);
      validateIndexedEntry(item.expected.insert, `${where}.expected.insert`);
      assertString(
        item.expected.insert.parent,
        `${where}.expected.insert.parent`,
      );
      if (item.expected.insert.parent !== item.fileName) {
        fail(`${where}.expected.insert.parent`, "must equal fileName");
      }
    } else {
      if (item.expected.embeddedText !== null) {
        fail(`${where}.expected.embeddedText`, "must be null when not indexed");
      }
      if (item.expected.insert !== null) {
        fail(`${where}.expected.insert`, "must be null when not indexed");
      }
    }
    validateKnownDivergence(item.knownDivergence, `${where}.knownDivergence`);
  });

  assertArray(fixture.indexPaths, "segmentation.indexPaths");
  assertUniqueIds(fixture.indexPaths, "segmentation.indexPaths");
  fixture.indexPaths.forEach((item, index) => {
    const where = `segmentation.indexPaths[${index}]`;
    assertString(item.description, `${where}.description`);
    assertString(item.content, `${where}.content`, { allowEmpty: true });
    assertObject(item.expectedLegacy, `${where}.expectedLegacy`);

    assertArray(
      item.expectedLegacy.fullIndexEntries,
      `${where}.expectedLegacy.fullIndexEntries`,
    );
    item.expectedLegacy.fullIndexEntries.forEach((entry, entryIndex) => {
      validateIndexedEntry(
        entry,
        `${where}.expectedLegacy.fullIndexEntries[${entryIndex}]`,
      );
    });

    assertObject(item.expectedLegacy.liveDiff, `${where}.expectedLegacy.liveDiff`);
    assertStringArray(
      item.expectedLegacy.liveDiff.deleted,
      `${where}.expectedLegacy.liveDiff.deleted`,
    );
    assertStringArray(
      item.expectedLegacy.liveDiff.created,
      `${where}.expectedLegacy.liveDiff.created`,
    );

    assertArray(
      item.expectedLegacy.liveReconcileEntries,
      `${where}.expectedLegacy.liveReconcileEntries`,
    );
    item.expectedLegacy.liveReconcileEntries.forEach((entry, entryIndex) => {
      validateIndexedEntry(
        entry,
        `${where}.expectedLegacy.liveReconcileEntries[${entryIndex}]`,
      );
    });
    validateKnownDivergence(item.knownDivergence, `${where}.knownDivergence`);
  });
}

function validateReadDirEntry(value, where, directory) {
  assertObject(value, where);
  assertString(value.name, `${where}.name`);
  assertString(value.path, `${where}.path`);
  if (value.path !== `${directory}/${value.name}`) {
    fail(`${where}.path`, "expected directory + '/' + name");
  }
  assertIsoDate(value.createdTime, `${where}.createdTime`);
  assertIsoDate(value.modifiedTime, `${where}.modifiedTime`);
  assertBoolean(value.isDir, `${where}.isDir`);
}

function expectedReadDirEntries(fixture, directory, descending) {
  const entries = fixture.virtualTree[directory]
    .filter((entry) => {
      if (entry.name.startsWith(".")) return false;
      const extension = entry.name.split(".").pop();
      return entry.isDir || extension === "txt" || extension === "md";
    })
    .map((entry) => {
      const title = entry.name.split(".")[0];
      const parsedTitle = new Date(title);
      const createdTime = Number.isNaN(parsedTitle.getTime())
        ? entry.birthtime
        : parsedTitle.toISOString();

      return {
        name: entry.name,
        path: `${directory}/${entry.name}`,
        createdTime,
        modifiedTime: entry.mtime,
        isDir: entry.isDir,
      };
    });

  return entries.sort((a, b) => {
    if (a.isDir && !b.isDir) return -1;
    if (!a.isDir && b.isDir) return 1;
    const timeDifference =
      Date.parse(a.createdTime) - Date.parse(b.createdTime);
    return descending ? -timeDifference : timeDifference;
  });
}

export function validateTreeListingFixture(fixture) {
  assertObject(fixture, "treeListing");
  assertSchemaVersion(fixture.schemaVersion, "treeListing.schemaVersion");
  assertString(fixture.generator, "treeListing.generator");
  assertString(fixture.legacySource, "treeListing.legacySource");

  assertObject(fixture.virtualTree, "treeListing.virtualTree");
  const directories = Object.entries(fixture.virtualTree);
  if (directories.length === 0) fail("treeListing.virtualTree", "expected directories");
  for (const [directory, entries] of directories) {
    assertArray(entries, `treeListing.virtualTree[${JSON.stringify(directory)}]`);
    const names = new Set();
    entries.forEach((entry, index) => {
      const where = `treeListing.virtualTree[${JSON.stringify(directory)}][${index}]`;
      assertObject(entry, where);
      assertString(entry.name, `${where}.name`);
      if (names.has(entry.name)) fail(`${where}.name`, "duplicate virtual entry");
      names.add(entry.name);
      assertBoolean(entry.isDir, `${where}.isDir`);
      assertIsoDate(entry.birthtime, `${where}.birthtime`);
      assertIsoDate(entry.mtime, `${where}.mtime`);
    });
  }

  assertArray(fixture.cases, "treeListing.cases");
  assertUniqueIds(fixture.cases, "treeListing.cases");
  fixture.cases.forEach((item, index) => {
    const where = `treeListing.cases[${index}]`;
    assertString(item.description, `${where}.description`);
    assertString(item.directory, `${where}.directory`);
    if (!Object.hasOwn(fixture.virtualTree, item.directory)) {
      fail(`${where}.directory`, "must reference a virtualTree directory");
    }
    if (item.descending !== null) {
      assertBoolean(item.descending, `${where}.descending`);
    }
    assertArray(item.expected, `${where}.expected`);
    item.expected.forEach((entry, entryIndex) => {
      validateReadDirEntry(entry, `${where}.expected[${entryIndex}]`, item.directory);
      if (entry.name.startsWith(".")) {
        fail(`${where}.expected[${entryIndex}].name`, "hidden entries are filtered out");
      }
      const extension = entry.name.split(".").pop();
      if (!entry.isDir && extension !== "txt" && extension !== "md") {
        fail(
          `${where}.expected[${entryIndex}].name`,
          "only .txt/.md files and directories are listed",
        );
      }
    });

    // Directories sort first; within each group createdAt sorts by direction.
    let sawFile = false;
    let previousIsDir = null;
    let previousTime = null;
    const descending = item.descending === true;
    for (const [entryIndex, entry] of item.expected.entries()) {
      const entryWhere = `${where}.expected[${entryIndex}]`;
      if (!entry.isDir) sawFile = true;
      else if (sawFile) fail(entryWhere, "directories must sort before files");
      if (entry.isDir !== previousIsDir) {
        previousIsDir = entry.isDir;
        previousTime = null;
      }
      const created = Date.parse(entry.createdTime);
      if (previousTime !== null) {
        const wrongOrder = descending ? created > previousTime : created < previousTime;
        if (wrongOrder) fail(entryWhere, "createdTime sort order is wrong");
      }
      previousTime = created;
    }

    const derivedEntries = expectedReadDirEntries(
      fixture,
      item.directory,
      descending,
    );
    if (item.expected.length !== derivedEntries.length) {
      fail(
        `${where}.expected`,
        `expected ${derivedEntries.length} entries derived from virtualTree`,
      );
    }
    for (const [entryIndex, derivedEntry] of derivedEntries.entries()) {
      const actualEntry = item.expected[entryIndex];
      for (const key of [
        "name",
        "path",
        "createdTime",
        "modifiedTime",
        "isDir",
      ]) {
        if (actualEntry[key] !== derivedEntry[key]) {
          fail(
            `${where}.expected[${entryIndex}].${key}`,
            `does not match the entry derived from virtualTree (expected ${JSON.stringify(derivedEntry[key])})`,
          );
        }
      }
    }
  });

  assertArray(fixture.titleCases, "treeListing.titleCases");
  assertUniqueIds(fixture.titleCases, "treeListing.titleCases");
  fixture.titleCases.forEach((item, index) => {
    const where = `treeListing.titleCases[${index}]`;
    assertString(item.fileName, `${where}.fileName`);
    assertString(item.expectedTitle, `${where}.expectedTitle`, { allowEmpty: true });
    if (item.expectedTitle !== item.fileName.split(".")[0]) {
      fail(`${where}.expectedTitle`, "expected title before the first dot");
    }
  });
}

function loadCorpusBlocks(corpusRoot, noteRelativePath, where) {
  assertString(noteRelativePath, where);
  if (
    path.isAbsolute(noteRelativePath) ||
    noteRelativePath.split("/").includes("..") ||
    !noteRelativePath.endsWith(".md") && !noteRelativePath.endsWith(".txt")
  ) {
    fail(where, "expected a safe relative .txt/.md note path");
  }
  const fullPath = path.join(corpusRoot, noteRelativePath);
  let realCorpusRoot;
  let realNotePath;
  try {
    realCorpusRoot = fs.realpathSync(corpusRoot);
    realNotePath = fs.realpathSync(fullPath);
  } catch (error) {
    if (error.code === "ENOENT") {
      fail(where, `corpus note does not exist: ${noteRelativePath}`);
    }
    throw error;
  }
  const relative = path.relative(realCorpusRoot, realNotePath);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    fail(where, "note path escapes the corpus root");
  }

  const content = fs.readFileSync(realNotePath, "utf8");
  return canonicalBlocks(content);
}

export function validateQueriesFixture(
  fixture,
  { corpusRoot = FIXTURE_FILES.corpusRoot } = {},
) {
  assertObject(fixture, "queries");
  assertSchemaVersion(fixture.schemaVersion, "queries.schemaVersion");
  assertString(fixture.corpusRoot, "queries.corpusRoot");
  if (fixture.corpusRoot !== "corpus") {
    fail("queries.corpusRoot", 'expected "corpus"');
  }

  assertArray(fixture.queries, "queries.queries");
  if (fixture.queries.length === 0) fail("queries.queries", "expected at least one query");
  assertUniqueIds(fixture.queries, "queries.queries");

  const blocksCache = new Map();
  fixture.queries.forEach((item, index) => {
    const where = `queries.queries[${index}]`;
    assertString(item.kind, `${where}.kind`);
    if (!QUERY_KINDS.has(item.kind)) {
      fail(`${where}.kind`, `expected one of ${[...QUERY_KINDS].join(", ")}`);
    }
    assertString(item.query, `${where}.query`);
    assertArray(item.expectedRelevant, `${where}.expectedRelevant`);
    if (item.kind === "irrelevant" && item.expectedRelevant.length !== 0) {
      fail(`${where}.expectedRelevant`, "irrelevant queries must have no expected blocks");
    }
    if (item.kind !== "irrelevant" && item.expectedRelevant.length === 0) {
      fail(`${where}.expectedRelevant`, "expected at least one relevant block");
    }

    item.expectedRelevant.forEach((reference, refIndex) => {
      const refWhere = `${where}.expectedRelevant[${refIndex}]`;
      assertObject(reference, refWhere);
      assertString(reference.note, `${refWhere}.note`);
      const noteKey = reference.note;
      if (!blocksCache.has(noteKey)) {
        blocksCache.set(
          noteKey,
          loadCorpusBlocks(corpusRoot, noteKey, `${refWhere}.note`),
        );
      }
      const blocks = blocksCache.get(noteKey);
      assertString(reference.blockText, `${refWhere}.blockText`);
      if (!blocks.includes(reference.blockText)) {
        fail(
          `${refWhere}.blockText`,
          `not a canonical non-comment block in ${reference.note}`,
        );
      }
    });
  });
}

export function readFixture(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function validateCheckedInFixtures() {
  const segmentation = readFixture(FIXTURE_FILES.segmentation);
  validateSegmentationFixture(segmentation);

  const treeListing = readFixture(FIXTURE_FILES.treeListing);
  validateTreeListingFixture(treeListing);

  const queries = readFixture(FIXTURE_FILES.queries);
  validateQueriesFixture(queries, { corpusRoot: FIXTURE_FILES.corpusRoot });

  return { segmentation, treeListing, queries };
}
