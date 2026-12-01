// Small repo lint: every script parses, and the extension source avoids the things its CSP and
// privacy promises rule out.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'dist', 'dist-test', '.git', 'coverage']);
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    if (SKIP.has(f)) continue;
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(m?js)$/.test(f)) files.push(p);
  }
}(root));

const errors = [];
for (const f of files) {
  try {
    execFileSync('node', ['--check', f], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`${relative(root, f)}: ${String(err.stderr || err.message).split('\n').slice(0, 3).join(' ')}`);
  }
}

const RULES = [
  [/\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write/, 'HTML strings are not allowed; build nodes with src/shared/dom.js'],
  [/\beval\s*\(|new Function\s*\(/, 'no eval / new Function (extension CSP)'],
  [/setTimeout\s*\(\s*['"`]|setInterval\s*\(\s*['"`]/, 'no string timers'],
  [/https?:\/\/(?!cursor\.com|localhost|www\.w3\.org)[a-z0-9.-]+\.[a-z]{2,}/i, 'only cursor.com may be referenced'],
];
for (const f of files.filter((p) => relative(root, p).startsWith('src/'))) {
  const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  for (const [re, why] of RULES) if (re.test(text)) errors.push(`${relative(root, f)}: ${why}`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`lint ok (${files.length} files)`);
