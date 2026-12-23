/**
 * Which cloud integration speaks for a device several of them list.
 *
 * A device moved between two accounts of one cloud can stay in the old
 * account's inventory, as offline. If every account wrote what it lists, each
 * sync would flip the device offline and online, with an alert each time, and
 * its owner would be whichever came last.
 */

const isOnline = (listing) => listing.status === 'online';

/**
 * @param {Array<{ id: string, devices: Object[] }>} reads - each integration read in this sync and what it lists
 * @param {Map<string, string>} ownerOf - serial -> the integration that owns the device now
 * @param {Set<string>} unread - active integrations this sync did not (or could not) read
 * @returns {Map<string, string|null>} serial -> the integration to take it from; null = leave the device as it is
 */
function chooseListings(reads, ownerOf, unread = new Set()) {
  const listed = new Map(); // serial -> [{ id, status }]
  for (const { id, devices } of reads) {
    for (const { serial, status } of devices) {
      if (!serial) continue;
      if (!listed.has(serial)) listed.set(serial, []);
      listed.get(serial).push({ id, status });
    }
  }
  const chosen = new Map();
  for (const [serial, listings] of listed) {
    const owner = ownerOf.get(serial);
    // A device is connected to one account at a time: the one that sees it online.
    const online = listings.filter(isOnline);
    if (!online.length && unread.has(owner)) {
      chosen.set(serial, null); // its owner wasn't asked, and may well see it online
      continue;
    }
    const from = online.length ? online : listings;
    chosen.set(serial, (from.find((l) => l.id === owner) || from[from.length - 1]).id);
  }
  return chosen;
}

module.exports = { chooseListings };
