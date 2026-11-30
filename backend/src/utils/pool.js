/**
 * Run fn over items with at most `limit` in flight. Resolves, in the items'
 * order, to what Promise.allSettled would give: `{ status: 'fulfilled',
 * value }` or `{ status: 'rejected', reason }`. One item failing never stops
 * the rest.
 */
async function mapPool(items, limit, fn) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await fn(list[index], index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(Number(limit)) || 1, list.length));
  await Promise.all(Array.from({ length: list.length ? workers : 0 }, worker));
  return results;
}

module.exports = { mapPool };
