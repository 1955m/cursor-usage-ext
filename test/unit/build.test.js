import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = join(root, 'dist');

describe('production build', () => {
  execFileSync('node', [join(root, 'scripts', 'build.mjs')], { stdio: 'pipe' });
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  const read = (f) => readFileSync(join(dist, f), 'utf8');

  it('contains neither the local mock host nor the test hooks', () => {
    for (const f of readdirSync(dist).filter((n) => /\.(js|json|html|css)$/.test(n))) {
      expect(read(f), f).not.toMatch(/localhost|cu:test-/);
    }
  });

  it('production talks only to cursor.com and ships both languages', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.default_locale).toBe('en');
    expect(manifest.name).toBe('__MSG_appName__');
    expect(manifest.description).toBe('__MSG_appDescription__');
    expect(manifest.action.default_title).toBe('__MSG_actionTitle__');
    expect(manifest.host_permissions).toEqual(['https://cursor.com/*']);
    expect(manifest.permissions).toEqual(['alarms', 'storage', 'declarativeNetRequest']);
    expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'self' https://cursor.com;");
    expect(read('background.js')).not.toMatch(/sync-config\.json/);
    expect(JSON.stringify(manifest)).not.toMatch(/18765/);
    expect(existsSync(join(dist, '_locales/en/messages.json'))).toBe(true);
    expect(existsSync(join(dist, '_locales/zh_HK/messages.json'))).toBe(true);
  });

  it('ships every file the manifest and the pages refer to', () => {
    const need = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_page, ...Object.values(manifest.icons), 'sql-wasm.wasm', 'popup.js', 'popup.css', 'dashboard.js', 'dashboard.css', '_locales/en/messages.json', '_locales/zh_HK/messages.json'];
    for (const f of need) expect(existsSync(join(dist, f)), f).toBe(true);
  });

  it('pages have no inline script or style and load only local files', () => {
    for (const page of ['popup.html', 'dashboard.html']) {
      const html = read(page);
      expect(html, page).not.toMatch(/<script(?![^>]*\ssrc=)/i);
      expect(html, page).not.toMatch(/\son[a-z]+=|style=|<style|https?:\/\//i);
    }
  });

  it('the service worker is a classic script (no import/export)', () => {
    expect(manifest.background.type).toBeUndefined();
    expect(read('background.js')).not.toMatch(/^\s*(import|export)\s/m);
  });

  it('the wasm file is the one bundled with sql.js', () => {
    const a = readFileSync(join(dist, 'sql-wasm.wasm'));
    const b = readFileSync(join(root, 'node_modules/sql.js/dist/sql-wasm-browser.wasm'));
    expect(a.equals(b)).toBe(true);
  });
});
