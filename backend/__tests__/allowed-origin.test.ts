import { describe, expect, it } from 'vitest';

import { ALLOWED_ORIGIN, allowedOriginFromEnv } from '../shared/api-response';

describe('allowedOriginFromEnv', () => {
  it.each([{}, { ALLOWED_ORIGIN: '' }, { ALLOWED_ORIGIN: '   ' }])(
    'defaults to the production origin for %j',
    (env) => {
      expect(allowedOriginFromEnv(env)).toBe('https://cashight.nghuy.link');
    },
  );

  it('accepts the hostname the new stack runs on during the rollout', () => {
    expect(allowedOriginFromEnv({ ALLOWED_ORIGIN: 'https://cashight-test.nghuy.link' })).toBe(
      'https://cashight-test.nghuy.link',
    );
  });

  it('ignores surrounding whitespace', () => {
    expect(allowedOriginFromEnv({ ALLOWED_ORIGIN: ' https://cashight-test.nghuy.link\n' })).toBe(
      'https://cashight-test.nghuy.link',
    );
  });

  it.each([
    '*',
    'null',
    'https://*.nghuy.link',
    'http://cashight-test.nghuy.link',
    'cashight-test.nghuy.link',
    'https://cashight-test.nghuy.link/',
    'https://cashight-test.nghuy.link/signin',
    'https://cashight-test.nghuy.link:443',
    'https://CASHIGHT-TEST.nghuy.link',
    'https://cashight.nghuy.link,https://cashight-test.nghuy.link',
    'https://cashight.nghuy.link https://cashight-test.nghuy.link',
  ])('refuses %j', (value) => {
    expect(() => allowedOriginFromEnv({ ALLOWED_ORIGIN: value })).toThrow(
      'Invalid configuration: ALLOWED_ORIGIN',
    );
  });
});

describe('ALLOWED_ORIGIN', () => {
  it('is the production origin when the variable is unset, as in every Lambda', () => {
    expect(ALLOWED_ORIGIN).toBe('https://cashight.nghuy.link');
  });
});
