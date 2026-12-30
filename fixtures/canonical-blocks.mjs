/**
 * Frozen canonical-block rules for validating query labels against the corpus.
 *
 * This is a small, local copy of the legacy `splitText` grouping rules plus
 * the canonical block filters used by `fixtures/validate.mjs`. It intentionally
 * has no dependency on the legacy source files so the checked-in fixtures stay
 * validatable after `src/lib/splitFunction.js` and the other legacy modules are
 * removed.
 */

const SPLIT_DELIM = "\n";
const GROUP_DELIM = "~";

/**
 * Split note content into canonical non-comment blocks.
 *
 * Mirrors legacy `splitText` semantics (split on `\n`; `~` marker lines open
 * and close a group whose lines are joined back with `\n`; an unclosed group
 * flushes its buffered lines separately), then trims each segment and drops
 * empty/whitespace blocks, `~` marker lines and `//` comment blocks.
 *
 * @param {string|null|undefined} text
 * @returns {string[]}
 */
export function canonicalBlocks(text) {
  if (text === null || text === undefined) return [];

  const segments = [];
  let processingGroup = false;
  let buffer = [];

  for (const line of text.split(SPLIT_DELIM)) {
    if (line.trim() === GROUP_DELIM) {
      if (processingGroup) {
        processingGroup = false;
        segments.push(buffer.join(SPLIT_DELIM));
        segments.push(line);
        buffer = [];
      } else {
        processingGroup = true;
        segments.push(line);
      }
    } else if (processingGroup) {
      buffer.push(line);
    } else {
      segments.push(line);
    }
  }

  if (processingGroup) {
    segments.push(...buffer);
  }

  return segments
    .map((segment) => segment.trim())
    .filter(
      (segment) =>
        segment.length > 0 &&
        segment !== GROUP_DELIM &&
        !segment.startsWith("//"),
    );
}
