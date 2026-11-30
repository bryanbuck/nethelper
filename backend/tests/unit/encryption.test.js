const encryption = require('../../src/utils/encryption');

function withKey(key, fn) {
  const saved = process.env.ENCRYPTION_KEY;
  if (key === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = key;
  try {
    return fn();
  } finally {
    process.env.ENCRYPTION_KEY = saved;
  }
}

describe('utils/encryption', () => {
  test('round-trips a value', () => {
    const cipher = encryption.encrypt('s3cret!');
    expect(cipher).not.toContain('s3cret');
    expect(cipher.split(':')).toHaveLength(4);
    expect(encryption.decrypt(cipher)).toBe('s3cret!');
  });

  test('uses a fresh salt and IV every time', () => {
    expect(encryption.encrypt('same')).not.toBe(encryption.encrypt('same'));
  });

  test('fails to decrypt under a different key', () => {
    const cipher = encryption.encrypt('s3cret!');
    expect(() => withKey('another-key-0123456789abcdef0123456789', () => encryption.decrypt(cipher)))
      .toThrow('Failed to decrypt data');
  });

  test('rejects tampered ciphertext (GCM auth tag)', () => {
    const [salt, iv, body, tag] = encryption.encrypt('s3cret!').split(':');
    const flipped = (body[0] === 'a' ? 'b' : 'a') + body.slice(1);
    expect(() => encryption.decrypt([salt, iv, flipped, tag].join(':'))).toThrow('Failed to decrypt data');
  });

  test('has no fallback key', () => {
    expect(() => withKey(undefined, () => encryption.encrypt('x'))).toThrow('Failed to encrypt data');
    expect(() => withKey(undefined, () => encryption.key)).toThrow(/ENCRYPTION_KEY is not set/);
  });

  describe('derived-key cache', () => {
    const crypto = require('crypto');
    let pbkdf2;
    beforeEach(() => { pbkdf2 = jest.spyOn(crypto, 'pbkdf2Sync'); });
    afterEach(() => pbkdf2.mockRestore());

    test('decrypting a stored value again derives no key', () => {
      const cipher = encryption.encrypt('s3cret!');
      pbkdf2.mockClear();
      expect(encryption.decrypt(cipher)).toBe('s3cret!');
      expect(encryption.decrypt(cipher)).toBe('s3cret!');
      expect(pbkdf2).not.toHaveBeenCalled();
    });

    test('another master key never reuses a cached key', () => {
      const cipher = encryption.encrypt('s3cret!');
      pbkdf2.mockClear();
      expect(() => withKey('another-key-0123456789abcdef0123456789', () => encryption.decrypt(cipher)))
        .toThrow('Failed to decrypt data');
      expect(pbkdf2).toHaveBeenCalledTimes(1);
      // Back under the first key: derived again, and still right.
      expect(encryption.decrypt(cipher)).toBe('s3cret!');
    });

    test('stays bounded, dropping the least recently used', () => {
      const first = encryption.encrypt('first');
      // 500 real derivations would take a minute; the cache doesn't care what the key is.
      pbkdf2.mockImplementation(() => Buffer.alloc(32));
      for (let i = 0; i < 500; i += 1) encryption.deriveKey(Buffer.from(`salt-${i}`));
      expect(encryption.derived.size).toBe(500);
      pbkdf2.mockRestore();
      pbkdf2 = jest.spyOn(crypto, 'pbkdf2Sync');
      expect(encryption.decrypt(first)).toBe('first');
      expect(pbkdf2).toHaveBeenCalledTimes(1);
    });
  });

  test('passes empty values through as null', () => {
    expect(encryption.encrypt('')).toBeNull();
    expect(encryption.decrypt(null)).toBeNull();
  });

  test('field helpers encrypt, decrypt, and mask only the named fields', () => {
    const row = { username: 'admin', password: 'pw', apiKey: 'k', apiSecret: 's' };
    const enc = encryption.encryptFields(row);
    expect(enc.username).toBe('admin');
    expect(enc.password).not.toBe('pw');
    expect(encryption.decryptFields(enc)).toEqual(row);
    expect(encryption.maskFields(row)).toEqual({ ...row, password: '***', apiSecret: '***' });
    expect(row.password).toBe('pw'); // inputs are not mutated
  });
});
