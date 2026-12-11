import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, sha256Hex } from '../utils/crypto.js';

const TEST_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('AES-256-GCM secret encryption utilities', () => {
  it('encrypts and decrypts secrets round-trip with unique IVs', () => {
    const plaintext = 'AIzaSy-test-secret-credential-12345';
    const enc1 = encryptSecret(plaintext, TEST_HEX_KEY);
    const enc2 = encryptSecret(plaintext, TEST_HEX_KEY);

    expect(enc1).not.toBe(plaintext);
    expect(enc1).not.toBe(enc2);
    expect(decryptSecret(enc1, TEST_HEX_KEY)).toBe(plaintext);
    expect(decryptSecret(enc2, TEST_HEX_KEY)).toBe(plaintext);
  });

  it('fails decryption when ciphertext is tampered with', () => {
    const encrypted = encryptSecret('sensitive-token', TEST_HEX_KEY);
    const parts = encrypted.split(':');
    const tampered = `${parts[0]}:${parts[1]}:AAAA${parts[2]?.slice(4)}`;
    expect(() => decryptSecret(tampered, TEST_HEX_KEY)).toThrow();
  });

  it('produces deterministic 64-char SHA-256 hex digests', () => {
    const hash1 = sha256Hex('oauth-token-abc');
    const hash2 = sha256Hex('oauth-token-abc');
    expect(hash1).toHaveLength(64);
    expect(hash1).toBe(hash2);
  });
});
