import YAML from 'yaml';
import { readAppEntity } from './entity';

const read = (over: { metadata?: object; spec?: object; kind?: string } = {}) =>
  readAppEntity({
    team: 'acme',
    app: 'users',
    content: YAML.stringify({
      kind: over.kind ?? 'Component',
      metadata: { name: 'users', ...over.metadata },
      spec: { owner: 'acme', ...over.spec },
    }),
  });

describe('readAppEntity', () => {
  it('takes the description and derives the rest', () => {
    const entity = read({
      metadata: {
        description: 'Users',
        namespace: 'other',
        tags: ['node', 'Not A Tag', 3],
        links: [
          { url: 'https://users.test', title: 'App' },
          { url: 'ftp://files.test' },
        ],
        annotations: {
          'backstage.io/techdocs-ref': 'url:https://internal.test/',
          'argocd/app-name': 'portal',
        },
      },
      spec: { type: 'service', lifecycle: 'production', system: 'shop' },
    });
    expect(entity.metadata).toMatchObject({
      namespace: 'acme',
      name: 'users',
      description: 'Users',
      tags: ['node'],
      links: [{ url: 'https://users.test', title: 'App' }],
    });
    expect(entity.metadata.annotations).toEqual({
      'backstage.io/managed-by-location': 'anchor-byo:acme/users',
      'backstage.io/managed-by-origin-location': 'anchor-byo:acme/users',
      'anchor.dev/byo-team': 'acme',
      'backstage.io/kubernetes-label-selector':
        'app.kubernetes.io/name=users,anchor.dev/team=acme',
      'argocd/app-name': 'acme--users-dev',
      'grafana/dashboard-selector': "tags @> 'users' && tags @> 'acme'",
    });
    expect(entity.spec).toEqual({
      type: 'service',
      lifecycle: 'production',
      owner: 'group:default/acme',
      system: 'default/shop',
    });
  });

  it.each([
    [{ spec: { owner: 'platform' } }, 'spec.owner must be acme'],
    [{ spec: { owner: 'user:default/acme' } }, 'spec.owner must be acme'],
    [{ spec: { owner: undefined } }, 'spec.owner must be acme'],
    [{ metadata: { name: 'portal' } }, 'metadata.name must be users'],
    [{ kind: 'Template' }, 'the kind must be Component'],
    [{ kind: 'User' }, 'the kind must be Component'],
  ])('refuses %j', (over, message) => {
    expect(() => read(over)).toThrow(message);
  });

  it('refuses several documents and YAML bombs', () => {
    for (const content of [
      'kind: Component\n---\nkind: Template\n',
      'a: &a [1,1]\nb: &b [*a,*a]\nkind: Component\n',
      '{',
    ]) {
      expect(() =>
        readAppEntity({ team: 'acme', app: 'users', content }),
      ).toThrow('not one valid YAML document');
    }
  });
});
