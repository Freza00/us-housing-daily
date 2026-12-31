// Cache keys are content-addressed, not hand-maintained release dates. Refresh
// only first-party entrypoint tags; never modify the inline issue payload.
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const token = contents => createHash('sha256').update(contents).digest('hex').slice(0, 16);
function versioned(text, rx, version, name) {
  if ([...text.matchAll(rx)].length !== 1) throw new Error(`Expected exactly one versioned reference for ${name}`);
  return text.replace(rx, (_, prefix) => prefix + version);
}
export async function publicAssetVersions(root = publicDir) {
  const read = name => fs.readFile(path.join(root, name), 'utf8');
  const [currentApp, currentIndex, cards, starfield, style] = await Promise.all(
    ['app.js', 'index.html', 'daily-cards.mjs', 'starfield.mjs', 'style.css'].map(read));
  const app = versioned(versioned(currentApp, /(from ['"]\.\/daily-cards\.mjs\?v=)[a-zA-Z0-9_-]+(?=['"])/g,
    token(cards), 'daily-cards.mjs'), /(import\(['"]\.\/starfield\.mjs\?v=)[a-zA-Z0-9_-]+(?=['"]\))/g, token(starfield), 'starfield.mjs');
  const index = versioned(versioned(currentIndex, /(<script type="module" src="\/app\.js\?v=)[a-zA-Z0-9_-]+(?="><\/script>)/g,
    token(app), 'app.js'), /(<link rel="stylesheet" href="\/style\.css\?v=)[a-zA-Z0-9_-]+(?="\s*\/?>)/g, token(style), 'style.css');
  return { app, index, matches: app === currentApp && index === currentIndex };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app, index, matches } = await publicAssetVersions();
  if (!matches) {
    await fs.writeFile(path.join(publicDir, 'app.js'), app);
    await fs.writeFile(path.join(publicDir, 'index.html'), index);
  }
  console.log(matches ? 'Public asset versions already match contents.' : 'Updated public asset version tags.');
}
