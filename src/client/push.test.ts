// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { decodeApplicationServerKey } from './push';

describe('decodeApplicationServerKey', () => {
  it('decodes a base64url VAPID key into raw bytes', () => {
    expect(Array.from(decodeApplicationServerKey('AQID'))).toEqual([1, 2, 3]);
  });

  it('restores stripped padding and the URL-safe alphabet', () => {
    // `+/8=` in standard base64 is `-_8` in base64url, as browsers deliver it.
    expect(Array.from(decodeApplicationServerKey('-_8'))).toEqual([251, 255]);
  });
});
