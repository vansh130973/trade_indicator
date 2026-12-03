import { describe, expect, it } from 'vitest';
import { loadEnvConfig } from '@tradepulse/shared';

describe('SMTP environment configuration', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['1', true],
    ['0', false],
    ['TRUE', true],
    ['FALSE', false],
  ])('parses SMTP_SECURE=%s as %s', (value, expected) => {
    const env = loadEnvConfig({
      NODE_ENV: 'test',
      SMTP_SECURE: value,
    });

    expect(env.SMTP_SECURE).toBe(expected);
  });

  it('rejects invalid boolean values', () => {
    expect(() =>
      loadEnvConfig({
        NODE_ENV: 'test',
        SMTP_SECURE: 'invalid',
      }),
    ).toThrow();
  });

  it('allows SMTP_SECURE to be omitted', () => {
    const env = loadEnvConfig({
      NODE_ENV: 'test',
    });

    expect(env.SMTP_SECURE).toBeUndefined();
  });
});
