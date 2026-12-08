const { destinationOf, sameDestination } = require('../../src/utils/url-destination');

describe('url-destination', () => {
  test('scheme, host and port; default ports and case left out', () => {
    expect(destinationOf('https://Hooks.Example.com/a?b=1')).toBe('https://hooks.example.com');
    expect(destinationOf('https://hooks.example.com:443/a')).toBe('https://hooks.example.com');
    expect(destinationOf('http://hooks.example.com:8080/a')).toBe('http://hooks.example.com:8080');
    expect(destinationOf('https://user:pw@hooks.example.com/a')).toBe('https://hooks.example.com');
    expect(destinationOf('https://[::1]:9000/')).toBe('https://[::1]:9000');
  });

  test('templated and unusable values', () => {
    expect(destinationOf('https://{{device.ipAddress}}/x')).toBe('https://{{device.ipaddress}}');
    expect(destinationOf('not a url')).toBeNull();
    expect(destinationOf('')).toBeNull();
    expect(destinationOf(undefined)).toBeNull();
  });

  test('sameDestination needs a destination on both sides', () => {
    expect(sameDestination('https://a.example/x', 'https://A.example:443/y')).toBe(true);
    expect(sameDestination('https://a.example/x', 'http://a.example/x')).toBe(false);
    expect(sameDestination('https://a.example/x', 'https://b.example/x')).toBe(false);
    expect(sameDestination(null, null)).toBe(false);
    expect(sameDestination('', '')).toBe(false);
  });
});
