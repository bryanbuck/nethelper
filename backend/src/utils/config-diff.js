const Diff = require('diff');

/**
 * Unified diff of two configuration texts, with line counts.
 * Shared by device backups, cloud-scope backups and config drift.
 *
 * @param {{ timeoutMs?: number }} [options] - give up after this long: two
 *   large configs with little in common can take minutes, on the event loop
 * @returns {{ patch: string, additions: number, deletions: number }|null}
 *   null only when timeoutMs ran out
 */
function unifiedDiff(fromLabel, toLabel, fromText, toText, { timeoutMs } = {}) {
  const parsed = Diff.structuredPatch(fromLabel, toLabel, fromText, toText, undefined, undefined, {
    ...(timeoutMs && { timeout: timeoutMs }),
  });
  if (!parsed) return null;

  let additions = 0;
  let deletions = 0;
  for (const line of parsed.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { patch: Diff.formatPatch(parsed), additions, deletions };
}

module.exports = { unifiedDiff };
