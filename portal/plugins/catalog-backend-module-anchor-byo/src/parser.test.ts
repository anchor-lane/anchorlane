import { parseEntities } from './parser';

async function parse(yaml: string) {
  const found: string[] = [];
  for await (const r of parseEntities({
    data: Buffer.from(yaml),
    location: { type: 'url', target: 'https://git.test/catalog-info.yaml' },
  })) {
    if (r.type === 'entity') found.push(r.entity.metadata.name);
    else if (r.type === 'error') found.push(`error: ${r.error.message}`);
  }
  return found;
}
const entity = (metadata: string) =>
  `apiVersion: backstage.io/v1alpha1\nkind: Component\nmetadata: ${metadata}\nspec: {}\n`;

describe('parseEntities', () => {
  it('reads normal entries', async () => {
    expect(
      await parse(
        [
          entity('{ name: a }'),
          entity('{ name: b, namespace: default }'),
          entity('{ name: c, namespace: Default }'),
        ].join('---\n'),
      ),
    ).toEqual(['a', 'b', 'c']);
  });

  it('refuses an entry that takes the place of a team’s app', async () => {
    const found = await parse(
      [
        entity('{ name: users, namespace: acme }'),
        entity('{ name: x, annotations: { anchor.dev/byo-team: acme } }'),
        entity('{ name: ok }'),
      ].join('---\n'),
    );
    expect(found).toHaveLength(3);
    expect(found[0]).toContain('for apps that teams bring');
    expect(found[1]).toContain('for apps that teams bring');
    expect(found[2]).toBe('ok');
  });
});
