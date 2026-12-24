/**
 * The Activity panel's guidance (constants/event-guides.js): every NetHelper
 * alert rule and every Marvis alarm type has a guide of its own, an alarm
 * nobody has seen still gets its family's advice, and guides only name
 * blocks and actions that exist.
 */
const {
  guideFor, GUIDES, FAMILIES, GENERAL, BLOCKS, ACTIONS,
} = require('../../src/constants/event-guides');
const { ALERT_RULES } = require('../../src/constants/alert-rules');
const { CLOUD_PROVIDERS } = require('../../src/constants/vendors');

const alarm = (provider, alarmType, name = alarmType, extra = {}) => ({ kind: 'cloud-alarm', provider, alarmType, name, ...extra });

// GET /api/v1/const/alarm_defs, group marvis, 2026-12-23.
const MARVIS_TYPES = [
  'missing_vlan', 'bad_cable', 'switch_offline', 'port_flap', 'rogue_dhcp_server', 'port_stuck', 'gw_bad_cable',
  'authentication_failure', 'dhcp_failure', 'minis_dhcp_failure', 'arp_failure', 'minis_arp_failure', 'dns_failure', 'minis_dns_failure',
  'minis_application_reachability_failure', 'sw_negotiation_incomplete', 'sw_mtu_mismatch', 'gw_negotiation_mismatch', 'gw_mtu_mismatch',
  'ap_offline', 'ap_offline_isp_site_down', 'non_compliant', 'ap_bad_cable', 'ap_loop_by_switch_port_flap', 'ap_loop_by_duplicate_wlan_paths',
  'ap_loop_by_duplicate_tunnels', 'health_check_failed', 'bad_wan_uplink', 'intermittent_wan_connectivity', 'vpn_path_down', 'switch_stp_loop',
  'insufficient_coverage', 'insufficient_capacity', 'wan_device_problem', 'gw_non_compliant', 'sw_high_cpu_usage',
];

test.each(Object.keys(ALERT_RULES))('alert rule %s has a guide of its own', (rule) => {
  expect(guideFor({ kind: 'alert', rule })).toMatchObject({ match: 'exact', key: `alert:${rule}` });
});

test.each(MARVIS_TYPES)('Marvis type %s has a guide of its own', (type) => {
  expect(guideFor(alarm('juniper_mist', type)).match).toBe('exact');
});

test('every guide is complete once its family is applied, and names known blocks and actions', () => {
  const families = new Set(FAMILIES.map((f) => f.id));
  for (const [key, guide] of Object.entries(GUIDES)) {
    if (guide.family) expect([key, families.has(guide.family)]).toEqual([key, true]);
    const full = { ...FAMILIES.find((f) => f.id === guide.family), ...guide };
    expect([key, Boolean(full.title && full.meaning && full.checks?.length)]).toEqual([key, true]);
    expect([key, Array.isArray(full.blocks) && Array.isArray(full.actions)]).toEqual([key, true]);
  }
  for (const guide of [...FAMILIES, ...Object.values(GUIDES), ...Object.values(GENERAL).filter(Boolean)]) {
    for (const block of guide.blocks || []) expect(BLOCKS).toContain(block);
    for (const action of guide.actions || []) expect(ACTIONS).toContain(action);
  }
});

test('alarm guides are keyed by a provider NetHelper has', () => {
  const providers = Object.keys(GUIDES).filter((k) => /^[a-z]+_[a-z]+:/.test(k)).map((k) => k.split(':')[0]);
  expect(providers.length).toBeGreaterThan(0);
  for (const provider of providers) expect(Object.values(CLOUD_PROVIDERS).map((p) => p.id)).toContain(provider);
});

describe('alarms without a guide of their own', () => {
  test.each([
    ['cisco_meraki', 'crc_errors_error', 'CRC errors detected', 'physical'],
    ['cisco_meraki', 'unreachable', 'Unreachable device', 'offline'],
    ['juniper_mist', 'sw_bgp_neighbor_state_changed', 'BGP Neighbor State Changed', 'routing'],
    ['juniper_mist', 'sw_bad_optics', 'Switch Bad Optics', 'physical'],
    ['aruba_central', 'Switch CPU Utilization', 'Switch CPU Utilization', 'hardware'],
    ['aruba_central', 'Gateway Uplink Down', 'Gateway Uplink Down', 'wan'],
    ['aruba_central', 'Port Flaps', 'Port Flaps', 'flap'],
  ])('%s %s gets its family\'s advice', (provider, type, name, family) => {
    const guide = guideFor(alarm(provider, type, name));
    expect(guide).toMatchObject({ match: 'family', family });
    expect(guide.checks.length).toBeGreaterThan(0);
  });

  test('one that fits no family gets the general advice, which says it is general', () => {
    const guide = guideFor(alarm('aruba_central', 'Something Quite New'));
    expect(guide).toMatchObject({ match: 'general', family: null });
    expect(guide.meaning).toMatch(/no advice of its own/);
  });
});

test('an alarm links to its vendor\'s documentation; an alert has none', () => {
  expect(guideFor(alarm('aruba_central', 'AP Reboot', 'AP Reboot', { data: { deviceType: 'Access Point' } })).doc.url).toMatch(/list-ap-alerts/);
  expect(guideFor(alarm('aruba_central', 'Access Port Flaps')).doc.url).toMatch(/port-flap-alert/);
  expect(guideFor(alarm('juniper_mist', 'missing_vlan', 'Missing VLAN', { alarmCategory: 'marvis' })).doc.url).toMatch(/marvis/);
  expect(guideFor({ kind: 'alert', rule: 'device.offline' }).doc).toBeNull();
});
