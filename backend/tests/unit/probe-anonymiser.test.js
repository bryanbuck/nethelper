/**
 * scripts/probe-cloud.js Anonymiser: what a tester's .anon.json captures
 * must not carry. Meraki first (network ids, serials and the org id inside
 * paths, client user names).
 */
jest.mock('../../src/config/database', () => ({ connectDatabase: jest.fn(), disconnectDatabase: jest.fn(), getPrisma: jest.fn() }));
jest.mock('../../src/config/redis', () => ({ connectRedis: jest.fn(), disconnectRedis: jest.fn() }));

const { Anonymiser } = require('../../scripts/probe-cloud');

describe('probe Anonymiser', () => {
  test('Meraki network ids, serials and the org id are replaced in values and inside paths, consistently', () => {
    const a = new Anonymiser();
    a.addEmbedded('2930418', '100001');
    const reply = [
      { id: 'L_646829496481105433', organizationId: '2930418', name: 'Main Office' },
      { serial: 'Q2HP-ABCD-1234', networkId: 'L_646829496481105433', url: 'https://n123.meraki.com/o/x/manage' },
    ];
    a.learn(reply);
    const out = a.walk(reply);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/646829496481105433|Q2HP-ABCD-1234|2930418/);
    expect(out[0].id).toBe(out[1].networkId); // the link between replies survives
    expect(out[0].organizationId).toBe('100001');

    const path = a.text('/organizations/2930418/networks/L_646829496481105433/clients');
    expect(path).toBe(`/organizations/100001/networks/${out[0].id}/clients`);
    expect(a.text('device-Q2HP-ABCD-1234-settings')).toBe(`device-${out[1].serial}-settings`);
  });

  test('client user names are replaced whatever the vendor calls the key', () => {
    const a = new Anonymiser();
    const out = a.walk([{ user: 'jdoe@corp.example' }, { userName: 'jdoe@corp.example' }, { username: ['asmith'] }]);
    expect(out[0].user).toBe(out[1].userName);
    expect(JSON.stringify(out)).not.toMatch(/jdoe|asmith/);
  });
});
