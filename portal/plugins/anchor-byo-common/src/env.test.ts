import { looksSecret, mustBeSecret, parseDotenv } from './env';

const read = (text: string) =>
  Object.fromEntries(parseDotenv(text).entries.map(e => [e.key, e.value]));

describe('parseDotenv', () => {
  it('reads the usual forms', () => {
    expect(
      read(
        [
          '\uFEFF# comment',
          'PLAIN=a value # why',
          'export EXPORTED=1',
          ' SPACED = x ',
          'HASH=a#b',
          'EMPTY=',
          'ONLY_COMMENT= # nothing',
          'URL=https://x.test/?a=b&c=d',
          "SINGLE='a \\n # b'",
          'DOUBLE="a\\nb \\"c\\"" # why',
          'TWICE=1',
          'TWICE=2',
        ].join('\r\n'),
      ),
    ).toEqual({
      PLAIN: 'a value',
      EXPORTED: '1',
      SPACED: 'x',
      HASH: 'a#b',
      EMPTY: '',
      ONLY_COMMENT: '',
      URL: 'https://x.test/?a=b&c=d',
      SINGLE: 'a \\n # b',
      DOUBLE: 'a\nb "c"',
      TWICE: '2',
    });
  });

  it('reads a value over several lines', () => {
    expect(read('KEY="one\n  two=2\nthree"\nNEXT=1')).toEqual({
      KEY: 'one\n  two=2\nthree',
      NEXT: '1',
    });
  });

  it('names the line of an error, never its text', () => {
    const { entries, errors } = parseDotenv(
      'A=1\nhunter2\nBAD-KEY=hunter2\nOPEN="hunter2',
    );
    expect(entries).toEqual([{ key: 'A', value: '1' }]);
    expect(errors.map(e => e.line)).toEqual([2, 3, 4]);
    expect(JSON.stringify(errors)).not.toContain('hunter2');
  });
});

it('leaves out a key without quotes, and does not read its lines as settings', () => {
  const { entries, errors } = parseDotenv(
    [
      'A=1',
      'KEY=-----BEGIN PRIVATE KEY-----',
      'canary',
      'Y2FuYXJ5=',
      '-----END PRIVATE KEY-----',
      'B=2',
    ].join('\n'),
  );
  expect(entries.map(e => e.key)).toEqual(['A', 'B']);
  expect(errors).toEqual([
    { line: 2, message: 'a key with several lines needs quotes around it' },
  ]);
});

describe('secret settings', () => {
  it.each([
    ['DB_PASSWORD', 'x'],
    ['githubToken', 'x'],
    ['STRIPE_API_KEY', 'x'],
    ['DATABASE_URL', 'postgres://db/app'],
    ['REDIS', 'redis://:pw@cache:6379'],
    ['CERT', '-----BEGIN RSA PRIVATE KEY-----\nx'],
    ['DB_CONNECTION', 'Server=db;User Id=sa;Password=x;'],
    ['QUEUE', 'amqp://mq?user=a&pwd=x'],
    ['STRIPE', `sk_live_${'a'.repeat(24)}`],
    ['GH', `ghp_${'a'.repeat(36)}`],
    ['AWS', `AKIA${'A'.repeat(16)}`],
    ['JWT', `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.c`],
  ])('%s must be a secret', (key, value) => {
    expect(mustBeSecret(key, value)).toBe(true);
    expect(looksSecret(key, value)).toBe(true);
  });

  it.each([['SENTRY_DSN'], ['MAP_KEY'], ['SESSION_NAME']])(
    '%s is only suggested',
    key => {
      expect(mustBeSecret(key, 'x')).toBe(false);
      expect(looksSecret(key, 'x')).toBe(true);
    },
  );

  it.each([
    ['LOG_LEVEL', 'info'],
    ['USERS_URL', 'http://users:3000'],
    ['KEYBOARD', 'x'],
    ['AUTHOR', 'x'],
    ['RESET_URL', 'https://users.test/reset?password='],
  ])('%s is plain', (key, value) => {
    expect(looksSecret(key, value)).toBe(false);
  });
});
