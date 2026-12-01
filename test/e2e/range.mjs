// End-to-end: the dashboard on a MID-CYCLE install. The extension is installed today, 24 days into a
// 31-day billing cycle, so the database holds only a few snapshots from the last minutes; every time
// chart must nevertheless span the whole cycle (see test/mock-server/worlds.js, docs/design.md).
//   npm run test:e2e      (SHOTS_DIR=... keeps the section pictures; default: the temp folder)
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { launch, runCollector } from './harness.js';
import { namedWorld } from '../mock-server/worlds.js';

const PORT = Number(process.env.MOCK_PORT || 4787);
const SHOTS = process.env.SHOTS_DIR || join(tmpdir(), 'cursor-usage-shots');
mkdirSync(SHOTS, { recursive: true });

const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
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
const pad = (n) => String(n).padStart(2, '0');
const label = (ms) => { const d = new Date(ms); return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`; };
function localDaysIn(start, end) {
  let n = 0;
  for (const d = new Date(start); ; n += 1) {
    d.setHours(0, 0, 0, 0);
    if (d.getTime() >= end) return n;
    d.setDate(d.getDate() + 1);
  }
}
const money = (c) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// What a chart drew, read from the real page: axis labels, slots, points.
const readCharts = (page) => page.evaluate(() => {
  const out = {};
  for (const box of document.querySelectorAll('[data-chart]')) {
    const svg = box.querySelector('svg[role=img]');
    if (!svg) { out[box.dataset.chart] = null; continue; }
    const xlabels = [...svg.querySelectorAll('text.axis')].map((t) => t.textContent).filter((t) => /^\d\d\/\d\d/.test(t));
    out[box.dataset.chart] = {
      kind: svg.dataset.chartKind || null,
      x0: svg.dataset.x0 ? Number(svg.dataset.x0) : null,
      x1: svg.dataset.x1 ? Number(svg.dataset.x1) : null,
      slots: svg.dataset.slots ? Number(svg.dataset.slots) : null,
      xlabels,
      bars: [...svg.querySelectorAll('g.bar')].map((g) => ({ day: g.dataset.day || null, total: g.dataset.total == null ? null : Number(g.dataset.total), future: g.dataset.future === 'true', zeroTick: !!g.querySelector('rect.zero'), marks: g.querySelectorAll('.mark').length })),
      lines: [...svg.querySelectorAll('polyline.line')].map((p) => ({ name: p.dataset.name || null, xs: (p.dataset.xs || '').split(',').filter(Boolean).map(Number), ys: (p.dataset.ys || '').split(',').filter(Boolean).map(Number) })),
      noData: !!svg.querySelector('rect.nodata'),
      refs: svg.querySelectorAll('line.ref').length,
    };
  }
  return out;
});

async function scenario(name, fn) {
  const realNow = Date.now();
  const world = namedWorld(name, realNow);
  const ctx = await launch({ port: PORT, world });
  const { page } = ctx;
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  try {
    await page.goto(ctx.url('popup.html'));
    await sleep(800);
    // installed now: the install run and two more a few minutes apart, nothing before
    for (const t of [realNow - 10 * MIN, realNow - 5 * MIN, realNow]) {
      await ctx.control({ now: t });
      await runCollector(ctx, t);
    }
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(ctx.url('dashboard.html'));
    await sleep(1500);
    await fn({ ctx, page, world, realNow, problems });
  } catch (err) {
    checks.push(`FAIL ${name} aborted: ${err.stack || err.message}`);
    process.exitCode = 1;
  } finally {
    await ctx.close();
  }
}

async function sectionShots(page, tag, ids) {
  await page.evaluate(() => { document.querySelector('.top').style.position = 'static'; });
  for (const scheme of ['light', 'dark']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await sleep(400);
    for (const id of ids) {
      const el = await page.$(`#${id}`);
      await el.screenshot({ path: join(SHOTS, `${tag}-${id}-${scheme}.png`) });
      shots.push(`${tag}-${id}-${scheme}.png`);
    }
  }
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
}

await scenario('midCycleInstall', async ({ ctx, page, world, realNow, problems }) => {
  const { cycleStart } = world.cfg;
  const cycleEnd = cycleStart + 31 * DAY;
  const slots = localDaysIn(cycleStart, cycleEnd);
  const today = Math.floor((realNow - cycleStart) / DAY); // index of today's slot (UTC midnight cycle start, local = UTC here)
  await page.click('#ptrend button[data-range="cycle"]'); // the pool trend opens on today; the cycle tab has the same x domain as the other charts
  await sleep(600);
  const c = await readCharts(page);

  check('all eight time charts are on the page', () => assert.deepEqual(Object.keys(c).filter((k) => k !== 'model-share').sort(), ['daily', 'extra', 'extra-daily', 'models', 'pool-extra', 'pool-percent', 'team', 'trend']));
  for (const id of ['trend', 'pool-percent', 'pool-extra', 'extra', 'team']) {
    check(`${id}: x axis starts at the cycle start and ends at the cycle end`, () => {
      assert.equal(c[id].xlabels[0], label(cycleStart));
      assert.equal(c[id].xlabels.at(-1), label(cycleEnd));
      assert.equal(c[id].x0, cycleStart);
      assert.equal(c[id].x1, cycleEnd);
    });
  }
  for (const id of ['daily', 'models', 'extra-daily']) {
    check(`${id}: one slot per cycle day, first slot is the cycle start, days to come are empty`, () => {
      assert.equal(c[id].slots, slots);
      assert.equal(c[id].bars.length, slots);
      assert.equal(c[id].xlabels[0], label(cycleStart));
      const future = c[id].bars.filter((b) => b.future);
      assert.equal(future.length, slots - (today + 1));
      assert.ok(future.every((b) => b.total === 0 && b.marks === 0));
      assert.ok(c[id].bars.slice(0, today + 1).every((b) => !b.future));
    });
  }
  check('daily usage: days without any event are drawn as zero (a tick), not skipped', () => {
    for (const i of world.cfg.zeroDays) assert.deepEqual({ total: c.daily.bars[i].total, zeroTick: c.daily.bars[i].zeroTick }, { total: 0, zeroTick: true });
    assert.ok(c.daily.bars[0].total > 0);
  });
  check('extra daily bars are filled exactly on the days the events say', () => {
    const filled = c['extra-daily'].bars.map((b, i) => (b.total > 0 ? i : -1)).filter((i) => i >= 0);
    assert.deepEqual(filled, world.cfg.extraDays);
    assert.ok(c['extra-daily'].bars.filter((b) => !b.future && b.total === 0).every((b) => b.zeroTick));
  });
  check('extra cumulative line: a point for every day so far, rising only on the extra days', () => {
    const line = c.extra.lines[0];
    assert.equal(line.xs.length, today + 2);
    assert.equal(line.xs[0], cycleStart);
    const steps = line.ys.map((y, i) => (i > 0 && y > line.ys[i - 1] ? i - 1 : -1)).filter((i) => i >= 0);
    assert.deepEqual(steps, world.cfg.extraDays);
    assert.equal(line.ys[0], 0);
    const expected = world.totals().onDemand;
    assert.ok(Math.abs(line.ys.at(-1) - expected) <= 1, `${line.ys.at(-1)} vs ${expected}`);
  });
  check('percent over time: the readings since install only, the rest of the cycle shaded and labelled', () => {
    const line = c['pool-percent'].lines[0];
    assert.ok(line.xs.length >= 3 && line.xs.length <= 5, `${line.xs.length} readings`); // the install run plus the three above
    assert.ok(line.xs.every((x) => x >= realNow - 11 * MIN && x <= realNow + 5 * MIN)); // the install run happens a few seconds after `realNow` was read
    assert.equal(c['pool-percent'].noData, true);
    assert.equal(c['pool-percent'].lines.length, 2); // Cursor models and Other models, no blended line
  });
  const teamApi = world.handle({ method: 'POST', path: '/api/dashboard/get-current-period-usage', body: {}, query: {} }).body.spendLimitUsage;
  check('team pool over time: the readings since install only, the hard limit as a reference line, the rest of the cycle shaded', () => {
    const line = c.team.lines[0];
    assert.equal(c.team.lines.length, 1);
    assert.equal(line.name, 'Team used');
    assert.ok(line.xs.length >= 3 && line.xs.length <= 5, `${line.xs.length} readings`); // the install run plus the three above
    assert.ok(line.xs.every((x) => x >= realNow - 11 * MIN && x <= realNow + 5 * MIN));
    assert.equal(line.ys.at(-1), Number(teamApi.pooledUsed)); // the pool as the API last said it
    assert.equal(c.team.refs, 1);
    assert.equal(c.team.noData, true);
  });
  check('cumulative trend: spans the cycle with a projection to the cycle end', () => {
    const projection = c.trend.lines.find((l) => l.name === 'Projected');
    assert.ok(projection);
    assert.equal(projection.xs.at(-1), cycleEnd);
    assert.equal(c.trend.lines[0].xs.length, today + 2);
  });
  const t = await page.evaluate(() => document.body.innerText);
  check('the percent chart says its data starts at the install day', () => assert.ok(t.includes('Readings since install')));
  const teamSince = await page.$eval('#team-since', (e) => e.textContent).catch(() => null);
  check('the team chart says its data starts at the install day too', () => assert.ok(teamSince && teamSince.includes('Readings since install'), `caption: ${teamSince}`));
  const rows = await page.$$eval('#breakdown tbody tr', (r) => r.map((tr) => [...tr.children].map((td) => td.textContent)));
  check('per-day table: one row for each day so far, zero days shown as $0.00', () => {
    assert.equal(rows.length, today + 1);
    for (const i of world.cfg.zeroDays) assert.equal(rows[i][5], '$0.00');
  });
  const cyclesRows = await page.$$eval('#cycles tbody tr', (r) => r.length);
  check('previous cycles lists the one cycle the extension has seen', () => assert.equal(cyclesRows, 1));

  // today's and the extra numbers, overview and popup
  const todayEvents = world.totals().events.filter((e) => Number(e.timestamp) >= realNow - (realNow % DAY) && Number(e.timestamp) <= realNow);
  const todayCents = todayEvents.reduce((s, e) => s + e.chargedCents, 0);
  check('dashboard "today" card matches the events of today', () => assert.ok(t.includes(money(todayCents)), `expected ${money(todayCents)}`));
  check('Diagnostics has no extra-usage difference note (events and API agree)', () => assert.ok(!t.includes('Extra usage check')));
  await page.goto(ctx.url('popup.html'));
  await sleep(900);
  const pt = await page.evaluate(() => document.body.innerText);
  check('popup: today and extra spend are right on the same data', () => {
    assert.ok(pt.includes(money(todayCents)), `popup today ${money(todayCents)}`);
    assert.ok(pt.includes(money(Math.round(world.totals().onDemand))));
    assert.ok(pt.includes(`${todayEvents.length} requests`));
  });
  const pctCursor = world.totals().pctAuto;
  const elapsed = realNow - cycleStart;
  const proj = Math.round((pctCursor * 31 * DAY) / elapsed);
  const projText = await page.$eval('#projection [data-pool="cursor"] strong', (e) => e.textContent).catch(() => '');
  check("popup: the Cursor pool's projection is its own percent scaled to the cycle", () => assert.ok(projText.includes(`${proj.toLocaleString('en-US')}%`), `expected ${proj}%, got ${projText}`));
  const otherText = await page.$eval('#projection [data-pool="other"] strong', (e) => e.textContent).catch(() => '');
  check('popup: a pool the API reports at 100% reads as full, not as a projection', () => assert.equal(otherText, 'Full'));
  check('no page errors', () => assert.deepEqual(problems, []));

  // pictures for the owner's review (not committed)
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(ctx.url('dashboard.html'));
  await sleep(1500);
  await sectionShots(page, 'midcycle', ['overview', 'team', 'daily', 'trend', 'models', 'extra', 'breakdown', 'cycles', 'plan']);
  await page.setViewport({ width: 360, height: 700 });
  await page.goto(ctx.url('popup.html'));
  await sleep(900);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await sleep(300);
    const h = await page.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height));
    await page.screenshot({ path: join(SHOTS, `midcycle-popup-${scheme}.png`), clip: { x: 0, y: 0, width: 360, height: Math.max(h, 200) } });
    shots.push(`midcycle-popup-${scheme}.png`);
  }
});

await scenario('extraOnlyToday', async ({ world, page, realNow }) => {
  const { cycleStart } = world.cfg;
  const c = await readCharts(page);
  const today = Math.floor((realNow - cycleStart) / DAY);
  check('extraOnlyToday: the cumulative extra line spans the cycle and is zero until today', () => {
    assert.equal(c.extra.x0, cycleStart);
    assert.equal(c.extra.x1, cycleStart + 31 * DAY);
    const line = c.extra.lines[0];
    assert.equal(line.xs.length, today + 2);
    assert.ok(line.ys.slice(0, -1).every((y) => y === 0));
    assert.ok(line.ys.at(-1) > 0);
  });
  check('extraOnlyToday: only today has an extra bar', () => {
    assert.deepEqual(c['extra-daily'].bars.map((b, i) => (b.total > 0 ? i : -1)).filter((i) => i >= 0), [today]);
  });
});

await scenario('cycleRollover', async ({ world, page, realNow }) => {
  const { cycleStart } = world.cfg;
  const c = await readCharts(page);
  check('cycleRollover: the new cycle shows 31 slots, only today filled', () => {
    for (const id of ['daily', 'models']) {
      assert.equal(c[id].slots, localDaysIn(cycleStart, cycleStart + 31 * DAY));
      assert.equal(c[id].bars.filter((b) => !b.future).length, 1);
    }
    for (const id of ['trend', 'team']) {
      assert.equal(c[id].x0, cycleStart);
      assert.equal(c[id].x1, cycleStart + 31 * DAY);
    }
  });
  const rows = await page.$$eval('#breakdown tbody tr', (r) => r.length);
  check('cycleRollover: the per-day table has just today', () => assert.equal(rows, 1));
});

console.log(checks.join('\n'));
console.log(`\npictures (${shots.length}) in ${SHOTS}:\n${shots.map((s) => `  ${s}`).join('\n')}`);
