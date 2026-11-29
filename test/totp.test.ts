import { describe, expect, it } from 'vitest';
import { base32Decode, generateTotp } from '../src/alexandrie/totp.js';

// RFC 6238 Appendix B test vectors (SHA-1, secret "12345678901234567890").
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP', () => {
  it('decodes base32', () => {
    expect(base32Decode(SECRET).toString('ascii')).toBe('12345678901234567890');
    expect(base32Decode('gezd gnbv====').toString('ascii')).toBe('12345');
    expect(() => base32Decode('!!!')).toThrow();
  });

  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
  ])('matches RFC vector at T=%i', (t, code) => {
    expect(generateTotp(SECRET, t * 1000, 30, 8)).toBe(code);
    expect(generateTotp(SECRET, t * 1000)).toBe(code.slice(-6));
  });
});
