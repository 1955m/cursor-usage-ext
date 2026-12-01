// A local stand-in for cursor.com for the end-to-end test (and for poking by hand:
// `node test/mock-server/server.js`). Answers the endpoints in world.js.
//
//   POST /__control  {now, mode, delayMs, cycleStart, cookieRequired, ...worldConfig}
//   GET  /__log      requests seen so far (method, path, origin, referer, whether the session cookie came)
//   DELETE /__log    forget them
//
// Like the real service it ignores CORS: the extension has host permission, so the
// browser lets its service worker read the answers. With cookieRequired set it
// answers 401 unless the synthetic session cookie arrives, which proves the
// extension really sends the browser's session.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createWorld } from './world.js';

export const SESSION_COOKIE = 'cursor_session=synthetic-session';

export function startMock({ port = 4787, world = createWorld({ cycleStart: Date.UTC(2026, 9, 1) }) } = {}) {
  const log = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, `http://localhost:${port}`);
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/__control') {
      const { mode, delayMs, now, cycleStart, cookieRequired, ...rest } = raw ? JSON.parse(raw) : {};
      if (mode !== undefined) world.mode = mode;
      if (delayMs !== undefined) world.delayMs = delayMs;
      if (cookieRequired !== undefined) world.cookieRequired = cookieRequired;
      if (now !== undefined) world.setNow(now);
      if (cycleStart !== undefined) world.setCycle(cycleStart, rest);
      else Object.assign(world.cfg, rest);
      return json(200, { ok: true, mode: world.mode, now: world.cfg.now, cycleStart: world.cfg.cycleStart });
    }
    if (url.pathname === '/__log') {
      if (req.method === 'DELETE') log.length = 0;
      return json(200, log);
    }
    const headers = req.headers;
    log.push({
      method: req.method, path: url.pathname, query: url.search, origin: headers.origin || null, referer: headers.referer || null,
      cookie: (headers.cookie || '').includes(SESSION_COOKIE), contentType: headers['content-type'] || null,
    });
    if (world.delayMs) await new Promise((r) => setTimeout(r, world.delayMs));
    if (world.cookieRequired && !(headers.cookie || '').includes(SESSION_COOKIE)) {
      return json(401, { error: { message: 'no session cookie' } });
    }
    const query = Object.fromEntries(url.searchParams.entries());
    let body;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      return json(400, { error: { message: 'bad json' } });
    }
    const out = world.handle({ method: req.method, path: url.pathname, query, body, headers });
    res.writeHead(out.status, { 'content-type': out.contentType || 'application/json' });
    res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
  });
  return new Promise((resolve) => {
    server.listen(port, () => resolve({ server, world, log, port, close: () => new Promise((r) => server.close(r)) }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_PORT || 4787);
  startMock({ port }).then(() => console.log(`mock cursor.com on http://localhost:${port}`));
}
