// npm run build        -> dist/       the unpacked extension (load this folder in Chrome)
// npm run build:test   -> dist-test/  same code, pointed at the local mock server, with test hooks
import { build } from 'esbuild';
import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from '../src/manifest.js';
import { renderIcon } from './icons.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isTest = process.argv.includes('--test');
const mockPort = Number(process.env.MOCK_PORT || 4787);
const testOrigin = isTest ? `http://localhost:${mockPort}` : null;
const out = join(root, isTest ? 'dist-test' : 'dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });

await build({
  entryPoints: {
    background: join(root, 'src/background/sw.js'),
    popup: join(root, 'src/popup/popup.js'),
    dashboard: join(root, 'src/dashboard/dashboard.js'),
  },
  outdir: out,
  bundle: true,
  format: 'iife', // a classic worker script: sql.js expects importScripts to exist
  target: 'chrome116',
  platform: 'browser',
  loader: { '.sql': 'text' },
  minifySyntax: true, // folds the build-time constants so the production build drops the test hooks
  alias: { 'sql.js': join(root, 'node_modules/sql.js/dist/sql-wasm-browser.js') },
  define: {
    __API_ORIGIN__: JSON.stringify(testOrigin ?? 'https://cursor.com'),
    __TEST_BUILD__: String(isTest),
  },
  logLevel: 'warning',
});

await build({
  entryPoints: { popup: join(root, 'src/popup/popup.css'), dashboard: join(root, 'src/dashboard/dashboard.css') },
  outdir: out,
  bundle: true,
  logLevel: 'warning',
});

copyFileSync(join(root, 'src/popup/popup.html'), join(out, 'popup.html'));
copyFileSync(join(root, 'src/dashboard/dashboard.html'), join(out, 'dashboard.html'));
copyFileSync(join(root, 'node_modules/sql.js/dist/sql-wasm-browser.wasm'), join(out, 'sql-wasm.wasm'));
for (const size of [16, 32, 48, 128]) writeFileSync(join(out, 'icons', `${size}.png`), renderIcon(size));
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(buildManifest({ version: pkg.version, testOrigin }), null, 2)}\n`);
cpSync(join(root, '_locales'), join(out, '_locales'), { recursive: true });
console.log(`built ${isTest ? 'TEST ' : ''}extension -> ${out}`);
