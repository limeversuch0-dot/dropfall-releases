// Generates dist/sw.js with a precache list of every built file, so the game
// runs fully offline after the first load (PWA). Run after `vite build`.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = process.cwd();
const dist = join(root, 'dist');
const templatePath = join(root, 'tools', 'sw-template.js');

if (!existsSync(dist)) {
  console.error('[build-sw] dist/ not found - run vite build first');
  process.exit(1);
}
if (!existsSync(templatePath)) {
  console.error('[build-sw] tools/sw-template.js not found');
  process.exit(1);
}

const files = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full);
    else files.push({ full, rel: relative(dist, full).split(sep).join('/'), size: st.size });
  }
}
walk(dist);

const skip = new Set(['sw.js', 'downloads/Dropfall-Offline.zip']);
const precache = ['./'];
for (const f of files.sort((a, b) => a.rel.localeCompare(b.rel))) {
  if (skip.has(f.rel)) continue;
  if (/\.(zip|map)$/i.test(f.rel)) continue;
  precache.push(f.rel);
  // 'index.html' is already covered by './' but list it explicitly for navigation fallback.
}
if (!precache.includes('index.html')) precache.push('index.html');

const hash = createHash('sha256');
for (const f of files) hash.update(`${f.rel}:${f.size};`);
hash.update(readFileSync(join(root, 'src', 'engine.ts')));
const version = hash.digest('hex').slice(0, 10);

const template = readFileSync(templatePath, 'utf8');
const out = template
  .replace('__VERSION__', version)
  .replace('__PRECACHE__', JSON.stringify(precache, null, 2));
writeFileSync(join(dist, 'sw.js'), out);

const total = files.reduce((n, f) => n + f.size, 0);
console.log(`[build-sw] precached ${precache.length} URLs (${(total / 1048576).toFixed(2)} MiB) - version ${version}`);
