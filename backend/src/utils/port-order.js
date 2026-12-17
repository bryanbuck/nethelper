'use strict';

/**
 * The order of a switch's ports: as they sit on the device, not as their names spell.
 *
 * Classes: physical ports, then LAGs, then logical interfaces (SVIs, IRB, loopbacks,
 * management). Within a class:
 *  - Junos names (`<type>-<fpc>/<pic>/<port>[:<channel>][.<unit>]`) compare by the
 *    numbers first: an FPC/PIC numbers its ports once whatever the media type, so on an
 *    EX4000-12MP mge-0/0/0..3 come before ge-0/0/4..11. The type only breaks ties.
 *  - Anything else (AOS-CX 1/1/2, Cisco Gi0/1 and Te0/1, AOS-S A1/Trk1) keeps natural
 *    order on the whole name: Cisco reuses a number across types (Gi0/1 and Te0/1 are
 *    two ports on a 3560E), so the type has to stay first there.
 * In a list mixing vendors, Junos names come after the others in their class.
 *
 * Mirrored by frontend/src/utils/port-order.js (parity-tested).
 */

const LAG = /^(lag|ae|po|port-channel|trk|bridge-aggregation)[-\s]?\d/i;
const LOGICAL = /^(irb|vme|em\d|me\d|fxp\d|bme\d|lo\d|loopback|vlan|mgmt|jsrv|vtep|esi|dsc)/i;
const JUNOS = /^([a-z]+)-(\d+)\/(\d+)\/(\d+)(?::(\d+))?(?:\.(\d+))?$/i;

const PHYSICAL = 0;
const LAG_CLASS = 1;
const LOGICAL_CLASS = 2;

const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** @returns {{ cls: number, numbers: number[]|null, unit: number, type: string|null, raw: string }} */
function portSortKey(name) {
  const raw = String(name ?? '').trim();
  let cls = PHYSICAL;
  if (LAG.test(raw)) cls = LAG_CLASS;
  else if (LOGICAL.test(raw)) cls = LOGICAL_CLASS;
  const m = cls === PHYSICAL ? JUNOS.exec(raw) : null;
  if (!m) return { cls, numbers: null, unit: -1, type: null, raw };
  return {
    cls,
    numbers: [Number(m[2]), Number(m[3]), Number(m[4]), m[5] == null ? -1 : Number(m[5])],
    unit: m[6] == null ? -1 : Number(m[6]),
    type: m[1].toLowerCase(),
    raw,
  };
}

function compareKeys(a, b) {
  if (a.cls !== b.cls) return a.cls - b.cls;
  // A list mixing vendors (a neighbor's port column) keeps Junos names together, after
  // the rest, so the order stays consistent (numbers vs. text would not be transitive).
  if (!a.numbers !== !b.numbers) return a.numbers ? 1 : -1;
  if (a.numbers) {
    for (let i = 0; i < a.numbers.length; i += 1) {
      const d = a.numbers[i] - b.numbers[i];
      if (d) return d;
    }
    if (a.unit !== b.unit) return a.unit - b.unit;
    if (a.type !== b.type) return a.type < b.type ? -1 : 1;
  }
  return natural(a.raw, b.raw) || (a.raw < b.raw ? -1 : a.raw > b.raw ? 1 : 0);
}

/** Array.sort comparator over port names (null/undefined sort as ''). */
function comparePorts(a, b) {
  return compareKeys(portSortKey(a), portSortKey(b));
}

module.exports = { comparePorts, portSortKey };
