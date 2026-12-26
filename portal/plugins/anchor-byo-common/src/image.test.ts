import { matchRegistry, parseImageName } from './image';

describe('images', () => {
  it('needs a written-out registry host', () => {
    expect(parseImageName('ghcr.io/acme/users')).toEqual({
      host: 'ghcr.io',
      path: 'acme/users',
    });
    expect(parseImageName('localhost:5000/users')?.host).toBe('localhost:5000');
    for (const bad of [
      'users',
      'acme/users',
      'ghcr.io/acme/users:1.0',
      'ghcr.io/../users',
      'ghcr.io//users',
      'https://ghcr.io/acme/users',
      'me@ghcr.io/acme/users',
    ]) {
      expect(parseImageName(bad)).toBeUndefined();
    }
  });

  it('matches whole path parts of the allowed registries', () => {
    const allowed = ['ghcr.io/acme', 'registry.acme.test'];
    expect(matchRegistry('ghcr.io/acme/users', allowed)).toBe('ghcr.io/acme');
    expect(matchRegistry('registry.acme.test/a/b', allowed)).toBe(
      'registry.acme.test',
    );
    expect(matchRegistry('ghcr.io/acme-evil/users', allowed)).toBeUndefined();
    expect(
      matchRegistry('registry.acme.test.evil.io/a', allowed),
    ).toBeUndefined();
    expect(matchRegistry('ghcr.io/acme', allowed)).toBeUndefined();
    expect(matchRegistry('ghcr.io/acme/users', [])).toBeUndefined();
  });
});
