// Start the mock server and Chrome (headless, the TEST build loaded as an extension).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startMock, SESSION_COOKIE } from '../mock-server/server.js';
import { createWorld } from '../mock-server/world.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DAY = 24 * 60 * 60 * 1000;
export const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

export function buildTestExtension(port) {
  execFileSync('node', [join(root, 'scripts', 'build.mjs'), '--test'], { env: { ...process.env, MOCK_PORT: String(port) }, stdio: 'inherit' });
  return join(root, 'dist-test');
}

// Options: `userDataDir` reuses a Chrome profile (a browser restart), `mock` reuses a running mock
// server, `build: false` keeps the dist-test already built. close({ keepProfile, keepMock }) leaves them for the next launch.
export async function launch({ port = 4787, world, userDataDir: profile, mock: runningMock, build = true } = {}) {
  const extDir = build ? buildTestExtension(port) : join(root, 'dist-test');
  const mock = runningMock || await startMock({ port, world: world || createWorld({ cycleStart: Date.UTC(2026, 9, 1) }) });
  const userDataDir = profile || mkdtempSync(join(tmpdir(), 'cursor-usage-e2e-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir,
    pipe: true,
    enableExtensions: [extDir],
    args: ['--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars'],
  });
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'), { timeout: 20000 });
  const extId = new URL(swTarget.url()).host;
  const page = await browser.newPage();
  await page.setCookie({ name: 'cursor_session', value: 'synthetic-session', domain: 'localhost', path: '/', sameSite: 'Lax' });
  async function sw() {
    return (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'))).worker();
  }
  return {
    browser, mock, page, extId, extDir, sw, cookie: SESSION_COOKIE, userDataDir,
    url: (file) => `chrome-extension://${extId}/${file}`,
    async control(body) {
      await fetch(`http://localhost:${port}/__control`, { method: 'POST', body: JSON.stringify(body) });
    },
    async close({ keepProfile = false, keepMock = false } = {}) {
      await browser.close().catch(() => {});
      if (!keepMock) await mock.close();
      if (!keepProfile) rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

// Run the collector once inside the extension (test build only).
export async function runCollector(ctx, now) {
  return ctx.page.evaluate((n) => chrome.runtime.sendMessage({ type: 'cu:test-run', now: n }), now);
}
