/**
 * Which switch ports a cloud alarm is about. Pure; used by the Ports view
 * (cloud alarms per port) and the spanning-tree alert (ports a cloud alarm
 * already covers).
 */

const { normalizePortName } = require('../topology/neighbor');

// "port 1/1/25", "interface ge-0/0/3", "ports 24": the port a cloud alarm's
// summary names (Central: "Switch X port 1/1/25 is blocked by STP …").
const ALARM_PORT = /\b(?:port|interface)s?\s+((?:[A-Za-z]{1,20}-?)?\d+(?:\/\d+)*)\b/gi;

/**
 * Port keys a cloud alarm names in its summary or name, or lists in
 * `data.ports` (Meraki: the alert scope's device port).
 */
function alarmPorts(alarm) {
  const keys = new Set();
  for (const text of [alarm.summary, alarm.name]) {
    for (const m of String(text || '').matchAll(ALARM_PORT)) keys.add(normalizePortName(m[1]));
  }
  for (const port of Array.isArray(alarm.data?.ports) ? alarm.data.ports : []) {
    const named = [...String(port).matchAll(ALARM_PORT)];
    if (named.length) for (const m of named) keys.add(normalizePortName(m[1]));
    else if (String(port).trim()) keys.add(normalizePortName(String(port).trim()));
  }
  return keys;
}

module.exports = { alarmPorts, ALARM_PORT };
