/**
 * How many items of a one-line list fit in `available` pixels, keeping room
 * for a "+N" marker whenever some are left out. At least one is always shown
 * (the caller truncates it when even that doesn't fit).
 *
 * @param {number[]} widths   each item's natural width, in order
 * @param {number} moreWidth  the "+N" marker's width (measure the widest N)
 * @param {number} gap        space between neighbours, marker included
 * @param {number} available  the room the list has
 */
export function fitCount (widths, moreWidth, gap, available) {
  let used = 0
  let n = 0
  for (; n < widths.length; n++) {
    const next = used + (n ? gap : 0) + widths[n]
    const left = widths.length - n - 1
    // Half a pixel of slack: measured widths are fractional
    if (next + (left ? gap + moreWidth : 0) > available + 0.5) break
    used = next
  }
  return Math.max(Math.min(1, widths.length), n)
}
