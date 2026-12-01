// The first collector run after install, and the first one after an update, must read the
// current cycle's events from the cycle start (paging until complete, one row per usageEventId).
import { describe, expect, it } from 'vitest';
import { freshDb } from './helpers.js';
import { createClient } from '../../src/collector/client.js';
import { runCollection } from '../../src/collector/collect.js';
import { EVENTS_BACKFILL_VERSION, EVENT_PAGE_SIZE } from '../../src/collector/endpoints.js';
import { getMeta } from '../../src/db/repo.js';
import { namedWorld } from '../mock-server/worlds.js';
import { worldFetch } from '../mock-server/world.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 26, 10, 0, 0);

function setup(overrides) {
  const world = namedWorld('midCycleInstall', NOW, overrides);
  const fetchImpl = worldFetch(world);
  const client = createClient({ origin: 'https://cursor.com', fetchImpl });
  const run = (db, now = NOW) => runCollection({ client, db, now, source: 'test' });
  const eventCalls = () => fetchImpl.seen.filter((r) => r.path.endsWith('get-filtered-usage-events')).map((r) => r.body);
  return { world, fetchImpl, run, eventCalls };
}

describe('events backfill', () => {
  it('the very first run on a fresh database reads the whole cycle so far, from the cycle start', async () => {
    const { db } = await freshDb();
    const { world, run, eventCalls } = setup();
    await run(db);
    expect(eventCalls()[0].startDate).toBe(String(world.cfg.cycleStart));
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(world.totals().events.length);
    expect(db.get('SELECT MIN(ts) AS t FROM events').t).toBeLessThan(world.cfg.cycleStart + DAY);
    expect(db.get('SELECT COUNT(DISTINCT key) AS n FROM events').n).toBe(world.totals().events.length);
  });

  it('pages until complete when the cycle holds more events than one page', async () => {
    const { db } = await freshDb();
    const { world, run, eventCalls } = setup({ eventsPerDay: 60 });
    await run(db);
    expect(world.totals().events.length).toBeGreaterThan(EVENT_PAGE_SIZE);
    expect(eventCalls().length).toBeGreaterThanOrEqual(2);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(world.totals().events.length);
  });

  it('an install made by the previous build (recent full sync, only recent events) is backfilled once after the update', async () => {
    const { db } = await freshDb();
    const { world, run, eventCalls } = setup();
    await run(db, NOW - 3600_000);
    // what the 0.1.0 database could look like: a full sync marker, no backfill marker, only recent events kept
    db.run('DELETE FROM meta WHERE key LIKE ?', ['events_backfill_%']);
    db.run('DELETE FROM events WHERE ts < ?', [NOW - 2 * DAY]);
    const partial = db.get('SELECT COUNT(*) AS n FROM events').n;
    expect(partial).toBeLessThan(world.totals().events.length);
    const before = eventCalls().length;
    await run(db, NOW);
    expect(eventCalls()[before].startDate).toBe(String(world.cfg.cycleStart));
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(world.totals().events.length);
    expect(db.get('SELECT COUNT(DISTINCT key) AS n FROM events').n).toBe(world.totals().events.length);
    expect(getMeta(db, `events_backfill_v${EVENTS_BACKFILL_VERSION}_${world.cfg.cycleStart}`)).not.toBeNull();
    // once is enough: the next run reads only the tail again
    const after = eventCalls().length;
    await run(db, NOW + 5 * 60_000);
    expect(Number(eventCalls()[after].startDate)).toBeGreaterThan(world.cfg.cycleStart);
  });

  it('a backfill that could not finish is tried again on the next run, and loses nothing', async () => {
    const { db } = await freshDb();
    const { world, run, fetchImpl } = setup();
    const inner = world.handle;
    let failing = true;
    world.handle = (req) => (failing && req.path.endsWith('get-filtered-usage-events') ? { status: 500, body: {} } : inner(req));
    await run(db, NOW - 60_000);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(0);
    failing = false;
    await run(db, NOW);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(world.totals().events.length);
    expect(fetchImpl.seen.length).toBeGreaterThan(0);
  });
});
