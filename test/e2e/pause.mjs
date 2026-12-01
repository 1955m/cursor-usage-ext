// End-to-end: pausing and resuming the 5-minute automatic update from the popup and the dashboard.
//   npm run test:e2e      (SHOTS_DIR=... keeps the pictures; default: the temp folder)
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { launch } from './harness.js';
import { namedWorld } from '../mock-server/worlds.js';

const PORT = Number(process.env.MOCK_PORT || 4787);
const SHOTS = process.env.SHOTS_DIR || join(tmpdir(), 'cursor-usage-shots');
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const shots = [];
const check = (name, fn) => {
  try {
    fn();
    checks.push(`ok   ${name}`);
  } catch (err) {
    checks.push(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
};
async function waitFor(fn, what, timeout = 20000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for ${what}`);
    await sleep(150);
  }
}

const realNow = Date.now();
const world = namedWorld('midCycleInstall', realNow);
let ctx = await launch({ port: PORT, world });
const text = (page) => page.evaluate(() => document.body.innerText);
const alarms = (page) => page.evaluate(() => chrome.alarms.getAll());
const stored = (page) => page.evaluate(async () => (await chrome.storage.local.get('autoUpdate')).autoUpdate ?? null);
const requests = () => ctx.mock.log.length;
// snapshots per cycle as the dashboard's history table shows them (7th column)
async function snapshotCount(page) {
  await page.goto(ctx.url('dashboard.html'));
  await sleep(1200);
  return page.$eval('#cycles tbody tr:first-child', (tr) => Number(tr.children[6].textContent.replace(/,/g, '')));
}

try {
  const { page } = ctx;
  await page.goto(ctx.url('popup.html'));
  await waitFor(async () => (await page.evaluate(async () => (await chrome.storage.local.get('status')).status))?.state === 'ok', 'the install run');

  /* ---------------------------------------------------------- fresh install runs */
  const a0 = await alarms(page);
  const s0 = await stored(page);
  check('a fresh install starts running: one repeating 5-minute alarm, nothing stored', () => {
    assert.equal(a0.length, 1);
    assert.equal(a0[0].periodInMinutes, 5);
    assert.equal(s0, null);
  });

  /* ------------------------------------------------------------- pause (popup) */
  const dash = await ctx.browser.newPage();
  await dash.setViewport({ width: 1440, height: 900 });
  await dash.goto(ctx.url('dashboard.html'));
  await sleep(1200);
  const d0 = await text(dash);
  check('dashboard shows the running state and a pause button', () => { assert.ok(d0.includes('Auto-update is on')); assert.ok(d0.includes('Pause auto-update')); });

  await page.setViewport({ width: 360, height: 700 });
  await page.goto(ctx.url('popup.html'));
  await sleep(900);
  const p0 = await text(page);
  check('popup shows the next update and a pause button while running', () => { assert.ok(p0.includes('Next update')); assert.ok(p0.includes('Pause auto-update')); assert.ok(!p0.includes('Auto-update is paused')); });
  await page.bringToFront(); // clicks need a visible tab
  await page.click('#auto-toggle');
  await waitFor(async () => (await stored(page))?.paused === true, 'the paused flag');
  await sleep(500);
  const a1 = await alarms(page);
  check('pausing clears the alarm', () => assert.deepEqual(a1, []));
  const p1 = await text(page);
  check('popup: auto-update paused replaces the next-update text, the button now resumes', () => {
    assert.ok(p1.includes('Auto-update is paused'));
    assert.ok(!p1.includes('Next update'));
    assert.ok(p1.includes('Resume auto-update'));
    assert.ok(!p1.includes('Pause auto-update'));
  });
  await waitFor(async () => (await text(dash)).includes('Auto-update is paused'), 'the dashboard to follow the popup (no reload)');
  const d1 = await text(dash);
  check('dashboard followed at once, without a reload: paused pill, resume button, Diagnostics line', () => {
    assert.ok(d1.includes('Resume auto-update'));
    assert.ok(d1.includes('Auto-update: Paused'));
    assert.ok(!d1.includes('Auto-update is on'));
  });

  // pictures of the paused state, light and dark
  for (const scheme of ['light', 'dark']) {
    await dash.bringToFront();
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await dash.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await sleep(400);
    const h = await page.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height));
    await page.bringToFront();
    await page.screenshot({ path: join(SHOTS, `paused-popup-${scheme}.png`), clip: { x: 0, y: 0, width: 360, height: Math.max(h, 200) } });
    await dash.bringToFront();
    await dash.screenshot({ path: join(SHOTS, `paused-dashboard-header-${scheme}.png`), clip: { x: 0, y: 0, width: 1440, height: 130 } });
    shots.push(`paused-popup-${scheme}.png`, `paused-dashboard-header-${scheme}.png`);
  }
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);

  /* ---------------------------------------------------- manual fetch while paused */
  await sleep(5500); // the manual-fetch cooldown after the last attempt
  const before = await snapshotCount(page);
  await page.goto(ctx.url('popup.html'));
  await sleep(900);
  const reqBefore = requests();
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Update now').click());
  await waitFor(() => requests() > reqBefore + 5, 'the manual fetch');
  await sleep(1500);
  const after = await snapshotCount(page);
  const a2 = await alarms(page);
  await page.goto(ctx.url('popup.html'));
  await sleep(700);
  const p3 = await text(page);
  check('manual 立即更新 while paused stores one more snapshot', () => assert.equal(after, before + 1));
  check('...does not bring the alarm back', () => assert.deepEqual(a2, []));
  check('...and the popup still says paused', () => assert.ok(p3.includes('Auto-update is paused')));
  await page.goto(ctx.url('dashboard.html'));
  await sleep(1200);
  const events = await page.$$eval('#diagnostics tbody tr', (rows) => rows.map((r) => [...r.children].map((c) => c.textContent)).find((r) => r[0].includes('(events)')));
  check('Diagnostics keeps the row of the manual fetch', () => { assert.ok(events); assert.notEqual(events[1], '—'); assert.ok(Date.now() - Date.parse(events[1].replace(' ', 'T')) < 60000); });

  /* ------------------------------------------------------------- a stray alarm */
  const reqStray = requests();
  await page.evaluate(() => chrome.alarms.create('cursor-usage-collect', { when: Date.now() + 300 }));
  await sleep(4000);
  const a3 = await alarms(page);
  check('a stray alarm event while paused is ignored: no request, alarm cleared', () => { assert.equal(requests(), reqStray); assert.deepEqual(a3, []); });

  /* ------------------------------------------------------ restart, same profile */
  await ctx.close({ keepProfile: true, keepMock: true });
  const reqRestart = requests();
  ctx = await launch({ port: PORT, mock: ctx.mock, userDataDir: ctx.userDataDir, build: false });
  await sleep(4000);
  const pg = ctx.page;
  await pg.goto(ctx.url('popup.html')); // an extension page, to ask the extension APIs
  await sleep(500);
  const s4 = await stored(pg);
  const a4 = await alarms(pg);
  await pg.setViewport({ width: 360, height: 700 });
  await pg.goto(ctx.url('popup.html'));
  await sleep(900);
  const p4 = await text(pg);
  check('after a browser restart (same profile) the switch is still paused', () => assert.equal(s4?.paused, true));
  check('...startup and install create no alarm', () => assert.deepEqual(a4, []));
  check('...and make no automatic fetch', () => assert.equal(requests(), reqRestart));
  check('...the popup still says paused', () => assert.ok(p4.includes('Auto-update is paused') && p4.includes('Resume auto-update')));

  /* ------------------------------------------------------- resume (dashboard) */
  await pg.setViewport({ width: 1440, height: 900 });
  const snapsBefore = await snapshotCount(pg);
  const reqResume = requests();
  await pg.bringToFront();
  await pg.click('#auto-toggle');
  await waitFor(async () => (await stored(pg))?.paused === false, 'the running flag');
  await waitFor(() => requests() > reqResume + 5, 'the fetch on resume');
  await sleep(2000);
  const a5 = await alarms(pg);
  const reqSettled = requests();
  const snapsAfter = await snapshotCount(pg);
  const d5 = await text(pg);
  await sleep(2500);
  check('resuming re-creates the 5-minute alarm', () => { assert.equal(a5.length, 1); assert.equal(a5[0].periodInMinutes, 5); });
  check('resuming fetched once right away (one more snapshot, no repeat)', () => { assert.equal(snapsAfter, snapsBefore + 1); assert.equal(requests(), reqSettled); });
  check('dashboard shows running again', () => assert.ok(d5.includes('Auto-update is on') && d5.includes('Pause auto-update') && d5.includes('Auto-update: On')));
} catch (err) {
  checks.push(`FAIL pause e2e aborted: ${err.stack || err.message}`);
  process.exitCode = 1;
} finally {
  await ctx.close();
}

console.log(checks.join('\n'));
console.log(`\npictures (${shots.length}) in ${SHOTS}:\n${shots.map((s) => `  ${s}`).join('\n')}`);
