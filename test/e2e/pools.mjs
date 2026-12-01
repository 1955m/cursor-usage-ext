// End-to-end: the two included pools (Cursor models, Other models) and the extra spend, after a plan upgrade.
//   npm run test:e2e      (SHOTS_DIR=... keeps the pictures; default: the temp folder)
// Two worlds of the mock service, both with a plan upgrade in the middle of the cycle (every pool gets bigger):
//   full     the Other pool fills up shortly after the upgrade and the extra spend starts to grow
//   nothing  nothing is full; the upgrade only shows as a marker on the trend
// Proves: pool percents lead the popup and the dashboard, the extra spend names the pool that is full, the
// latest use, the pool column and per-pool totals, the 5-minute trend with the upgrade marker, the plan sizes
// shown as an estimate (never a fixed $20), and the stored pool sizes.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import { launch, runCollector, DAY } from './harness.js';
import { createWorld } from '../mock-server/world.js';

const PORT = Number(process.env.MOCK_PORT || 4787);
const SHOTS = process.env.SHOTS_DIR || join(tmpdir(), 'cursor-usage-shots');
mkdirSync(SHOTS, { recursive: true });

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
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

const realNow = Date.now();
const cycleStart = Math.floor(realNow / DAY) * DAY - 12 * DAY;
const upgradeAt = (days) => cycleStart + days * DAY;

const WORLDS = {
  // The Other pool is full from about day 5; the plan doubled on day 3, so the pool sizes changed once.
  full: { pools: [{ from: cycleStart, cursor: 3000, other: 2500 }, { from: upgradeAt(3), cursor: 5000, other: 5000 }], upgrade: upgradeAt(3) },
  // The pools grew five times on day 5 and nothing has filled up.
  nothing: { pools: [{ from: cycleStart, cursor: 21000, other: 20000 }, { from: upgradeAt(5), cursor: 105000, other: 100000 }], upgrade: upgradeAt(5) },
};

const money = (c) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// What the pages say about the pools: card ids, classes and texts, read from the real page.
const readCards = (page, scope) => page.evaluate((sel) => {
  const root = document.querySelector(sel) || document;
  const one = (id) => {
    const el = root.querySelector(`#${id}`);
    if (!el) return null;
    return {
      cls: el.className.split(/\s+/),
      label: el.querySelector('.mpool-label, .label')?.textContent.trim() ?? null,
      pct: el.querySelector('.mpool-pct, .value')?.textContent.trim() ?? null,
      state: el.querySelector('.mpool-state')?.textContent.trim() ?? null,
      of: el.querySelector('.mpool-of, .sub')?.textContent.trim() ?? null,
      extra: el.querySelector('.mpool-extra')?.textContent.trim() ?? null,
      bar: el.querySelector('.meter')?.getAttribute('aria-valuenow') ?? el.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? null,
      text: el.innerText,
    };
  };
  const extra = root.querySelector('#extra-key');
  return {
    cursor: one('pool-cursor'),
    other: one('pool-other'),
    extra: extra ? { value: extra.querySelector('.value')?.textContent.trim() ?? null, parts: [...extra.querySelectorAll('.extra-part')].map((p) => ({ pool: p.dataset.pool, text: p.textContent.trim() })), text: extra.innerText } : null,
    latest: root.querySelector('#latest-use .latest-text')?.textContent.trim() ?? null,
    order: ['pool-cursor', 'pool-other', 'extra-key', 'team-pool', 'blended'].map((id) => root.querySelector(`#${id}`)).map((el) => (el ? [...document.querySelectorAll('*')].indexOf(el) : -1)),
  };
}, scope);

async function scenario(name) {
  const { pools, upgrade } = WORLDS[name];
  const world = createWorld({ cycleStart, now: realNow, pools, seed: 41, eventsPerDay: 150, dayWindow: [8, 20], extraDays: [], zeroDays: [] });
  const ctx = await launch({ port: PORT, world });
  const { page } = ctx;
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  try {
    await page.goto(ctx.url('popup.html'));
    await sleep(800);
    // a reading every 6 hours, then every 30 minutes over the last day: the 5-minute trend gets real steps to draw
    const times = [];
    for (let t = cycleStart + 6 * HOUR; t < realNow - DAY; t += 6 * HOUR) times.push(t);
    for (let t = realNow - DAY; t < realNow; t += 30 * MIN) times.push(t);
    times.push(realNow);
    for (const t of times) {
      await ctx.control({ now: t });
      await runCollector(ctx, t);
    }
    const totals = world.totals();

    /* ------------------------------------------------------------ popup */
    await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 1 });
    await page.goto(ctx.url('popup.html'));
    await sleep(1200);
    const pt = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll('svg').forEach((e) => e.remove()); return c.innerText || document.body.innerText; });
    if (process.env.DEBUG_POOLS) console.log(name, 'popup blocks:', await page.evaluate(() => [...document.querySelector('#app').children].map((e) => `${e.id || e.className.split(' ')[0]}:${Math.round(e.getBoundingClientRect().height)}`).join(' ')));
    const popup = await readCards(page, 'body');
    check(`${name}: the popup leads with the Cursor pool, the Other pool, the extra spend, then the team pool`, () => {
      assert.ok(popup.cursor && popup.other && popup.extra, 'a card is missing');
      const o = popup.order;
      assert.ok(o[0] >= 0 && o[0] < o[1] && o[1] < o[2] && o[2] < o[3] && o[3] < o[4], o.join(','));
      assert.equal(popup.cursor.label, 'Cursor models');
      assert.equal(popup.other.label, 'Other models');
    });
    check(`${name}: each pool shows its own percent (the API value, clamped at 100)`, () => {
      assert.equal(popup.cursor.pct, `${Math.round(Math.min(100, totals.pctAuto) * 10) / 10}%`);
      assert.equal(popup.other.pct, `${Math.round(Math.min(100, totals.pctApi) * 10) / 10}%`);
    });
    check(`${name}: no fixed $20 and none of the old included-usage wording`, () => {
      assert.ok(!/\$20(?![\d,.])/.test(pt), pt.match(/.{0,30}\$20.{0,30}/)?.[0]);
      for (const bad of ['Included in plan $', 'Auto usage', 'API usage']) assert.ok(!pt.includes(bad), `popup says ${bad}`);
    });
    check(`${name}: the popup says which model was used last, its pool and when`, () => {
      assert.ok(popup.latest && popup.latest.length > 4, popup.latest);
      assert.ok(popup.latest.includes('Cursor models') || popup.latest.includes('Other models'), popup.latest);
    });
    if (name === 'full') {
      check('full: the Other pool reads full, with its extra spend; the Cursor pool is open', () => {
        assert.ok(popup.other.cls.includes('full'), popup.other.cls.join(' '));
        assert.ok(popup.other.state.includes('Full'), popup.other.state);
        assert.equal(popup.other.pct, '100%');
        assert.ok(popup.cursor.cls.includes('open') && !popup.cursor.cls.includes('full'), popup.cursor.cls.join(' '));
        assert.ok(popup.cursor.state.includes('Not full'), popup.cursor.state);
        assert.ok(Number(popup.cursor.bar) < 100);
      });
      check('full: the extra spend is the API total and names the pool it comes from', () => {
        assert.equal(popup.extra.value, money(Math.round(totals.onDemand)));
        assert.ok(totals.onDemand > 0);
        assert.deepEqual(popup.extra.parts.map((p) => p.pool), ['other']);
        assert.ok(popup.other.extra && popup.other.extra.toLowerCase().includes('extra'), popup.other.extra);
      });
    } else {
      check('nothing: both pools are open and say so; the extra spend is zero', () => {
        for (const p of [popup.cursor, popup.other]) {
          assert.ok(p.cls.includes('open') && !p.cls.includes('full'), p.cls.join(' '));
          assert.ok(p.state.includes('Not full'), p.state);
          assert.ok(Number(p.bar) < 100);
        }
        assert.equal(popup.extra.value, money(0));
        assert.equal(popup.extra.parts.length, 0);
      });
    }
    const changeNote = await page.$eval('#pool-change', (e) => e.textContent).catch(() => null);
    check(`${name}: the popup tells that the pool sizes changed, with both amounts`, () => assert.ok(changeNote && /\$[\d,]+/.test(changeNote), changeNote));
    for (const scheme of ['light', 'dark']) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
      await sleep(300);
      const h = await page.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height));
      await page.screenshot({ path: join(SHOTS, `pools-${name}-popup-${scheme}.png`), clip: { x: 0, y: 0, width: 360, height: Math.min(Math.max(h, 200), 600) } });
      shots.push(`pools-${name}-popup-${scheme}.png`);
      checks.push(`ok   ${name}: popup fits the 600px popup limit in ${scheme} (${h}px)`);
      if (h > 600) { checks[checks.length - 1] = `FAIL ${name}: popup is ${h}px high in ${scheme}, Chrome cuts it at 600`; process.exitCode = 1; }
    }
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);

    /* -------------------------------------------------------- dashboard */
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    await page.goto(ctx.url('dashboard.html'));
    await sleep(1800);
    const dash = await readCards(page, '#overview');
    const dt = await page.evaluate(() => [...document.querySelectorAll('section.card')].map((sec) => { const c = sec.cloneNode(true); c.querySelectorAll('svg').forEach((e) => e.remove()); return c.textContent; }).join('\n'));
    check(`${name}: the dashboard overview leads with the same two pools and the extra spend`, () => {
      assert.equal(dash.cursor.pct, popup.cursor.pct);
      assert.equal(dash.other.pct, popup.other.pct);
      assert.equal(dash.extra.value, popup.extra.value);
      assert.deepEqual(dash.cursor.cls.filter((c) => ['open', 'full', 'unknown'].includes(c)), popup.cursor.cls.filter((c) => ['open', 'full', 'unknown'].includes(c)));
      assert.deepEqual(dash.other.cls.filter((c) => ['open', 'full', 'unknown'].includes(c)), popup.other.cls.filter((c) => ['open', 'full', 'unknown'].includes(c)));
    });
    check(`${name}: the dashboard has no fixed $20 and none of the old included-usage wording`, () => {
      assert.ok(!/\$20(?![\d,.])/.test(dt), dt.match(/.{0,30}\$20.{0,30}/)?.[0]);
      for (const bad of ['Included in plan', 'Auto usage', 'API usage']) assert.ok(!dt.includes(bad), `dashboard says ${bad}`);
    });

    // the 5-minute trend over the cycle: two percent lines, the extra line, the upgrade marker
    await page.click('#ptrend button[data-range="cycle"]');
    await sleep(700);
    if (process.env.DEBUG_POOLS) {
      console.log(name, 'ptrend html:', (await page.$eval('#ptrend', (e) => e.innerHTML)).slice(0, 1800));
      console.log(name, '$20 in:', await page.evaluate(() => [...document.querySelectorAll('section.card')].filter((e) => /\$20(?![\d,.])/.test(e.innerText)).map((e) => `${e.id}: ${(e.innerText.match(/.{0,40}\$20(?![\d,.]).{0,40}/s) || [''])[0].replace(/\n/g, ' | ')}`)));
    }
    const trend = await page.evaluate(() => {
      const chart = (id) => {
        const svg = document.querySelector(`[data-chart="${id}"] svg[role=img]`);
        if (!svg) return null;
        return {
          lines: [...svg.querySelectorAll('polyline.line')].map((p) => ({ name: p.dataset.name || null, xs: (p.dataset.xs || '').split(',').filter(Boolean).map(Number), ys: (p.dataset.ys || '').split(',').filter(Boolean).map(Number) })),
          marks: [...svg.querySelectorAll('line.vmark')].map((l) => l.getAttribute('x1')),
          markTitles: [...svg.querySelectorAll('rect.vmark-hit title, .vmark-hit title')].map((t) => t.textContent),
        };
      };
      return { pct: chart('pool-percent'), extra: chart('pool-extra') };
    });
    const readings = times.length;
    check(`${name}: the trend draws a Cursor line and an Other line, keeping every 5-minute step`, () => {
      assert.equal(trend.pct.lines.length, 2);
      for (const l of trend.pct.lines) assert.ok(l.xs.length >= readings - 2, `${l.name}: ${l.xs.length} points for ${readings} readings`);
      assert.ok(trend.pct.lines.every((l) => l.ys.every((y) => y >= 0 && y <= 100)), 'a percent is outside 0..100');
    });
    check(`${name}: the plan upgrade is marked on the trend, with a hover text`, () => {
      assert.equal(trend.pct.marks.length, 1);
      assert.equal(trend.extra.marks.length, 1);
      assert.ok(trend.pct.markTitles.length >= 1 && /\$[\d,]+/.test(trend.pct.markTitles[0]), trend.pct.markTitles.join('|'));
    });
    check(`${name}: the extra line ends on the extra spend of the cycle`, () => {
      const ys = trend.extra.lines[0].ys;
      assert.ok(Math.abs(ys.at(-1) - Math.round(totals.onDemand)) <= 1, `${ys.at(-1)} vs ${totals.onDemand}`);
    });
    // today
    await page.click('#ptrend button[data-range="today"]');
    await sleep(500);
    const todayN = await page.$$eval('[data-chart="pool-percent"] polyline.line', (ls) => ls.map((l) => (l.dataset.xs || '').split(',').filter(Boolean).length));
    check(`${name}: the today tab draws the readings of today`, () => assert.ok(todayN.every((n) => n >= 1), todayN.join(',')));

    // models: the pool column and per-pool totals
    const models = await page.evaluate(() => ({
      pools: [...document.querySelectorAll('#models tr[data-pool]')].map((r) => ({ pool: r.dataset.pool, cells: [...r.children].map((c) => c.textContent.trim()) })),
      cells: [...document.querySelectorAll('#models td.pool-cell')].map((c) => [c.dataset.pool, c.textContent.trim()]),
    }));
    check(`${name}: the models table has a pool column and the per-pool totals`, () => {
      assert.deepEqual(models.pools.map((r) => r.pool), ['cursor', 'other']);
      assert.ok(models.cells.length >= 2);
      for (const [pool, text] of models.cells) assert.equal(text, pool === 'cursor' ? 'Cursor models' : 'Other models');
      assert.ok(models.cells.some(([p]) => p === 'cursor') && models.cells.some(([p]) => p === 'other'));
    });
    if (name === 'full') {
      check('full: the extra spend of the cycle sits on the Other pool, none on the Cursor pool', () => {
        const [cursor, other] = models.pools;
        const dollars = (t) => Number(t.replace(/[$,]/g, ''));
        assert.equal(dollars(cursor.cells[4]), 0);
        assert.ok(dollars(other.cells[4]) > 0);
      });
    }

    // plan: derived sizes and the size change history
    const plan = await page.$eval('#plan', (e) => e.innerText);
    check(`${name}: the plan section shows the pool sizes as estimates and the size change; no fixed $20`, () => {
      assert.ok(plan.includes('about'), plan.slice(0, 300));
      assert.ok(plan.includes('Pool size changes'), plan.slice(0, 300));
      assert.ok(!/\$20(?![\d,.])/.test(plan), plan.match(/.{0,30}\$20.{0,30}/)?.[0]);
    });

    // stored pool sizes (the exported database): every reading has them, the size changes once, near the upgrade
    const dlDir = mkdtempSync(join(tmpdir(), 'cu-pools-dl-'));
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir, eventsEnabled: false });
    await page.click('#db-export');
    let file = null;
    for (let i = 0; i < 100 && !file; i += 1) { file = readdirSync(dlDir).find((f) => f.endsWith('.sqlite')); if (!file) await sleep(150); }
    const SQL = await initSqlJs();
    const exported = new SQL.Database(readFileSync(join(dlDir, file)));
    const rows = exported.exec('SELECT taken_at, pool_cursor_cents, pool_other_cents FROM snapshots ORDER BY taken_at')[0].values.map(([taken_at, c, o]) => ({ taken_at, c, o }));
    rmSync(dlDir, { recursive: true, force: true });
    check(`${name}: every stored reading has both pool sizes, and the size changes once, near the upgrade`, () => {
      assert.ok(rows.length >= readings - 2);
      assert.ok(rows.every((r) => r.c > 0 && r.o > 0));
      const jumps = rows.filter((r, i) => i > 0 && Math.abs(r.c / rows[i - 1].c - 1) > 0.3);
      assert.equal(jumps.length, 1);
      assert.ok(jumps[0].taken_at >= upgrade && jumps[0].taken_at < upgrade + 12 * HOUR, `${jumps[0].taken_at - upgrade}`);
    });

    for (const scheme of ['light', 'dark']) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
      await page.evaluate(() => { document.querySelector('.top').style.position = 'static'; });
      await page.click('#ptrend button[data-range="cycle"]');
      await sleep(500);
      for (const id of ['overview', 'ptrend', 'models', 'plan']) {
        const el = await page.$(`#${id}`);
        await el.screenshot({ path: join(SHOTS, `pools-${name}-${id}-${scheme}.png`) });
        shots.push(`pools-${name}-${id}-${scheme}.png`);
      }
    }
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    check(`${name}: no page errors`, () => assert.deepEqual(problems, []));
  } catch (err) {
    checks.push(`FAIL ${name} aborted: ${err.stack || err.message}`);
    process.exitCode = 1;
  } finally {
    await ctx.close();
  }
}

for (const name of Object.keys(WORLDS)) if (!process.env.POOLS_ONLY || process.env.POOLS_ONLY === name) await scenario(name);

console.log(checks.join('\n'));
console.log(`\npictures (${shots.length}) in ${SHOTS}:\n${shots.map((s) => `  ${s}`).join('\n')}`);
