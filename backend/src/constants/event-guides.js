/**
 * What an Activity item or an alert means and what to check next: the
 * guidance half of the detail panel (services/event-detail.service.js).
 *
 * Our own words. No vendor offers a reusable dictionary of causes and fixes
 * (checked 2026-12-23: Mist's alarm_defs and Meraki's alert taxonomy hold
 * names and severities only; Central's list is a web page, linked to in
 * VENDOR_DOCS), so guides are written here as alarms are seen.
 *
 * guideFor() looks for, in order:
 *   1. GUIDES by exact key: `event:<type>`, `alert:<rule>`, `check:<status>`,
 *      `config`, or `<provider>:<alarm type slug>`;
 *   2. for a cloud alarm, the first FAMILIES entry whose pattern matches its
 *      type and name;
 *   3. the general guide of its kind.
 * So an alarm type never seen before still gets the family's advice.
 *
 * A guide: { title, meaning, checks: [..], family }. `family` names the
 * FAMILIES entry whose blocks and actions it uses; `blocks`/`actions` on the
 * guide itself replace them.
 *
 * Writing one: say what the event means and what to look at. Never state a
 * cause NetHelper hasn't observed ("the upstream switch is down"), and never
 * presume a device's state from its neighbor's. `node scripts/event-guide-gaps.js`
 * lists the alarm types this installation has seen without a guide of their own.
 */

// Related data the panel can load (event-detail.service.js) beside what it
// always shows (status now, repeats, events around that time, open alerts).
const BLOCKS = ['port', 'connection', 'elsewhere', 'config', 'backup', 'checks', 'integration'];

// Next steps, mirrored by frontend models/event-detail.js EVENT_ACTIONS (parity-tested).
const ACTIONS = ['address-lookup', 'compare', 'port', 'live', 'history', 'map', 'checks', 'backups', 'integrations', 'system', 'app-backup', 'alert-rules', 'automation'];

const FAMILIES = [
  {
    id: 'stp',
    match: /\bstp\b|spanning|bpdu|\bloop\b/,
    title: 'Spanning tree or a loop',
    meaning: 'Spanning tree saw something it does not expect on a port, or a loop. It may be holding the port, so nothing crosses it.',
    checks: [
      'Look at what is plugged into the port: a switch where only a computer or phone is expected, or a cable that leads back into the network.',
      'If the port guard is there on purpose, remove what triggered it rather than the guard.',
      'Check the port again after that: some guards need the port to be re-enabled by hand or wait for a timer.',
    ],
    blocks: ['port', 'config'],
    actions: ['port', 'map', 'compare'],
  },
  {
    id: 'flap',
    match: /\bflap/,
    title: 'Port going up and down',
    meaning: 'The link on a port keeps dropping and coming back.',
    checks: [
      'Reseat or swap the cable, and the transceiver on a fiber link.',
      'See what is connected: a device that sleeps, reboots or powers off will do this too.',
      'Compare speed and duplex settings at both ends.',
      'On a PoE port, check that the device gets the power it asks for.',
    ],
    blocks: ['port', 'config'],
    actions: ['port', 'live', 'map'],
  },
  {
    id: 'power',
    match: /\bpoe\b|power|\bpsu\b/,
    title: 'Power',
    meaning: 'A power supply, or the power a switch gives its ports, needs attention.',
    checks: [
      'Compare the power the switch has left with what its devices ask for.',
      'Check that every power supply is seated, plugged in and lit.',
      'Move a device that draws a lot to another switch or an injector and see if it settles.',
    ],
    blocks: ['port', 'connection'],
    actions: ['port', 'live', 'history'],
  },
  {
    id: 'physical',
    match: /cable|\bcrc\b|optic|transceiver|negotiation|duplex|\bmtu\b|port (stuck|error)|\brx\b|\btx\b/,
    title: 'Cable or link quality',
    meaning: 'A link works badly or the two ends do not agree on how to run it.',
    checks: [
      'Swap the cable, then the transceiver on a fiber link.',
      'Compare speed, duplex and MTU at both ends.',
      'Try another port to tell the port from the cable.',
    ],
    blocks: ['port', 'connection'],
    actions: ['port', 'live', 'map'],
  },
  {
    id: 'dhcp',
    match: /\bdhcp\b/,
    title: 'DHCP',
    meaning: 'Clients have trouble getting an address, or something is handing out addresses that should not.',
    checks: [
      'Check that the DHCP server is up and its scope for this VLAN has free addresses.',
      'Check the relay (helper address) on the gateway of the VLAN.',
      'Check that the VLAN reaches the server on every link between them.',
    ],
    blocks: ['port', 'checks'],
    actions: ['port', 'map', 'checks'],
  },
  {
    id: 'auth',
    match: /auth|radius|802\.?1x|\beap\b|\bpsk\b/,
    title: 'Sign-in to the network',
    meaning: 'Clients or devices fail to authenticate.',
    checks: [
      'Check that the RADIUS server answers and its certificate is valid.',
      'Compare the shared secret and the client address the server knows this device by.',
      'See whether one client fails or all of them: one points at the client, all at the server or its settings.',
    ],
    blocks: ['checks', 'config'],
    actions: ['checks', 'compare'],
  },
  {
    id: 'dns',
    match: /\bdns\b/,
    title: 'Name lookups',
    meaning: 'Clients fail to look up names.',
    checks: [
      'Check that the DNS servers handed out by DHCP answer from this network.',
      'Check firewall rules between the clients and those servers.',
    ],
    blocks: ['checks'],
    actions: ['checks', 'map'],
  },
  {
    id: 'vlan',
    match: /\bvlan/,
    title: 'VLAN',
    meaning: 'A VLAN is missing or set differently at the two ends of a link.',
    checks: [
      'Compare the VLANs allowed on both ends of the link.',
      'If the VLAN is not used there any more, remove it from the side that still has it.',
    ],
    blocks: ['port', 'config'],
    actions: ['port', 'map', 'compare'],
  },
  {
    id: 'routing',
    match: /\bospf\b|\bbgp\b|\bvrrp\b|\bpim\b|routing|neighbou?r|\bpeer\b/,
    title: 'Routing',
    meaning: 'A routing neighbor was lost or changed state. Networks learned from it may be unreachable or take another path.',
    checks: [
      'Check that the neighbor is up and answers on the link between the two.',
      'Compare the settings both sides must share: area or AS number, timers, authentication, MTU.',
      'See whether either configuration changed shortly before.',
    ],
    blocks: ['config', 'elsewhere'],
    actions: ['map', 'compare', 'history'],
  },
  {
    id: 'wan',
    match: /\bwan\b|uplink|\bisp\b|\bvpn\b|ipsec|tunnel|internet|\bpath\b/,
    title: 'WAN, uplink or VPN',
    meaning: 'A connection to the outside or to another site is down or works badly.',
    checks: [
      'Check the modem or handoff the uplink plugs into, and the provider\'s status page.',
      'See whether another uplink has taken over.',
      'For a VPN, check that the far end is up and both sides still agree on their settings.',
    ],
    blocks: ['port', 'elsewhere', 'checks'],
    actions: ['map', 'history', 'checks'],
  },
  {
    id: 'restart',
    match: /reboot|restart|crash|core dump/,
    title: 'Restart',
    meaning: 'The device restarted. Everything connected through it was cut off while it did.',
    checks: [
      'See whether it was planned: a firmware upgrade, a config push, someone at the rack.',
      'Read the reason for the last restart on the device or in its cloud.',
      'If it repeats, check its power and temperature, and whether its firmware has a known fault.',
    ],
    blocks: ['connection', 'config', 'elsewhere'],
    actions: ['history', 'compare', 'map'],
  },
  {
    id: 'offline',
    match: /offline|disconnect|unreachable|\bdown\b|not reachable|lost contact/,
    title: 'Device unreachable',
    meaning: 'The device, or a part of it, stopped responding.',
    checks: [
      'Check that it has power and that its link light is on.',
      'Look at the switch port it hangs off: link, PoE and VLAN.',
      'See whether other devices were lost at the same time.',
    ],
    blocks: ['connection', 'elsewhere', 'config'],
    actions: ['address-lookup', 'history', 'map'],
  },
  {
    id: 'hardware',
    match: /\bcpu\b|memory|temperature|\bfan\b|hardware|\bdisk\b|storage|health/,
    title: 'Hardware or load',
    meaning: 'The device is running hot, short of resources, or reports a failing part.',
    checks: [
      'Check its airflow, fans and the temperature of the room.',
      'See whether the load is new: a loop, a burst of traffic or a recent change can cause it.',
      'If it stays, check the firmware release notes and the warranty.',
    ],
    blocks: ['config', 'elsewhere'],
    actions: ['live', 'history', 'compare'],
  },
  {
    id: 'firmware',
    match: /firmware|software|upgrade|compliant|version|partition/,
    title: 'Firmware',
    meaning: 'The device runs a different firmware version than it should, or an upgrade needs attention.',
    checks: [
      'Compare its version with the other devices of the same model.',
      'Plan the upgrade for a quiet time: it restarts the device.',
    ],
    blocks: ['backup'],
    actions: ['history', 'backups'],
  },
  {
    id: 'config',
    match: /config|out of sync|provision/,
    title: 'Configuration',
    meaning: 'The device does not run the configuration its cloud intends, or a setting needs attention.',
    checks: [
      'Open the device in its cloud and read which part failed to apply.',
      'Check whether someone changed it locally.',
      'Compare its last config backups to see what changed and when.',
    ],
    blocks: ['config', 'backup'],
    actions: ['compare', 'backups'],
  },
  {
    id: 'certificate',
    match: /certificate|\bcert\b|expir|license|licence|subscription/,
    title: 'Certificate or license',
    meaning: 'A certificate or license has run out or soon will.',
    checks: [
      'Note the date and renew before it.',
      'Check what relies on it: 802.1X, a guest portal, a VPN, or the cloud management itself.',
    ],
    blocks: ['checks'],
    actions: ['checks'],
  },
  {
    id: 'wireless',
    match: /coverage|capacity|interference|channel|radio|\brf\b|\bssid\b|\bwlan\b|wireless|wi-?fi|\bdfs\b/,
    title: 'Wireless',
    meaning: 'Wireless clients may have weak signal, a busy channel, or trouble connecting.',
    checks: [
      'See whether a nearby access point is offline and the rest have to cover for it.',
      'Check channel and power settings, and what else uses that channel.',
      'Ask whether the area or the number of people in it changed.',
    ],
    blocks: ['connection', 'elsewhere'],
    actions: ['history', 'map'],
  },
  {
    id: 'security',
    match: /rogue|attack|intrusion|spoof|security|insecure|honeypot|malware|threat/,
    title: 'Security',
    meaning: 'The cloud saw something that could be a threat, or a setting that leaves an opening.',
    checks: [
      'Find out what it is about before you block it: an unknown device is often a new one.',
      'Look for it on a switch port by its MAC address.',
      'Follow your own security process if you cannot explain it.',
    ],
    blocks: ['port'],
    actions: ['port', 'map'],
  },
];

const GENERAL = {
  event: {
    title: 'Device event',
    meaning: 'Something changed on this device.',
    checks: ['Look at what else happened around that time, below.', 'Open the device to see its state now.'],
    blocks: ['connection', 'config'],
    actions: ['history', 'map'],
  },
  config: null, // GUIDES.config
  alert: {
    title: 'Alert',
    meaning: 'A condition NetHelper watches for was met.',
    checks: ['Read the message above, and look at what else happened around that time.'],
    blocks: ['connection', 'config'],
    actions: ['history', 'alert-rules'],
  },
  check: {
    title: 'Service check',
    meaning: 'The result of a service check changed.',
    checks: ['Open the check to see what its last run got back.'],
    blocks: ['checks'],
    actions: ['checks'],
  },
  'cloud-alarm': {
    title: 'Cloud alarm',
    meaning: 'The device\'s cloud raised this alarm. NetHelper copies it as it is and has no advice of its own for this type yet.',
    checks: [
      'Read the cloud\'s own text above, and open the alarm in the cloud for its details.',
      'Look at what else happened around that time, below.',
    ],
    blocks: ['port', 'connection', 'config'],
    actions: ['history', 'map'],
  },
};

const PING_CHECKS = [
  'Check that it has power and that its link light is on.',
  'Look at the switch port it hangs off: link, PoE and VLAN.',
  'See whether other devices went offline at the same time.',
  'If its address may have changed or been taken, use "Who has this address?".',
];

const GUIDES = {
  // --- NetHelper's own events ------------------------------------------------
  'event:ping.offline': {
    family: 'offline',
    title: 'Stopped answering ping',
    meaning: 'Several pings in a row got no answer. NetHelper cannot tell from that alone whether the device is off or only unreachable from here.',
    checks: PING_CHECKS,
  },
  'event:ping.online': {
    family: 'offline',
    title: 'Answers ping again',
    meaning: 'The device answers ping again.',
    checks: ['If it keeps going away and coming back, look at its power, its cable and the switch port it hangs off.'],
    actions: ['history', 'map'],
  },
  'event:ping.warning': {
    family: 'offline',
    title: 'Missed some pings',
    meaning: 'The device missed pings, but not enough in a row to count as offline.',
    checks: ['See whether it is busy or its link is congested.', 'If this repeats, check its cable and its uplink.'],
    actions: ['history', 'map'],
  },
  'event:ping.unknown': {
    family: 'offline',
    title: 'No longer pinged',
    meaning: 'NetHelper stopped pinging this device: another device that can be answering has its address, ping was turned off for it, or it has no address.',
    checks: ['Check that its IP address is right.', 'If another device has the address, correct the one that is out of date.'],
  },
  'event:cloud.offline': {
    family: 'offline',
    title: 'Its cloud reports it offline',
    meaning: 'The device lost its connection to its cloud. It may be off, or still be passing traffic without reaching the cloud.',
    checks: [
      'See whether it still answers ping. If it does, look at its way out: default gateway, DNS, and firewall rules to the cloud.',
      ...PING_CHECKS.slice(0, 3),
    ],
  },
  'event:cloud.online': {
    family: 'offline',
    title: 'Its cloud reports it online again',
    meaning: 'The device is connected to its cloud again.',
    checks: ['If this repeats, look at its uplink and its way out to the cloud.'],
    actions: ['history', 'map'],
  },
  'event:cloud.warning': {
    family: 'offline',
    title: 'Its cloud reports a warning',
    meaning: 'The cloud sees the device but reports a problem with it.',
    checks: ['Open the device in its cloud to read what it warns about.'],
    actions: ['history', 'map'],
  },
  'event:cloud.maintenance': {
    family: 'offline',
    title: 'In maintenance in its cloud',
    meaning: 'The cloud marks the device as in maintenance, for example during an upgrade.',
    checks: ['Nothing to do if this is planned. Otherwise see in the cloud who started it.'],
    actions: ['history'],
  },
  'event:cloud.removed': {
    family: 'config',
    title: 'No longer listed by its cloud',
    meaning: 'The last sync did not find the device in its cloud, so NetHelper keeps it as a directly managed device and watches it by ping.',
    checks: [
      'If it was removed on purpose, delete it here too when it is gone.',
      'If not, check that it is still assigned and licensed in the cloud. The next sync takes it back.',
    ],
    blocks: ['integration', 'backup'],
    actions: ['integrations', 'history'],
  },
  'event:device.restarted': {
    family: 'restart',
    title: 'Restarted',
    meaning: 'The device\'s uptime started over: it restarted. Everything connected through it was cut off while it did.',
  },
  'event:port.link.down': {
    family: 'flap',
    title: 'Port lost its link',
    meaning: 'The link on this port went down. That is normal when the device on it is turned off, unplugged or asleep.',
    checks: [
      'See below what was last on the port, and whether that device is off on purpose.',
      'If it should be up, check the cable and the device at the other end.',
    ],
  },
  'event:port.link.up': {
    family: 'flap',
    title: 'Port got a link',
    meaning: 'Something on this port came up.',
    checks: ['Check that the speed is what you expect: a gigabit device at 100 Mb/s often has a bad cable.'],
  },
  'event:port.admin.down': {
    family: 'config',
    title: 'Port disabled',
    meaning: 'The port was turned off in the switch\'s configuration, or by a protection such as BPDU Guard.',
    checks: ['See whether a config change around that time explains it.', 'If a guard did it, find out what triggered it before turning the port on again.'],
    blocks: ['port', 'config'],
    actions: ['port', 'compare'],
  },
  'event:port.admin.up': {
    family: 'config',
    title: 'Port enabled',
    meaning: 'The port was turned on in the switch\'s configuration.',
    checks: ['See whether a config change around that time explains it.'],
    blocks: ['port', 'config'],
    actions: ['port', 'compare'],
  },
  'event:port.poe.fault': {
    family: 'power',
    title: 'PoE fault',
    meaning: 'The switch reports a fault on the power it gives this port.',
    checks: [
      'Unplug the device and see if the fault clears; then try it on another port.',
      'Swap the cable: a damaged one can short the power pairs.',
      'Check how much PoE power the switch has left.',
    ],
  },
  'event:port.poe.down': {
    family: 'power',
    title: 'PoE stopped',
    meaning: 'The switch stopped powering the device on this port. That is normal when it is unplugged.',
    checks: ['See below what was last on the port.', 'If the device should be running, check how much PoE power the switch has left.'],
  },
  'event:port.poe.up': {
    family: 'power',
    title: 'PoE delivering',
    meaning: 'The switch powers a device on this port.',
    checks: ['Nothing to do unless this keeps repeating: then look at the cable and the device.'],
  },
  'event:monitor.disconnected': {
    family: 'offline',
    title: 'Live monitoring lost contact',
    meaning: 'NetHelper\'s live session to the device ended. The device itself may be fine.',
    checks: ['See whether the device still answers ping.', 'Check its credential with a connection test.', 'Check that its REST or NETCONF service is on and its session limit is not used up.'],
    actions: ['live', 'history', 'map'],
  },
  'event:monitor.connected': {
    family: 'offline',
    title: 'Live monitoring reconnected',
    meaning: 'NetHelper\'s live session to the device is back.',
    checks: ['Nothing to do unless it keeps dropping.'],
    actions: ['live', 'history'],
  },
  'event:address.changed': {
    family: 'dhcp',
    title: 'Address changed',
    meaning: 'This watched device\'s MAC address turned up on another IP address, and NetHelper followed it.',
    checks: ['If other systems use its old address, give it a DHCP reservation or a static address.'],
    blocks: ['connection', 'checks'],
    actions: ['checks', 'history', 'map'],
  },
  'event:connection.moved': {
    family: 'physical',
    title: 'Moved to another port',
    meaning: 'This watched device was seen on a different switch port than before.',
    checks: ['If nobody moved it, check whether a cable or a small switch in between was moved.'],
    blocks: ['connection'],
    actions: ['history', 'map'],
  },
  config: {
    family: 'config',
    title: 'Configuration changed',
    meaning: 'A backup found a configuration different from the one before it. The change was made some time between the two backups.',
    checks: [
      'Compare the two backups to see what changed.',
      'If nobody expected it, find out who was signed in to the device or its cloud between them.',
    ],
    blocks: ['config'],
    actions: ['compare', 'backups', 'history'],
  },
  'check:down': {
    family: 'offline',
    title: 'Service check failing',
    meaning: 'The check, run from the NetHelper server, failed as many times in a row as it allows.',
    checks: [
      'Read what the last run got back.',
      'Try the same thing from another place, to tell the service from the path between NetHelper and it.',
      'See whether the device it runs on is up and its other checks pass.',
    ],
    blocks: ['checks', 'connection', 'elsewhere'],
    actions: ['checks', 'history', 'map'],
  },
  'check:degraded': {
    family: 'hardware',
    title: 'Service check degraded',
    meaning: 'The service answers, but slower or differently than the check asks for.',
    checks: ['Look at the check\'s latency history to see when it began.', 'See whether the limit set on the check is still realistic.'],
    blocks: ['checks'],
    actions: ['checks', 'history'],
  },
  'check:up': {
    family: 'offline',
    title: 'Service check passing again',
    meaning: 'The service answers as the check expects.',
    checks: ['If it keeps failing and recovering, look at its latency history.'],
    blocks: ['checks'],
    actions: ['checks', 'history'],
  },

  // --- NetHelper's alert rules (one per rule: event-guides.test.js) ----------
  'alert:device.offline': {
    family: 'offline',
    title: 'Device offline (ping)',
    meaning: 'Several pings in a row got no answer. NetHelper cannot tell from that alone whether the device is off or only unreachable from here.',
    checks: PING_CHECKS,
  },
  'alert:device.watched-offline': {
    family: 'offline',
    title: 'Watched device offline',
    meaning: 'This watched device stopped answering, longer than its alert delay.',
    checks: PING_CHECKS,
    blocks: ['connection', 'elsewhere', 'checks'],
  },
  'alert:device.cloud-offline': {
    family: 'offline',
    title: 'Offline in its cloud',
    meaning: 'The device lost its connection to its cloud. It may be off, or still be passing traffic without reaching the cloud.',
    checks: [
      'See whether it still answers ping. If it does, look at its way out: default gateway, DNS, and firewall rules to the cloud.',
      ...PING_CHECKS.slice(0, 3),
    ],
  },
  'alert:device.cloud-config': {
    family: 'config',
    title: 'Config out of sync',
    meaning: 'The device is online but its cloud reports it does not run the configuration the cloud intends.',
  },
  'alert:check.failed': {
    family: 'offline',
    title: 'Service check failing',
    meaning: 'The check, run from the NetHelper server, failed as many times in a row as it allows.',
    checks: [
      'Read what the last run got back.',
      'Try the same thing from another place, to tell the service from the path between NetHelper and it.',
      'See whether the device it runs on is up and its other checks pass.',
    ],
    blocks: ['checks', 'connection', 'elsewhere'],
    actions: ['checks', 'history', 'map'],
  },
  'alert:check.cert-expiring': {
    family: 'certificate',
    title: 'Certificate expiring',
    meaning: 'The certificate this check reads has fewer days left than the check warns at. The alert ends when a renewed one is seen.',
    checks: ['Renew the certificate and install it on the service.', 'If it renews by itself, find out why it has not yet.'],
  },
  'alert:live.poe-fault': {
    family: 'power',
    title: 'PoE fault',
    meaning: 'The switch reports a fault on the power it gives this port.',
    checks: [
      'Unplug the device and see if the fault clears; then try it on another port.',
      'Swap the cable: a damaged one can short the power pairs.',
      'Check how much PoE power the switch has left.',
    ],
  },
  'alert:live.monitor-down': {
    family: 'offline',
    title: 'Live monitor lost',
    meaning: 'NetHelper\'s live session to a device with Always monitor on ended and has not come back. The device itself may be fine.',
    checks: ['See whether the device still answers ping.', 'Check its credential with a connection test.', 'Check that its REST or NETCONF service is on and its session limit is not used up.'],
    actions: ['live', 'history', 'map'],
  },
  'alert:port.stp-inconsistent': {
    family: 'stp',
    title: 'Port held by spanning tree',
    meaning: 'A guard (Root Guard, Loop Guard, BPDU Guard) or a VLAN mismatch makes spanning tree hold this port, so no traffic crosses it.',
  },
  'alert:port.expected-client': {
    family: 'physical',
    title: 'Expected device missing from its port',
    meaning: 'The port\'s note names a device that should be on it, and the last read did not find it there.',
    checks: [
      'If it was moved on purpose, update or remove the expected device in the port\'s note.',
      'If nothing is on the port, check the device\'s power and cable.',
      'If another device is there, find out who swapped them.',
    ],
    blocks: ['port'],
    actions: ['port', 'live', 'map'],
  },
  'alert:backup.failed': {
    family: 'config',
    title: 'Config backup failed',
    meaning: 'NetHelper could not read the configuration. The last good backup is kept.',
    checks: [
      'Read the error above: it usually names the step that failed.',
      'Check that the device is reachable and its credential still works, with a connection test.',
      'For a cloud backup, check the integration\'s token and its permissions.',
    ],
    blocks: ['backup', 'integration'],
    actions: ['backups', 'integrations'],
  },
  'alert:sync.failed': {
    family: 'config',
    title: 'Cloud sync failed',
    meaning: 'NetHelper could not read the device list from this cloud. Its devices keep their last known details.',
    checks: [
      'Test the integration: an expired or revoked token is the usual reason.',
      'Check that the NetHelper server can reach the cloud, through any proxy or firewall.',
      'If the error mentions a rate limit, it clears by itself at the next sync.',
    ],
    blocks: ['integration'],
    actions: ['integrations'],
  },
  'alert:ping.sweep-overrun': {
    title: 'Ping sweeps running long',
    meaning: 'Pinging every device takes longer than the time between sweeps, so an offline device is noticed late.',
    checks: ['Remove retired devices, or turn ping off for them: devices that never answer cost the most time.', 'Raise the ping interval or the number of pings at once.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:ping.capacity': {
    title: 'Ping monitor near capacity',
    meaning: 'The ping sweep still finishes, but with little time to spare.',
    checks: ['Remove retired devices, or turn ping off for them.', 'Raise the ping interval or the number of pings at once before you add more devices.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:job.overrun': {
    title: 'Scheduled work running long',
    meaning: 'A recurring job takes longer than the time between its runs, so its data is older than its schedule says.',
    checks: ['See on System Status which job it is and how long its runs take.', 'Give it a longer interval, or look for a device or cloud that answers slowly.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:job.stalled': {
    title: 'Scheduled work stopped',
    meaning: 'A recurring job has not finished a run for several of its intervals.',
    checks: ['Check that Redis is running and reachable.', 'Restart the NetHelper backend if a run never came back.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:ai.budget-low': {
    title: 'AI token budget nearly spent',
    meaning: 'AI has used most of the daily or monthly token budget. Once it is all spent, AI features stop until the budget resets or is raised.',
    checks: ['See on System Status what uses the tokens.', 'Give an automation that runs often a longer interval or a narrower trigger.', 'Raise the budget in Settings → AI if this much use is expected.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:ai.budget-exhausted': {
    title: 'AI token budget spent',
    meaning: 'The daily or monthly token budget is used up, so AI steps in automations and AI questions fail until it resets or is raised.',
    checks: ['See on System Status what used the tokens: one automation running far more often than meant is worth fixing first.', 'Raise the budget in Settings → AI, or wait: it resets at the start of the day or month, UTC.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:ai.provider-failed': {
    title: 'AI provider call failed',
    meaning: 'NetHelper could not get an answer from the AI model: the provider refused the key, could not be reached, or took too long.',
    checks: ['Press Test in Settings → AI: it says whether the key and the model work.', 'Check that the NetHelper server can reach the provider, through any proxy or firewall.', 'For a model you host yourself, check that it is running and answers in time.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:system.disk-low': {
    title: 'Low disk space',
    meaning: 'A disk NetHelper writes to is nearly full. When it is, backups fail first.',
    checks: ['See which folder uses the space.', 'Keep fewer config or application backups, or give the disk more room.'],
    blocks: [],
    actions: ['system', 'app-backup'],
  },
  'alert:system.event-loop': {
    title: 'NetHelper responding slowly',
    meaning: 'The backend is too busy to answer promptly, which delays pages, pings and scheduled work alike.',
    checks: ['See on System Status what is running.', 'Check the server\'s CPU and what else runs on it.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:system.network-lost': {
    title: 'NetHelper has no network',
    meaning: 'The server NetHelper runs on had no network route to any device. It could not tell how they were, so it paused pings and checks. Devices keep the status they had, and reports count the time as not measured.',
    checks: ['Check the server\'s network adapter and cable, or the virtual machine\'s network connection.', 'Check that the server still has its IP address and default gateway.', 'If it is over, see what else happened then: a host or switch that restarted, or an address lease that ran out.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:system.db-connections': {
    title: 'Database near its connection limit',
    meaning: 'PostgreSQL has few connections left. When it runs out, NetHelper stops working.',
    checks: ['See whether another application uses the same PostgreSQL server.', 'Raise max_connections in PostgreSQL, or lower NetHelper\'s connection limit.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:live.capacity': {
    title: 'Live monitoring at its limit',
    meaning: 'Some devices with Always monitor on are not monitored, because the maximum number of live sessions is reached.',
    checks: ['Turn Always monitor off where you do not need it.', 'Raise LIVE_MAX_CONNECTIONS if the server has room.'],
    blocks: [],
    actions: ['system'],
  },
  'alert:app-backup.failed': {
    title: 'Application backup failed',
    meaning: 'NetHelper could not back up its own database and settings.',
    checks: ['Read the error above.', 'Check the free disk space and that the database is reachable.', 'Take a backup by hand to see whether it is fixed.'],
    blocks: [],
    actions: ['app-backup', 'system'],
  },
  'alert:app-backup.overdue': {
    title: 'Application backup overdue',
    meaning: 'Scheduled backups of NetHelper are on, but none has succeeded lately.',
    checks: ['Look at the last runs for an error.', 'Take a backup by hand.', 'Check that scheduled work runs at all, on System Status.'],
    blocks: [],
    actions: ['app-backup', 'system'],
  },
  'alert:app-backup.upload-failed': {
    title: 'Application backup not copied',
    meaning: 'The backup was made, but only exists on this server: copying it to the SFTP destination failed. The next run tries again.',
    checks: ['Check that the SFTP server is reachable and has room.', 'Check the account, its key or password, and the folder.'],
    blocks: [],
    actions: ['app-backup'],
  },
  'alert:automation.raised': {
    title: 'Raised by an automation',
    meaning: 'One of your automations raised this alert with its Raise alert step.',
    checks: ['Open the automation to see the conditions that led to it.'],
    blocks: ['connection', 'config'],
    actions: ['automation', 'history'],
  },

  // --- Aruba Central ----------------------------------------------------------
  'aruba_central:inconsistent_stp_port': { family: 'stp', title: 'Inconsistent STP port', meaning: 'Spanning tree on the switch blocks a port because what it receives there does not fit the port\'s settings.' },
  'aruba_central:access_port_flaps': { family: 'flap', title: 'Access port flapping', meaning: 'The link on an access port went up and down more often than Central\'s limit.', doc: 'https://arubanetworking.hpe.com/techdocs/new-central/content/alerts/switch-alerts/port-flap-alert.htm' },
  'aruba_central:ospf_peer_down': { family: 'routing', title: 'OSPF neighbor lost', meaning: 'The switch lost an OSPF neighbor. Networks learned from it may be unreachable or take another path.' },
  'aruba_central:switch_reboot': { family: 'restart', title: 'Switch restarted' },
  'aruba_central:ap_reboot': {
    family: 'restart',
    title: 'Access point restarted',
    meaning: 'The access point restarted. Its wireless clients had to connect elsewhere while it did.',
    checks: [
      'See whether it was planned: a firmware upgrade or a config push.',
      'Look at the switch port it hangs off: did its link or its PoE drop at the same time?',
      'If it repeats, try another port and cable, then check its firmware.',
    ],
  },
  'aruba_central:wan_uplink_status_down': { family: 'wan', title: 'WAN uplink down', meaning: 'One of the gateway\'s uplinks to the outside is down.' },
  'aruba_central:config_out_of_sync': { family: 'config', title: 'Config out of sync', meaning: 'The device does not run the configuration Central intends.' },
  'aruba_central:new_switch_connected': {
    family: 'config',
    title: 'New switch connected',
    meaning: 'A switch connected to Central for the first time, or came back after being removed.',
    checks: ['If you expected it, check that it is in the right group and site.', 'If not, find out who added it.'],
    blocks: ['connection', 'backup'],
    actions: ['map', 'backups'],
  },

  // --- Cisco Meraki -------------------------------------------------------------
  'cisco_meraki:poe_overload': {
    family: 'power',
    title: 'PoE overload',
    meaning: 'Devices ask for more power than the switch can give, so it may stop powering some ports.',
  },
  'cisco_meraki:insecure_sm_networks_disabled_enrollment_auth_alert': {
    family: 'security',
    title: 'Device enrollment without sign-in',
    meaning: 'In Meraki\'s endpoint management, people can enroll a device without signing in. This is about a setting, not about a network device.',
    checks: ['Turn on enrollment authentication in the Meraki dashboard, or dismiss the alert there if it is meant to be open.'],
    blocks: [],
    actions: [],
  },

  // --- Juniper Mist: infrastructure ----------------------------------------------
  'juniper_mist:sw_bpdu_error': {
    family: 'stp',
    title: 'BPDU received on a protected port',
    meaning: 'A port with BPDU protection received a spanning-tree message, which only another switch sends, so the switch shut the port.',
    checks: [
      'Find what is plugged into the port: often a small switch or a cable that leads back into the network.',
      'Remove it, then clear the error on the port, or wait for its timer if one is set.',
      'If a switch belongs there, take the protection off that port.',
    ],
  },

  // --- Juniper Mist: Marvis (all 36 types of alarm_defs, 2026-12-23) --------------
  'juniper_mist:missing_vlan': {
    family: 'vlan',
    title: 'VLAN missing on a port',
    meaning: 'Marvis sees that a VLAN used on one side of this link is not configured on the switch port.',
    checks: ['Add the VLAN to the port if clients need it there.', 'If it is not needed, remove it from the access point or the other side.', 'Check the whole path: the VLAN must be on every link up to its gateway.'],
  },
  'juniper_mist:bad_cable': { family: 'physical', title: 'Bad cable', meaning: 'Marvis judges from errors on this port that its cable is faulty.' },
  'juniper_mist:ap_bad_cable': { family: 'physical', title: 'Bad cable to an access point', meaning: 'Marvis judges from errors on its uplink that the access point\'s cable is faulty.' },
  'juniper_mist:gw_bad_cable': { family: 'physical', title: 'Bad cable on a WAN Edge', meaning: 'Marvis judges from errors on the port that a cable on the WAN Edge is faulty.' },
  'juniper_mist:switch_offline': {
    family: 'offline',
    title: 'Switch offline',
    meaning: 'Marvis reports the switch disconnected from Mist. It may be off, or still be passing traffic without reaching the cloud.',
  },
  'juniper_mist:ap_offline': {
    family: 'offline',
    title: 'Access point offline',
    meaning: 'Marvis reports the access point disconnected from Mist.',
    checks: [
      'Look at the switch port it hangs off: link, PoE and VLAN.',
      'If the port is up and powering it, check that it gets an address and can reach Mist.',
      'See whether other devices were lost at the same time.',
    ],
  },
  'juniper_mist:ap_offline_isp_site_down': { family: 'wan', title: 'Site offline', meaning: 'Every access point of the site was lost at once, and Marvis puts it down to the site\'s Internet connection.' },
  'juniper_mist:port_flap': { family: 'flap', title: 'Port flapping' },
  'juniper_mist:port_stuck': {
    family: 'physical',
    title: 'Port stuck',
    meaning: 'The port is up but the traffic Marvis expects from its device has stopped.',
    checks: ['Restart the device on the port, or turn the port\'s PoE off and on.', 'If it comes back, check that device\'s firmware.'],
  },
  'juniper_mist:rogue_dhcp_server': {
    family: 'dhcp',
    title: 'Unknown DHCP server',
    meaning: 'A device on the network hands out addresses and is not one of your DHCP servers. Clients may get the wrong address or gateway.',
    checks: ['Find the port it is on and what it is: often a home router plugged in by its LAN side.', 'Unplug it, or disable the port.', 'Turn on DHCP snooping so that only your server\'s port may answer.'],
  },
  'juniper_mist:authentication_failure': { family: 'auth', title: 'Clients fail to authenticate' },
  'juniper_mist:dhcp_failure': { family: 'dhcp', title: 'Clients get no address', meaning: 'Clients ask for an address and get none, or not in time.' },
  'juniper_mist:minis_dhcp_failure': {
    family: 'dhcp',
    title: 'DHCP test failed',
    meaning: 'Marvis Minis, which acts as a test client, got no address on this VLAN. Real clients may not be affected if none use it.',
  },
  'juniper_mist:arp_failure': {
    family: 'dhcp',
    title: 'Gateway does not answer clients',
    meaning: 'Clients ask for their gateway\'s hardware address (ARP) and get no answer.',
    checks: ['Check that the gateway of this VLAN is up.', 'Check that the VLAN reaches it on every link.', 'Look for two devices with the gateway\'s address.'],
  },
  'juniper_mist:minis_arp_failure': {
    family: 'dhcp',
    title: 'Gateway test failed',
    meaning: 'Marvis Minis, which acts as a test client, got no answer from the gateway of this VLAN.',
    checks: ['Check that the gateway of this VLAN is up.', 'Check that the VLAN reaches it on every link.'],
  },
  'juniper_mist:dns_failure': { family: 'dns', title: 'Clients fail to look up names' },
  'juniper_mist:minis_dns_failure': { family: 'dns', title: 'DNS test failed', meaning: 'Marvis Minis, which acts as a test client, could not look up names from this VLAN.' },
  'juniper_mist:minis_application_reachability_failure': {
    family: 'wan',
    title: 'Application test failed',
    meaning: 'Marvis Minis, which acts as a test client, could not reach an application or web address from this VLAN.',
    checks: ['Try the same address from a client on that VLAN.', 'Check firewall rules, a proxy, and the site\'s Internet connection.'],
  },
  'juniper_mist:sw_negotiation_incomplete': { family: 'physical', title: 'Link settings not agreed', meaning: 'The two ends of a switch port did not finish agreeing on speed and duplex.' },
  'juniper_mist:gw_negotiation_mismatch': { family: 'physical', title: 'Link settings differ on a WAN Edge', meaning: 'The two ends of a WAN Edge port run at different speed or duplex.' },
  'juniper_mist:sw_mtu_mismatch': {
    family: 'physical',
    title: 'MTU differs',
    meaning: 'The two ends of a switch link allow different packet sizes, so large packets are lost.',
    checks: ['Set the same MTU at both ends.', 'If you use jumbo frames, check every link on the way.'],
  },
  'juniper_mist:gw_mtu_mismatch': {
    family: 'physical',
    title: 'MTU differs on a WAN Edge',
    meaning: 'The two ends of a WAN Edge link allow different packet sizes, so large packets are lost.',
    checks: ['Set the same MTU at both ends.', 'On a provider link, ask which MTU it supports: PPPoE and VPNs need a smaller one.'],
  },
  'juniper_mist:non_compliant': { family: 'firmware', title: 'Firmware differs from the site', meaning: 'The access point does not run the firmware version the others at its site do.' },
  'juniper_mist:gw_non_compliant': { family: 'firmware', title: 'WAN Edge partitions differ', meaning: 'The WAN Edge\'s backup partition holds another version than the one it runs, so a restart from it would change the firmware.' },
  'juniper_mist:health_check_failed': { family: 'hardware', title: 'Access point failed its health check', meaning: 'Marvis found the access point unhealthy, and usually suggests a firmware upgrade.', checks: ['Upgrade its firmware.', 'If it still fails, contact Juniper support for a replacement.'] },
  'juniper_mist:ap_loop_by_switch_port_flap': { family: 'stp', title: 'Loop at an access point', meaning: 'Marvis links a loop at the access point to its switch port going up and down.' },
  'juniper_mist:ap_loop_by_duplicate_wlan_paths': {
    family: 'stp',
    title: 'Loop between access points',
    meaning: 'The same wireless network reaches the wired side by two paths, which makes a loop.',
    checks: ['Check that the WLAN is either tunneled or bridged locally, not both.', 'Check for a mesh access point that is also wired.'],
  },
  'juniper_mist:ap_loop_by_duplicate_tunnels': {
    family: 'stp',
    title: 'Loop through tunnels',
    meaning: 'Two tunnels carry the same VLAN back into the network, which makes a loop.',
    checks: ['Check the tunnel settings of the WLAN and remove the duplicate.'],
  },
  'juniper_mist:switch_stp_loop': { family: 'stp', title: 'Loop on a switch', meaning: 'Marvis sees spanning tree changing over and over on the switch, which points to a loop.' },
  'juniper_mist:bad_wan_uplink': { family: 'wan', title: 'Bad WAN uplink', meaning: 'A WAN Edge uplink is slow, loses packets or drops.' },
  'juniper_mist:intermittent_wan_connectivity': { family: 'wan', title: 'WAN connection comes and goes' },
  'juniper_mist:vpn_path_down': { family: 'wan', title: 'VPN path down', meaning: 'A VPN path between two WAN Edges is down. Traffic may have moved to another path.' },
  'juniper_mist:insufficient_coverage': { family: 'wireless', title: 'Weak wireless coverage', meaning: 'Clients near this access point often have a weak signal and none nearby is better.' },
  'juniper_mist:insufficient_capacity': { family: 'wireless', title: 'Not enough wireless capacity', meaning: 'This access point is often too busy for the clients it has.' },
  'juniper_mist:wan_device_problem': { family: 'hardware', title: 'WAN Edge problem', meaning: 'Marvis found a problem on the WAN Edge that it cannot name.', checks: ['Collect the device\'s logs in Mist and contact Juniper support: that is what Marvis suggests for this one.'] },
  'juniper_mist:sw_high_cpu_usage': { family: 'hardware', title: 'High CPU on a switch', meaning: 'The switch\'s CPU has been busy for a while.' },
};

// Where the vendor lists its alarms, for the reader who wants more.
const VENDOR_DOCS = {
  aruba_central: (alarm) => {
    const base = 'https://arubanetworking.hpe.com/techdocs/new-central/content/alerts';
    const type = String(alarm.data?.deviceType || alarm.name || '').toLowerCase();
    if (/\bap\b|access point/.test(type)) return { label: 'Access point alerts in the Central documentation', url: `${base}/list-ap-alerts.htm` };
    if (/gateway|\bwan\b/.test(type)) return { label: 'Gateway alerts in the Central documentation', url: `${base}/gateway-alerts.htm` };
    return { label: 'Switch alerts in the Central documentation', url: `${base}/switch-alerts.htm` };
  },
  juniper_mist: (alarm) => (alarm.alarmCategory === 'marvis'
    ? { label: 'About Marvis Actions in the Mist documentation', url: 'https://www.juniper.net/documentation/us/en/software/mist/marvis/topics/concept/marvis-actions-overview.html' }
    : { label: 'Alert types in the Mist documentation', url: 'https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/ref/alert-types.html' }),
};

const slug = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const familyById = new Map(FAMILIES.map((f) => [f.id, f]));

/** The GUIDES key of a feed item. */
function guideKey(item) {
  if (item.kind === 'cloud-alarm') return `${item.provider}:${slug(item.alarmType || item.name)}`;
  if (item.kind === 'alert') return `alert:${item.rule}`;
  if (item.kind === 'check') return `check:${item.status}`;
  if (item.kind === 'config') return 'config';
  return `event:${item.type}`;
}

/**
 * The guide for a feed item.
 * @returns {{ key: string, match: 'exact'|'family'|'general', family: string|null, title: string, meaning: string,
 *   checks: string[], blocks: string[], actions: string[], doc: {label: string, url: string}|null }}
 */
function guideFor(item) {
  const key = guideKey(item);
  const exact = GUIDES[key];
  let family = exact ? familyById.get(exact.family) : null;
  if (!exact && item.kind === 'cloud-alarm') {
    const text = `${item.alarmType || ''} ${item.name || ''}`.toLowerCase().replace(/_/g, ' ');
    family = FAMILIES.find((f) => f.match.test(text)) || null;
  }
  const { match: _match, id: familyId = null, ...base } = family || GENERAL[item.kind] || GENERAL.event;
  const guide = { ...base, ...exact };
  const vendorDoc = item.kind === 'cloud-alarm' ? VENDOR_DOCS[item.provider]?.(item) || null : null;
  return {
    key,
    match: exact ? 'exact' : (family ? 'family' : 'general'),
    family: familyId,
    title: guide.title,
    meaning: guide.meaning,
    checks: guide.checks,
    blocks: guide.blocks,
    actions: guide.actions,
    doc: guide.doc ? { label: `"${item.name}" in the vendor's documentation`, url: guide.doc } : vendorDoc,
  };
}

module.exports = {
  guideFor, guideKey, GUIDES, FAMILIES, GENERAL, BLOCKS, ACTIONS,
};
