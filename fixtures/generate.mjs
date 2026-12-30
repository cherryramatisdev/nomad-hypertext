#!/usr/bin/env node
/**
 * Generate the legacy behavior fixtures checked into this directory.
 *
 * The script executes the unmodified legacy JavaScript:
 *   - `splitText` from `src/lib/splitFunction.js`
 *   - `diffParagraphs` from `src/lib/index.js`
 *   - `processSegment` from `appDB.cjs` (loaded with stubbed Electron/Orama/
 *     embedding dependencies; the function source itself is untouched and only
 *     exposed by appending an export to the in-memory module copy)
 *   - the `read-dir` IPC handler from `main.cjs` (loaded with stubbed Electron/
 *     logging/appDB/settings and a deterministic virtual `fs`)
 *
 * Output is deterministic: no wall-clock timestamps, randomness or machine
 * paths are recorded. Run with `--check` to verify checked-in goldens match.
 */
import fs from "node:fs";
import Module, { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const SEGMENTATION_FILE = path.join(HERE, "segmentation.json");
const TREE_FILE = path.join(HERE, "tree-listing.json");

const FIXTURE_FILE_NAME = "/virtual/notes/fixture.md";
const VIRTUAL_ROOT = "/notes";

const noopLog = new Proxy(() => undefined, {
  get: () => noopLog,
});

let hooksRegistered = false;
function ensureLegacyEsmResolution() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  // `src/lib/index.js` uses the Vite-style extensionless import
  // `./splitFunction`, which Node's ESM resolver rejects. Resolve it to the
  // real file so the unmodified legacy module can be imported.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        specifier === "./splitFunction" &&
        typeof context.parentURL === "string" &&
        context.parentURL.endsWith("/src/lib/index.js")
      ) {
        return nextResolve("./splitFunction.js", context);
      }
      return nextResolve(specifier, context);
    },
  });
}

async function loadLegacyEsModules() {
  ensureLegacyEsmResolution();
  const splitModule = await import(
    pathToFileURL(path.join(REPO_ROOT, "src/lib/splitFunction.js")).href
  );
  const indexModule = await import(
    pathToFileURL(path.join(REPO_ROOT, "src/lib/index.js")).href
  );
  return {
    GROUP_DELIM: splitModule.GROUP_DELIM,
    SPLIT_DELIM: splitModule.SPLIT_DELIM,
    splitText: splitModule.splitText,
    diffParagraphs: indexModule.diffParagraphs,
  };
}

function loadLegacyAppDbProcessSegment(groupDelim) {
  const appDbPath = path.join(REPO_ROOT, "appDB.cjs");
  const originalSource = fs.readFileSync(appDbPath, "utf8");
  const probeSource =
    `${originalSource}\n` +
    "module.exports.__fixtureProbe = {\n" +
    "  processSegment,\n" +
    "  setGroupDelim(value) { GROUP_DELIM = value; },\n" +
    "};\n";

  const state = { embeddedText: null, inserted: [] };

  const oramaMock = {
    create: async () => ({}),
    count: async () => 0,
    insert: async (_db, entry) => {
      state.inserted.push(entry);
      return `fixture-doc-${state.inserted.length}`;
    },
    searchVector: async () => ({ hits: [] }),
    search: async () => ({ hits: [] }),
    removeMultiple: async () => {},
    getByID: async () => null,
    updateMultiple: async () => {},
    update: async () => {},
  };

  const getEmbeddingMock = async (text) => {
    state.embeddedText = text;
    return [0];
  };

  const settingsMock = {
    GET_SETTINGS_FILE: () => "/virtual-user-data/notes",
    SET_SETTINGS_FILE: () => {},
    LAST_FETCHED_DATE_FILE: "/virtual-user-data/.lastFetchedDate.txt",
    NOTE_DIR_FILE: "/virtual-user-data/.noteDir.txt",
    GET_APP_DIR: () => "/virtual-user-data",
  };

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (parent?.filename === appDbPath) {
      if (request === "@orama/orama") return oramaMock;
      if (request === "./appEmbeddings.cjs") return getEmbeddingMock;
      if (request === "electron") return { app: { getPath: () => "/virtual-user-data" } };
      if (request === "electron-log") return noopLog;
      if (request === "./settings.cjs") return settingsMock;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  const legacyModule = new Module(appDbPath, null);
  legacyModule.filename = appDbPath;
  legacyModule.paths = Module._nodeModulePaths(path.dirname(appDbPath));
  const originalConsoleLog = console.log;
  console.log = () => {};
  try {
    legacyModule._compile(probeSource, appDbPath);
  } finally {
    Module._load = originalLoad;
    console.log = originalConsoleLog;
  }

  // `initDB` normally assigns GROUP_DELIM from splitFunction.js before any
  // processSegment call; replicate that initialization without opening a DB.
  legacyModule.exports.__fixtureProbe.setGroupDelim(groupDelim);

  return {
    async runProcessSegment(segment, fileName) {
      state.embeddedText = null;
      state.inserted.length = 0;
      await legacyModule.exports.__fixtureProbe.processSegment(segment, fileName);
      const inserted = state.inserted[0] ?? null;
      return {
        indexed: inserted !== null,
        embeddedText: state.embeddedText,
        insert: inserted
          ? {
              parent: inserted.parent,
              content: inserted.content,
              tags: inserted.tags,
            }
          : null,
      };
    },
  };
}

function createLegacyReadDirProbe() {
  const mainPath = path.join(REPO_ROOT, "main.cjs");
  let virtualDirectories = new Map();
  const handlers = {};
  let readyCallback = null;

  const virtualFs = {
    promises: {
      readdir: async (directoryPath) => {
        const entries = virtualDirectories.get(directoryPath);
        if (!entries) {
          throw new Error(`missing virtual directory: ${directoryPath}`);
        }
        return entries.map((entry) => entry.name);
      },
    },
    statSync: (filePath) => {
      const directoryPath = path.posix.dirname(filePath);
      const name = path.posix.basename(filePath);
      const entries = virtualDirectories.get(directoryPath) ?? [];
      const entry = entries.find((candidate) => candidate.name === name);
      if (!entry) {
        throw new Error(`missing virtual entry: ${filePath}`);
      }
      return {
        isDirectory: () => entry.isDir,
        birthtime: new Date(entry.birthtime),
        mtime: new Date(entry.mtime),
      };
    },
  };

  const electronMock = {
    app: {
      on(event, callback) {
        if (event === "ready") readyCallback = callback;
      },
      getPath: () => "/virtual-user-data",
    },
    BrowserWindow: class {
      loadURL() {}
      on() {}
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    },
    ipcMain: {
      handle(channel, handler) {
        handlers[channel] = handler;
      },
    },
    shell: {
      showItemInFolder() {},
      openExternal() {},
    },
  };

  const appDbStub = new Proxy(
    {},
    {
      get: () => async () => {},
    },
  );

  const settingsStub = {
    GET_SETTINGS_FILE: () => null,
    SET_SETTINGS_FILE: () => {},
    GET_APP_DIR: () => "/virtual-user-data",
    NOTE_DIR_FILE: "/virtual-user-data/.noteDir.txt",
    LAST_FETCHED_DATE_FILE: "/virtual-user-data/.lastFetchedDate.txt",
  };

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (parent?.filename === mainPath) {
      if (request === "electron") return electronMock;
      if (request === "fs") return virtualFs;
      if (request === "./appDB.cjs") return appDbStub;
      if (request === "electron-log") return noopLog;
      if (request === "./settings.cjs") return settingsStub;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const require = createRequire(import.meta.url);
    require(mainPath);
  } finally {
    Module._load = originalLoad;
  }

  if (typeof readyCallback !== "function") {
    throw new Error("legacy main.cjs did not register an app ready callback");
  }

  return {
    async initialize() {
      await readyCallback();
      if (typeof handlers["read-dir"] !== "function") {
        throw new Error("legacy main.cjs did not register the read-dir handler");
      }
    },
    setVirtualTree(tree) {
      virtualDirectories = new Map(
        Object.entries(tree).map(([directory, entries]) => [directory, entries]),
      );
    },
    async readDir(directory, { descending, omitDescending = false }) {
      const result = omitDescending
        ? await handlers["read-dir"](null, directory)
        : await handlers["read-dir"](null, directory, descending);
      // Fixtures are JSON, so Date values are recorded as ISO-8601 strings.
      return JSON.parse(JSON.stringify(result));
    },
  };
}

let legacyAppDb;
let legacyReadDir;

async function getLegacyHarness() {
  const legacy = await loadLegacyEsModules();
  legacyAppDb ??= loadLegacyAppDbProcessSegment(legacy.GROUP_DELIM);
  if (!legacyReadDir) {
    legacyReadDir = createLegacyReadDirProbe();
    await legacyReadDir.initialize();
  }
  return { legacy, appDb: legacyAppDb, readDir: legacyReadDir };
}

const VIRTUAL_TREE = {
  [VIRTUAL_ROOT]: [
    {
      name: ".hidden.md",
      isDir: false,
      birthtime: "2019-01-01T00:00:00.000Z",
      mtime: "2024-01-01T00:00:00.000Z",
    },
    {
      name: ".git",
      isDir: true,
      birthtime: "2019-01-02T00:00:00.000Z",
      mtime: "2024-01-02T00:00:00.000Z",
    },
    {
      name: "2024-01-15.md",
      isDir: false,
      birthtime: "2018-02-03T04:05:06.000Z",
      mtime: "2024-02-01T10:00:00.000Z",
    },
    {
      name: "2023-12-31.meeting.notes.md",
      isDir: false,
      birthtime: "2018-03-04T05:06:07.000Z",
      mtime: "2024-01-05T09:30:00.000Z",
    },
    {
      name: "2024-06-01",
      isDir: true,
      birthtime: "2018-04-05T06:07:08.000Z",
      mtime: "2024-06-01T12:00:00.000Z",
    },
    {
      name: "archive",
      isDir: true,
      birthtime: "2022-05-01T00:00:00.000Z",
      mtime: "2023-02-02T00:00:00.000Z",
    },
    {
      name: "projects.v2",
      isDir: true,
      birthtime: "2023-03-03T00:00:00.000Z",
      mtime: "2024-03-03T00:00:00.000Z",
    },
    {
      name: "plain-note.md",
      isDir: false,
      birthtime: "2021-07-04T12:00:00.000Z",
      mtime: "2024-04-04T13:00:00.000Z",
    },
    {
      name: "draft.v1.txt",
      isDir: false,
      birthtime: "2025-02-02T08:30:00.000Z",
      mtime: "2025-02-02T08:31:00.000Z",
    },
    {
      name: "journal.txt",
      isDir: false,
      birthtime: "2020-01-01T00:00:00.000Z",
      mtime: "2024-05-05T00:00:00.000Z",
    },
    {
      name: "notes.backup.md",
      isDir: false,
      birthtime: "2020-06-06T00:00:00.000Z",
      mtime: "2024-06-06T00:00:00.000Z",
    },
    {
      name: "NOTES.MD",
      isDir: false,
      birthtime: "2017-01-01T00:00:00.000Z",
      mtime: "2024-07-07T00:00:00.000Z",
    },
    {
      name: "diagram.png",
      isDir: false,
      birthtime: "2017-01-02T00:00:00.000Z",
      mtime: "2024-07-08T00:00:00.000Z",
    },
    {
      name: "README",
      isDir: false,
      birthtime: "2017-01-03T00:00:00.000Z",
      mtime: "2024-07-09T00:00:00.000Z",
    },
  ],
};

const TITLE_CASE_NAMES = [
  ["title-single-dot", "2024-01-15.md"],
  ["title-multiple-dots", "2023-12-31.meeting.notes.md"],
  ["title-non-date", "draft.v1.txt"],
  ["title-no-dot", "README"],
  ["title-dot-at-start", ".hidden.md"],
];

function makeLongGroupInput() {
  const words = Array.from({ length: 600 }, (_, index) => `token${index}`);
  return `~\n${words.join("\n")}\n~`;
}

export async function buildFixtures() {
  const { legacy, appDb, readDir } = await getLegacyHarness();
  const { splitText, diffParagraphs, GROUP_DELIM, SPLIT_DELIM } = legacy;

  const splitTextCases = [
    {
      id: "split-lines",
      description: "Each non-empty line is its own raw segment.",
      input: "alpha\nbeta\ngamma",
      expected: splitText("alpha\nbeta\ngamma"),
    },
    {
      id: "split-empty-lines",
      description:
        "Empty and whitespace-only lines are preserved by splitText; processSegment skips them later.",
      input: "alpha\n\n   \nbeta\n",
      expected: splitText("alpha\n\n   \nbeta\n"),
    },
    {
      id: "split-closed-group",
      description:
        "A closed ~ group emits the opening marker, one joined block, then the closing marker.",
      input: "before\n~\ngrouped one\ngrouped two\n~\nafter",
      expected: splitText("before\n~\ngrouped one\ngrouped two\n~\nafter"),
    },
    {
      id: "split-unclosed-group",
      description:
        "An unclosed ~ group flushes buffered lines as separate segments after the marker.",
      input: "before\n~\ngrouped one\ngrouped two",
      expected: splitText("before\n~\ngrouped one\ngrouped two"),
    },
    {
      id: "split-duplicates",
      description: "splitText keeps duplicate lines; diffParagraphs deduplicates later.",
      input: "same\nsame\nother\nsame",
      expected: splitText("same\nsame\nother\nsame"),
    },
    {
      id: "split-whitespace",
      description: "splitText keeps surrounding whitespace and does not trim segments.",
      input: "  padded  \n\t tabbed \t",
      expected: splitText("  padded  \n\t tabbed \t"),
    },
    {
      id: "split-whitespace-tilde",
      description: "A marker line is recognized when its trimmed value equals ~.",
      input: "alpha\n  ~  \ninside\n\t~\t\nbeta",
      expected: splitText("alpha\n  ~  \ninside\n\t~\t\nbeta"),
    },
    {
      id: "split-over-512-token-group",
      description:
        "A closed group longer than 512 tokens is still emitted as one joined block (model truncation is preserved in v1).",
      input: makeLongGroupInput(),
      expected: splitText(makeLongGroupInput()),
    },
    {
      id: "split-null-input",
      description: "splitText treats null as an empty list.",
      input: null,
      expected: splitText(null),
    },
  ];

  const diffCases = [
    {
      id: "diff-lines",
      description: "Basic add/delete of lines using set membership on raw segments.",
      oldContent: "alpha\nbeta",
      newContent: "beta\ngamma",
      expected: diffParagraphs("alpha\nbeta", "beta\ngamma"),
    },
    {
      id: "diff-comment-add",
      description: "Adding a leading // block is ignored by the live diff.",
      oldContent: "visible",
      newContent: "visible\n// hidden",
      expected: diffParagraphs("visible", "visible\n// hidden"),
    },
    {
      id: "diff-comment-remove",
      description:
        "Removing a leading // block reports the old comment as deleted because the old side is not filtered.",
      oldContent: "visible\n// hidden",
      newContent: "visible",
      expected: diffParagraphs("visible\n// hidden", "visible"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation never indexes // comments, so removing an old comment produces no diff.",
        expectedTarget: {
          deleted: [],
          created: [],
        },
      },
    },
    {
      id: "diff-plain-to-comment",
      description: "Turning a plain block into a comment deletes the plain version and creates nothing.",
      oldContent: "note",
      newContent: "// note",
      expected: diffParagraphs("note", "// note"),
    },
    {
      id: "diff-comment-to-plain",
      description: "Turning a comment into a plain block deletes the old comment and creates the plain text.",
      oldContent: "// note",
      newContent: "note",
      expected: diffParagraphs("// note", "note"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation excludes the old // comment and indexes the new plain block, so nothing is deleted and \"note\" is created.",
        expectedTarget: {
          deleted: [],
          created: ["note"],
        },
      },
    },
    {
      id: "diff-indented-comment",
      description:
        "Comment filtering checks startsWith('//') before trimming, so an indented new comment is created.",
      oldContent: "visible",
      newContent: "visible\n  // indented comment",
      expected: diffParagraphs("visible", "visible\n  // indented comment"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation checks trimmed text for // in every path, so indented comments are excluded too.",
        expectedTarget: {
          deleted: [],
          created: [],
        },
      },
    },
    {
      id: "diff-duplicates",
      description:
        "Old and new blocks are deduplicated as sets, so duplicate lines collapse to one diff entry.",
      oldContent: "dup\nunique",
      newContent: "dup\ndup\nnew",
      expected: diffParagraphs("dup\nunique", "dup\ndup\nnew"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target reconciliation keeps duplicate blocks distinct: LCS matches one \"dup\", deletes \"unique\", and creates the extra \"dup\" plus \"new\".",
        expectedTarget: {
          deleted: ["unique"],
          created: ["dup", "new"],
        },
      },
    },
    {
      id: "diff-duplicates-remove-one",
      description: "Removing one of two identical lines produces no diff.",
      oldContent: "dup\ndup",
      newContent: "dup",
      expected: diffParagraphs("dup\ndup", "dup"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target reconciliation gives duplicate blocks distinct identities, so removing one duplicate deletes one block.",
        expectedTarget: {
          deleted: ["dup"],
          created: [],
        },
      },
    },
    {
      id: "diff-whitespace",
      description:
        "Whitespace-only differences compare raw segments, then trim the emitted deleted/created values.",
      oldContent: "  alpha  ",
      newContent: "alpha",
      expected: diffParagraphs("  alpha  ", "alpha"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation compares canonical trimmed text, so whitespace-only differences are not a block change.",
        expectedTarget: {
          deleted: [],
          created: [],
        },
      },
    },
    {
      id: "diff-trailing-blank-line",
      description: "Removing a trailing blank line reports an empty deleted segment.",
      oldContent: "alpha\n",
      newContent: "alpha",
      expected: diffParagraphs("alpha\n", "alpha"),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation ignores empty/whitespace-only blocks, so a trailing blank line is not a block change.",
        expectedTarget: {
          deleted: [],
          created: [],
        },
      },
    },
  ];

  const processSegmentCases = [
    {
      id: "process-trims-and-extracts-tags",
      description: "processSegment trims its input and extracts [[...]] tags before embedding/insert.",
      segment: "  hello [[one]] and [[two]]  ",
      fileName: FIXTURE_FILE_NAME,
      expected: await appDb.runProcessSegment(
        "  hello [[one]] and [[two]]  ",
        FIXTURE_FILE_NAME,
      ),
      knownDivergence: {
        improvement: "IMP-14",
        description:
          "Target v1 stops extracting and storing tags; the trimmed block is still embedded and inserted, but without a tags field.",
        expectedTarget: {
          indexed: true,
          embeddedText: "hello [[one]] and [[two]]",
          insert: {
            parent: FIXTURE_FILE_NAME,
            content: "hello [[one]] and [[two]]",
          },
        },
      },
    },
    {
      id: "process-grouped-block",
      description: "A joined group block is trimmed as one segment.",
      segment: "  grouped one\ngrouped two  ",
      fileName: FIXTURE_FILE_NAME,
      expected: await appDb.runProcessSegment(
        "  grouped one\ngrouped two  ",
        FIXTURE_FILE_NAME,
      ),
    },
    {
      id: "process-skips-empty",
      description: "Whitespace-only segments are skipped before embedding.",
      segment: "   ",
      fileName: FIXTURE_FILE_NAME,
      expected: await appDb.runProcessSegment("   ", FIXTURE_FILE_NAME),
    },
    {
      id: "process-skips-group-delim",
      description: "A trimmed ~ delimiter is skipped before embedding.",
      segment: "  ~  ",
      fileName: FIXTURE_FILE_NAME,
      expected: await appDb.runProcessSegment("  ~  ", FIXTURE_FILE_NAME),
    },
    {
      id: "process-indexes-comment-legacy",
      description:
        "Legacy processSegment does not exclude // comments, so full indexing inserts them (IMP-04 divergence).",
      segment: "// hidden comment",
      fileName: FIXTURE_FILE_NAME,
      expected: await appDb.runProcessSegment("// hidden comment", FIXTURE_FILE_NAME),
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation excludes blocks whose trimmed text starts with // in every path.",
        expectedTarget: {
          indexed: false,
          embeddedText: null,
          insert: null,
        },
      },
    },
  ];

  async function captureIndexedEntries(segments) {
    const entries = [];
    for (const segment of segments) {
      const result = await appDb.runProcessSegment(segment, FIXTURE_FILE_NAME);
      if (result.insert) {
        entries.push({
          content: result.insert.content,
          tags: result.insert.tags,
        });
      }
    }
    return entries;
  }

  async function buildIndexPathCase({
    id,
    description,
    content,
    knownDivergence,
  }) {
    const splitSegments = splitText(content);
    const liveDiff = diffParagraphs("", content);
    return {
      id,
      description,
      content,
      expectedLegacy: {
        fullIndexEntries: await captureIndexedEntries(splitSegments),
        liveDiff,
        liveReconcileEntries: await captureIndexedEntries(liveDiff.created),
      },
      ...(knownDivergence ? { knownDivergence } : {}),
    };
  }

  const indexPaths = [
    await buildIndexPathCase({
      id: "index-comments-full-vs-live",
      description:
        "Full indexing indexes // comments while the live diff excludes new comment blocks.",
      content: "visible\n// hidden\n\n~\nfirst line\nsecond line\n~",
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target segmentation excludes comments in every path, so both paths yield the same non-comment blocks.",
        expectedTarget: {
          fullIndexEntries: [
            { content: "visible" },
            { content: "first line\nsecond line" },
          ],
          liveReconcileEntries: [
            { content: "visible" },
            { content: "first line\nsecond line" },
          ],
        },
      },
    }),
    await buildIndexPathCase({
      id: "index-duplicates-full-vs-live",
      description:
        "Full indexing inserts duplicate blocks twice; the live diff collapses duplicates to one created block.",
      content: "dup\ndup\nunique",
      knownDivergence: {
        improvement: "IMP-04",
        description:
          "Target reconciliation keeps duplicate lines as distinct blocks and produces the same result on full and incremental paths.",
        expectedTarget: {
          fullIndexEntries: [
            { content: "dup" },
            { content: "dup" },
            { content: "unique" },
          ],
          liveReconcileEntries: [
            { content: "dup" },
            { content: "dup" },
            { content: "unique" },
          ],
        },
      },
    }),
  ];

  const segmentation = {
    schemaVersion: 1,
    generator: "fixtures/generate.mjs",
    legacySources: {
      splitText: "src/lib/splitFunction.js (splitText)",
      diffParagraphs: "src/lib/index.js (diffParagraphs)",
      processSegment: "appDB.cjs (processSegment)",
    },
    constants: {
      splitDelim: SPLIT_DELIM,
      groupDelim: GROUP_DELIM,
    },
    splitText: splitTextCases,
    diffParagraphs: diffCases,
    processSegment: processSegmentCases,
    indexPaths,
  };

  readDir.setVirtualTree(VIRTUAL_TREE);

  const treeListing = {
    schemaVersion: 1,
    generator: "fixtures/generate.mjs",
    legacySource: "main.cjs read-dir IPC handler (main.cjs:59-90)",
    virtualTree: VIRTUAL_TREE,
    cases: [
      {
        id: "read-dir-ascending-default",
        description:
          "Handler called without the descending argument (defaults to false): dirs first, then ascending created time.",
        directory: VIRTUAL_ROOT,
        descending: null,
        expected: await readDir.readDir(VIRTUAL_ROOT, {
          descending: false,
          omitDescending: true,
        }),
      },
      {
        id: "read-dir-descending",
        description:
          "Handler called with descending=true: dirs still first, newest created time first within each group.",
        directory: VIRTUAL_ROOT,
        descending: true,
        expected: await readDir.readDir(VIRTUAL_ROOT, {
          descending: true,
        }),
      },
    ],
    titleCases: TITLE_CASE_NAMES.map(([id, fileName]) => ({
      id,
      fileName,
      expectedTitle: fileName.split(".")[0],
    })),
  };

  return {
    segmentation,
    treeListing,
    serialized: {
      "segmentation.json": `${JSON.stringify(segmentation, null, 2)}\n`,
      "tree-listing.json": `${JSON.stringify(treeListing, null, 2)}\n`,
    },
  };
}

async function main() {
  const check = process.argv.includes("--check");
  const { serialized } = await buildFixtures();
  const outputs = [
    [SEGMENTATION_FILE, serialized["segmentation.json"]],
    [TREE_FILE, serialized["tree-listing.json"]],
  ];

  if (check) {
    let stale = false;
    for (const [filePath, expected] of outputs) {
      const actual = fs.existsSync(filePath)
        ? fs.readFileSync(filePath, "utf8")
        : null;
      if (actual !== expected) {
        stale = true;
        console.error(`fixture is out of date: ${path.relative(REPO_ROOT, filePath)}`);
      }
    }
    if (stale) {
      console.error("run `node fixtures/generate.mjs` to regenerate fixtures");
      process.exitCode = 1;
      return;
    }
    console.log("fixtures match the legacy generator output");
    return;
  }

  for (const [filePath, content] of outputs) {
    fs.writeFileSync(filePath, content);
    console.log(`wrote ${path.relative(REPO_ROOT, filePath)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
