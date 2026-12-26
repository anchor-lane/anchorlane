#!/usr/bin/env node
// Renders a golden-path template exactly as the scaffolder does, through the Backstage
// scaffolder dry-run API, and writes the resulting workspace to a directory.
//
//   node scripts/render-template.mjs <template dir> <output dir> [name]
//
// Needs a running portal backend with guest auth (cd portal && yarn workspace backend start).
// Env: BACKSTAGE_URL (default http://localhost:7007), ANCHOR_TEMPLATE_VALUES (JSON merged over
// the default form values). Nothing is published: publish:* and catalog:register only log.

import { mkdir, readFile, readdir, rm, stat, writeFile, chmod } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The portal already depends on `yaml`; reuse it rather than adding a root package.json.
const { parse: parseYaml } = createRequire(path.join(repoRoot, 'portal/package.json'))('yaml');

const [templateDir, outDir, name = 'demo-svc'] = process.argv.slice(2);
if (!templateDir || !outDir) {
  console.error('usage: render-template.mjs <template dir> <output dir> [name]');
  process.exit(2);
}
const backend = process.env.BACKSTAGE_URL ?? 'http://localhost:7007';

const values = {
  name,
  description: `Dry-run render of ${path.basename(path.resolve(templateDir))}`,
  owner: 'group:default/team-demo',
  system: 'system:default/anchor',
  repoUrl: `github.com?owner=anchor-lane&repo=${name}`,
  ...JSON.parse(process.env.ANCHOR_TEMPLATE_VALUES ?? '{}'),
};

async function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = path.posix.join(prefix, entry.name);
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(abs, rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

const template = parseYaml(await readFile(path.join(templateDir, 'template.yaml'), 'utf8'));
const directoryContents = await Promise.all(
  (await listFiles(templateDir)).map(async (rel) => ({
    path: rel,
    base64Content: (await readFile(path.join(templateDir, rel))).toString('base64'),
  })),
);

const guest = await fetch(`${backend}/api/auth/guest/refresh?optional&env=development`);
if (!guest.ok) throw new Error(`guest sign-in failed: ${guest.status} ${await guest.text()}`);
const { backstageIdentity } = await guest.json();

const res = await fetch(`${backend}/api/scaffolder/v2/dry-run`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${backstageIdentity.token}`,
  },
  body: JSON.stringify({ template, values, secrets: {}, directoryContents }),
});
const body = await res.json();
if (!res.ok) {
  console.error(JSON.stringify(body, null, 2));
  process.exit(1);
}

for (const entry of body.log ?? []) {
  const { stepId, status, message } = entry.body ?? {};
  if (message) console.log(`[${stepId ?? '-'}${status ? `/${status}` : ''}] ${message}`);
}
console.log('output:', JSON.stringify(body.output, null, 2));

await rm(outDir, { recursive: true, force: true });
for (const file of body.directoryContents) {
  const target = path.join(outDir, file.path);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, Buffer.from(file.base64Content, 'base64'));
  if (file.executable) await chmod(target, 0o755);
}
const failed = (body.log ?? []).some((e) => e.body?.status === 'failed');
console.log(`${body.directoryContents.length} files written to ${outDir}`);
if (failed || !(await stat(outDir).catch(() => null))) process.exit(1);
