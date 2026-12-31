import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { publicAssetVersions } from '../sync-public-assets.mjs';
import { sandbox } from './helpers.mjs';

test('public assets and their cache keys match exact content', async () => {
  assert.equal((await publicAssetVersions()).matches, true, 'Run node scripts/sync-public-assets.mjs before packaging frontend changes');
});

test('a changed rendering dependency invalidates both module and entrypoint without touching issue data', async t => {
  const root = path.join(await sandbox(t), 'public');
  for (const name of ['app.js', 'index.html', 'daily-cards.mjs', 'starfield.mjs', 'style.css']) {
    await fs.copyFile(new URL('../../public/' + name, import.meta.url), path.join(root, name));
  }
  const prior = await publicAssetVersions(root);
  await fs.appendFile(path.join(root, 'daily-cards.mjs'), '\n// fixture: changed rendering dependency\n');
  const next = await publicAssetVersions(root);
  assert.equal(next.matches, false);
  assert.notEqual(next.app, prior.app);
  assert.notEqual(next.index, prior.index);
  const inline = html => html.match(/<script id="initial-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  assert.equal(inline(next.index), inline(prior.index));
  assert.equal(await fs.readFile(path.join(root, 'app.js'), 'utf8'), prior.app, 'inspection must not mutate source');
});
