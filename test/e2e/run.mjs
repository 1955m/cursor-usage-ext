// End-to-end test: the built TEST extension in headless Chrome against the mock server.
//   npm run test:e2e
// Screenshots go to $SHOTS_DIR (default: the temp folder).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import { launch, runCollector, DAY } from './harness.js';
import { createWorld } from '../mock-server/world.js';

const PORT = Number(process.env.MOCK_PORT || 4787);
const SHOTS = process.env.SHOTS_DIR || join(tmpdir(), 'cursor-usage-shots');
mkdirSync(join(SHOTS, 'sections'), { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = [];
const checks = [];
const check = (name, fn) => {
  try {
    fn();
    checks.push(`ok   ${name}`);
  } catch (err) {
    checks.push(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
};

const today = new Date();
const realNow = Date.now();
const cycleStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - 24 * DAY;
const prevStart = cycleStart - 30 * DAY;
const world = createWorld({ cycleStart, now: realNow, limitCents: 1000, bonusCents: 8000, eventsPerDay: 24, seed: 21 });
world.mode = 'unauthorized'; // the install run must find a signed-out session
world.cookieRequired = true;

const ctx = await launch({ port: PORT, world });
const { page } = ctx;
const problems = [];
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
const pageRequests = [];
page.on('request', (r) => pageRequests.push(r.url()));

// every request the service worker makes
const swSession = await (await ctx.browser.waitForTarget((t) => t.type() === 'service_worker')).createCDPSession();
const swRequests = [];
await swSession.send('Network.enable');
swSession.on('Network.requestWillBeSent', (e) => swRequests.push(e.request.url));

async function text() { return page.evaluate(() => document.body.innerText); }
async function waitFor(fn, what, timeout = 20000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for ${what}`);
    await sleep(150);
  }
}
const status = () => page.evaluate(async () => (await chrome.storage.local.get('status')).status);
// Like waitFor, but a missing thing is a failed check instead of an aborted run.
async function until(fn, timeout = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) return null;
    await sleep(150);
  }
}
// The team pool block of the page that is open (popup or dashboard): what it says and how it looks.
const poolOf = () => page.evaluate(() => {
  const el = document.querySelector('#team-pool');
  if (!el) return null;
  const big = el.querySelector('.pool-pct, .value');
  const fill = el.querySelector('.meter > i');
  const css = getComputedStyle(el);
  return {
    cls: el.className.split(/\s+/),
    pct: big ? big.textContent.trim() : null,
    note: el.querySelector('.pool-note')?.textContent.trim() ?? null,
    money: [...el.querySelectorAll('.pool-foot span, .sub')].map((e) => e.textContent.trim()), // the used / limit line, then the money left
    bar: el.querySelector('.meter')?.getAttribute('aria-valuenow') ?? null,
    look: [big ? getComputedStyle(big).color : '', css.borderTopColor, css.boxShadow, fill ? getComputedStyle(fill).backgroundColor : ''].join(' | '),
  };
});

async function shot(name, { width = 1440, height = 900, dark = false, full = true, file = null } = {}) {
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  await sleep(500);
  const path = join(SHOTS, `${name}.png`);
  if (file === 'popup') {
    const h = await page.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height));
    await page.screenshot({ path, clip: { x: 0, y: 0, width: 360, height: Math.max(h, 200) } });
  } else {
    await page.screenshot({ path, fullPage: full });
  }
  shots.push(`${name}.png`);
}

async function open(file) {
  await page.goto(ctx.url(file));
  await sleep(900);
}

async function popupShots(tag) {
  await open('popup.html');
  await shot(`popup-${tag}-light`, { width: 360, height: 700, file: 'popup' });
  await shot(`popup-${tag}-dark`, { width: 360, height: 700, dark: true, file: 'popup' });
}
async function dashShots(tag, { sections = false } = {}) {
  await open('dashboard.html');
  await shot(`dashboard-${tag}-1440-light`);
  await shot(`dashboard-${tag}-1440-dark`, { dark: true });
  await shot(`dashboard-${tag}-900-light`, { width: 900, height: 900 });
  await shot(`dashboard-${tag}-900-dark`, { width: 900, height: 900, dark: true });
  if (sections) {
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluate(() => { document.querySelector('.top').style.position = 'static'; });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await sleep(400);
    for (const id of await page.$$eval('section.card', (els) => els.map((e) => e.id))) {
      const el = await page.$(`#${id}`);
      await el.screenshot({ path: join(SHOTS, 'sections', `${id}.png`) });
    }
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await sleep(400);
    for (const id of ['overview', 'daily', 'trend', 'models']) {
      const el = await page.$(`#${id}`);
      await el.screenshot({ path: join(SHOTS, 'sections', `${id}-dark.png`) });
    }
  }
}

try {
  /* ---------------------------------------------------------------- signed out */
  await open('popup.html');
  const manifest = await page.evaluate(() => chrome.runtime.getManifest());
  check('manifest permissions are exactly alarms, storage, declarativeNetRequest', () => assert.deepEqual(manifest.permissions, ['alarms', 'storage', 'declarativeNetRequest']));
  await waitFor(async () => (await status())?.state === 'signed_out', 'signed_out after the install run');
  check('the install run stopped after one request (no retry storm)', () => assert.equal(ctx.mock.log.length, 1));
  await page.reload();
  await sleep(800);
  const t1 = await text();
  check('popup shows the signed-out message', () => assert.ok(t1.includes('Cursor is not signed in. Sign in to cursor.com in this Chrome profile.')));
  await popupShots('signed-out');
  await dashShots('signed-out');
  const alarms = await page.evaluate(() => chrome.alarms.getAll());
  check('one repeating 5-minute alarm', () => { assert.equal(alarms.length, 1); assert.equal(alarms[0].periodInMinutes, 5); });
  const rules = await page.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  check('the Origin/Referer rule is installed', () => { assert.equal(rules.length, 1); assert.deepEqual(rules[0].condition.initiatorDomains, [ctx.extId]); });
  await runCollector(ctx, realNow);
  check('a second attempt makes exactly one more request', () => assert.equal(ctx.mock.log.length, 2));

  /* --------------------------------------------------------------------- empty */
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'cu:test-reset' }));
  await open('popup.html');
  const t2 = await text();
  check('empty popup says data comes after the first update', () => assert.ok(t2.includes('Numbers appear after the first update')));
  await popupShots('empty');
  await dashShots('empty');
  const t2d = await (async () => { await open('dashboard.html'); return text(); })();
  check('empty dashboard shows the empty message and Diagnostics', () => { assert.ok(t2d.includes('Numbers appear after the first update')); assert.ok(t2d.includes('Diagnostics')); });

  /* --------------------------------------------------------------------- error */
  await ctx.control({ mode: 'error' });
  await runCollector(ctx, realNow);
  await waitFor(async () => (await status())?.state === 'error', 'error state');
  await popupShots('error');
  await dashShots('error');
  const t3 = (await open('popup.html'), await text());
  check('popup shows the update-failed message', () => assert.ok(t3.includes('Update failed')));

  /* ---------------------------------------------------------------- rich data */
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'cu:test-reset' }));
  await ctx.control({ mode: 'ok' });
  await ctx.control({ cycleStart: prevStart, now: prevStart + 29 * DAY });
  for (let t = prevStart + 10 * 3600 * 1000; t <= prevStart + 29 * DAY; t += 3 * DAY) {
    await ctx.control({ now: t });
    await runCollector(ctx, t);
  }
  await ctx.control({ cycleStart, now: cycleStart });
  let steps = 0;
  for (let t = cycleStart + 6 * 3600 * 1000; t < realNow; t += 8 * 3600 * 1000) {
    await ctx.control({ now: t });
    await runCollector(ctx, t);
    steps += 1;
  }
  await ctx.control({ now: realNow });
  const finalRun = await runCollector(ctx, realNow);
  check('the final run succeeded', () => assert.equal(finalRun.result.ok, true));
  const exp = world.totals();
  await waitFor(async () => (await status())?.state === 'ok', 'ok state');
  // The team pool as the mock's own answers define it: the pool used (get-current-period-usage) against the
  // team hard limit (get-hard-limit). Nothing below is a fixed figure, so the checks hold for any mock numbers.
  const ask = (path) => world.handle({ method: 'POST', path, body: {}, query: {} }).body;
  const poolUsed = Number(ask('/api/dashboard/get-current-period-usage').spendLimitUsage.pooledUsed); // cents
  const poolLimit = ask('/api/dashboard/get-hard-limit').hardLimit * 100; // cents
  const poolPct = (poolUsed / poolLimit) * 100;
  const poolLevel = poolPct > 97 ? 'critical' : poolPct > 90 ? 'warn' : 'ok';
  const usd = (cents) => `$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pct2 = (v) => `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
  const poolLeft = (used, limit) => (limit >= used ? `${usd(limit - used)} left` : `${usd(used - limit)} over`);

  await open('popup.html');
  const pt = await text();
  const fmtPct = (v) => `${Math.round(v * 10) / 10}%`;
  check('popup headline percent is the API value', () => assert.ok(pt.includes(fmtPct(Math.round(exp.pct * 100) / 100)), `popup: ${pt.slice(0, 200)}`));
  check('popup shows the extra spend of the cycle', () => assert.ok(pt.includes(`$${(exp.onDemand / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)));
  check('popup has Fetch now and the dashboard link', () => { assert.ok(pt.includes('Update now')); assert.ok(pt.includes('Open dashboard')); });
  const popupPool = await poolOf();
  const popupExtra = await page.$eval('#extra-key .value', (e) => e.textContent.trim()).catch(() => null);
  const popupOrder = await page.evaluate(() => {
    const at = (s) => document.querySelector(s);
    const before = (a, b) => !!at(a) && !!at(b) && !!(at(a).compareDocumentPosition(at(b)) & Node.DOCUMENT_POSITION_FOLLOWING);
    return before('#pool-cursor', '#pool-other') && before('#pool-other', '#extra-key') && before('#extra-key', '#team-pool') && before('#team-pool', '#blended');
  });
  check('popup: the team pool block shows its percent, ending in %', () => {
    assert.ok(popupPool, '#team-pool is missing');
    assert.match(popupPool.pct, /^\d[\d,]*(\.\d{1,2})?%$/);
    assert.equal(popupPool.pct, pct2(poolPct));
  });
  check('popup: the team pool block shows the money used against the hard limit, and the money left', () => {
    assert.match(popupPool.money[0], /^\$[\d,]+(\.\d\d)? \/ \$[\d,]+(\.\d\d)?$/);
    assert.ok(popupPool.money[0].startsWith(`${usd(poolUsed)} / `), popupPool.money[0]);
    assert.equal(popupPool.money[1], poolLeft(poolUsed, poolLimit));
  });
  check('popup: the team pool block carries exactly one level class and fills its bar to the percent', () => {
    assert.deepEqual(popupPool.cls.filter((c) => ['ok', 'warn', 'critical'].includes(c)), [poolLevel]);
    assert.ok(Math.abs(Number(popupPool.bar) - Math.min(100, poolPct)) < 0.001, `bar ${popupPool.bar} vs ${poolPct}`);
  });
  check("popup: the extra key is the owner's extra spend, after the two model pools and before the team pool", () => {
    assert.match(popupExtra, /^\$[\d,]+\.\d\d$/);
    assert.equal(popupExtra, usd(Math.round(exp.onDemand)));
    assert.ok(popupOrder, 'order is not Cursor pool, Other pool, extra key, team pool, blended');
  });
  await popupShots('rich');

  await open('dashboard.html');
  const dt = await text();
  const expectedEvents = exp.events.length;
  check('dashboard lists every event of the cycle', () => assert.ok(dt.includes(`Showing 100 / ${expectedEvents}`), `events line missing for ${expectedEvents}`));
  const cycleRows = await page.$$eval('#cycles tbody tr', (r) => r.length);
  check('history lists both cycles', () => assert.equal(cycleRows, 2));
  const dbCount = await page.$$eval('#database dd', (els) => els.map((e) => e.textContent));
  check('database section reports sizes and counts', () => assert.ok(dbCount.length >= 8));
  const diagRows = await page.$$eval('#diagnostics tbody tr', (r) => r.length);
  check('Diagnostics lists every endpoint', () => assert.equal(diagRows, 14));
  await page.click('button[data-raw="summary"]');
  await sleep(300);
  const rawText = await page.$eval('#raw-box pre', (e) => e.textContent);
  check('raw response viewer shows the last summary JSON', () => assert.ok(rawText.includes('billingCycleStart') && rawText.includes('individualUsage')));
  await dashShots('rich', { sections: true });

  // the team pool has its own section over the cycle (the page is at 1440 wide here)
  const dashPool = await poolOf();
  const dashLayout = await page.evaluate(() => {
    const keys = document.querySelector('#overview > .keys3');
    const cards = document.querySelector('#overview > .cards');
    return {
      pools: document.querySelectorAll('#team-pool').length,
      keyIds: keys ? [...keys.children].map((k) => k.id || null) : [],
      extra: keys && keys.children[2] ? keys.children[2].querySelector('.value')?.textContent.trim() : null,
      keysFirst: !!keys && !!cards && !!(keys.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING),
      sections: [...document.querySelectorAll('section.card')].map((s) => s.id),
      nav: !!document.querySelector('#nav a[href="#team"]'),
    };
  });
  const teamChart = await until(() => page.evaluate(() => {
    const svg = document.querySelector('section#team [data-chart="team"] svg[role=img]');
    if (!svg) return null;
    return {
      x0: Number(svg.dataset.x0),
      x1: Number(svg.dataset.x1),
      refs: svg.querySelectorAll('line.ref').length,
      lines: [...svg.querySelectorAll('polyline.line')].map((p) => ({ name: p.dataset.name || null, ys: (p.dataset.ys || '').split(',').filter(Boolean).map(Number) })),
      legend: document.querySelector('section#team')?.innerText ?? '',
    };
  }));
  check('dashboard: the overview key row leads with the Cursor and Other pools, then the extra card; the team pool follows below', () => {
    assert.equal(dashLayout.pools, 1);
    assert.deepEqual(dashLayout.keyIds, ['pool-cursor', 'pool-other', 'extra-key']);
    assert.ok(dashLayout.keysFirst, 'the key row is not above the cards');
    assert.equal(dashLayout.extra, usd(Math.round(exp.onDemand)));
  });
  check('dashboard: the team pool card shows the same percent, money, left and level as the popup', () => {
    assert.ok(dashPool, '#team-pool is missing');
    assert.match(dashPool.pct, /%$/);
    assert.equal(dashPool.pct, pct2(poolPct));
    assert.equal(dashPool.money[0], popupPool.money[0]);
    assert.equal(dashPool.money[1], popupPool.money[1]);
    assert.deepEqual(dashPool.cls.filter((c) => ['ok', 'warn', 'critical'].includes(c)), [poolLevel]);
  });
  check('dashboard: a team section follows the overview and the navigation links to it', () => {
    const at = dashLayout.sections.indexOf('overview');
    assert.ok(at >= 0 && dashLayout.sections[at + 1] === 'ptrend' && dashLayout.sections[at + 2] === 'team', dashLayout.sections.join(','));
    assert.ok(dashLayout.nav, 'no #nav link to #team');
  });
  check('dashboard: the team chart draws the pool line over the whole cycle against the hard limit', () => {
    assert.ok(teamChart, 'no svg in [data-chart="team"]');
    assert.equal(teamChart.lines.length, 1);
    assert.equal(teamChart.lines[0].name, 'Team used');
    assert.ok(teamChart.lines[0].ys.length >= steps, `${teamChart.lines[0].ys.length} readings for ${steps} refreshes`);
    assert.equal(teamChart.lines[0].ys.at(-1), poolUsed);
    assert.equal(teamChart.refs, 1);
    assert.ok(teamChart.legend.includes(`Team hard limit ${usd(poolLimit)}`), teamChart.legend);
    assert.equal(teamChart.x0, cycleStart);
    assert.equal(teamChart.x1, world.cycleEnd());
  });

  // events filter and CSV button exist
  await page.select('#f-kind', 'USAGE_EVENT_KIND_USAGE_BASED');
  await sleep(300);
  const filtered = await page.$eval('#events .filters span.muted', (e) => e.textContent);
  check('filtering events by kind narrows the table', () => assert.ok(!filtered.includes(`／ ${expectedEvents}`)));
  await page.select('#f-kind', '');

  // database export arrives as a real SQLite file
  const dlDir = mkdtempSync(join(tmpdir(), 'cu-dl-'));
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir, eventsEnabled: false });
  await page.click('#db-export');
  const file = await waitFor(() => readdirSync(dlDir).find((f) => f.endsWith('.sqlite')), 'the exported .sqlite file', 15000);
  const SQL = await initSqlJs();
  const exported = new SQL.Database(readFileSync(join(dlDir, file)));
  const n = (sql) => exported.exec(sql)[0].values[0][0];
  check('exported database holds snapshots, events and two cycles', () => {
    assert.ok(n('SELECT COUNT(*) FROM snapshots') >= steps);
    assert.ok(n('SELECT COUNT(*) FROM events') >= expectedEvents);
    assert.equal(n('SELECT COUNT(*) FROM cycles'), 2);
    assert.equal(n('SELECT MAX(version) FROM migrations'), 2);
  });
  check('exported database keeps the team pool and the hard limit with every refresh', () => {
    assert.equal(n('SELECT COUNT(*) FROM snapshots WHERE pooled_used_cents IS NULL OR pooled_limit_cents IS NULL OR hard_limit_cents IS NULL'), 0);
    const [used, limit, hard] = exported.exec('SELECT pooled_used_cents, pooled_limit_cents, hard_limit_cents FROM snapshots ORDER BY taken_at DESC LIMIT 1')[0].values[0];
    assert.deepEqual([used, limit, hard], [poolUsed, Number(ask('/api/dashboard/get-current-period-usage').spendLimitUsage.pooledLimit), poolLimit]);
  });
  rmSync(dlDir, { recursive: true, force: true });

  /* ------------------------------------------------------- team pool levels */
  // Walk the pool through every level against a $1,000 hard limit (synthetic readings). Each page must say what it
  // reads, and the look (text colour, border, bar) must really change from one level to the next, not only the class.
  const walk = [
    { level: 'ok', used: 40000, pct: '40%', note: null },
    { level: 'warn', used: 93000, pct: '93%', note: 'Nearly used up' },
    { level: 'critical', used: 99700, pct: '99.7%', note: 'Almost used up' },
    { level: 'critical', used: 101500, pct: '101.5%', note: 'Over the limit' },
  ];
  const looks = { popup: [], dashboard: [] };
  for (const [i, w] of walk.entries()) {
    await ctx.control({ hardLimitDollars: 1000, pooledUsedCents: w.used });
    await runCollector(ctx, realNow + (i + 1) * 1000);
    await open('popup.html');
    const onPopup = await poolOf();
    await open('dashboard.html');
    const onDashboard = await poolOf();
    looks.popup.push(onPopup?.look);
    looks.dashboard.push(onDashboard?.look);
    check(`team pool at ${w.pct} reads ${w.level} on the popup and the dashboard`, () => {
      for (const view of [onPopup, onDashboard]) {
        assert.ok(view, '#team-pool is missing');
        assert.equal(view.pct, w.pct);
        assert.equal(view.note, w.note);
        assert.deepEqual(view.cls.filter((c) => ['ok', 'warn', 'critical'].includes(c)), [w.level]);
        assert.equal(view.money[0], `${usd(w.used)} / $1,000`);
        assert.equal(view.money[1], poolLeft(w.used, 100000));
      }
    });
  }
  check('the team pool look changes with the level on the popup and the dashboard (ok, warn, critical)', () => {
    for (const [where, [ok, warn, critical]] of Object.entries(looks)) {
      assert.ok(ok && warn && critical, `${where}: a level was not read`);
      assert.notEqual(ok, warn, `${where}: warn looks like ok`);
      assert.notEqual(warn, critical, `${where}: critical looks like warn`);
    }
  });

  /* ------------------------------------------------------------------- network */
  const log = await (await fetch(`http://localhost:${PORT}/__log`)).json();
  check('every request had the page Origin and Referer set by the rule', () => {
    assert.ok(log.length > 100);
    assert.ok(log.every((r) => r.origin === 'https://cursor.com' && r.referer === 'https://cursor.com/dashboard'), JSON.stringify(log.find((r) => r.origin !== 'https://cursor.com')));
  });
  check('every request carried the browser session cookie', () => assert.ok(log.every((r) => r.cookie)));
  check('only /api/ paths were requested', () => assert.ok(log.every((r) => r.path.startsWith('/api/'))));
  check('the service worker contacted nothing but the API origin', () => assert.ok(swRequests.length > 100 && swRequests.every((u) => u.startsWith(`http://localhost:${PORT}/api/`) || u.startsWith('chrome-extension://')), swRequests.find((u) => !u.startsWith(`http://localhost:${PORT}/api/`))));
  check('extension pages loaded nothing from the network', () => assert.ok(pageRequests.every((u) => u.startsWith('chrome-extension://') || u.startsWith('data:') || u.startsWith('blob:')), pageRequests.find((u) => !u.startsWith('chrome-extension://'))));
  check('no CSP violations or page errors', () => { assert.deepEqual(problems, []); assert.deepEqual(consoleErrors.filter((m) => /Content Security Policy|Refused/i.test(m)), []); });
} catch (err) {
  checks.push(`FAIL e2e aborted: ${err.stack || err.message}`);
  process.exitCode = 1;
} finally {
  await ctx.close();
}

console.log(checks.join('\n'));
console.log(`\nscreenshots (${shots.length}) in ${SHOTS}:\n${shots.map((s) => `  ${s}`).join('\n')}`);
