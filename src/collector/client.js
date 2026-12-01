// The only code that talks to cursor.com. Uses the browser's own session
// (credentials: 'include'); the Origin/Referer headers a page would send are
// set by the declarativeNetRequest rule in src/background/dnr.js.

export const ERROR_CLASS = Object.freeze({
  unauthorized: 'unauthorized',
  rateLimited: 'rate_limited',
  server: 'server',
  client: 'client',
  network: 'network',
  timeout: 'timeout',
  parse: 'parse',
});

export function createClient({ origin, fetchImpl = (...a) => fetch(...a), timeoutMs = 20000, now = () => Date.now() } = {}) {
  async function request(spec, { body, query, teamId } = {}) {
    const url = new URL(spec.path, origin);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    const headers = { accept: '*/*' };
    if (spec.teamHeader && teamId != null) headers['x-cursor-team-id'] = String(teamId);
    const init = { method: spec.method, credentials: 'include', cache: 'no-store', headers };
    if (spec.method === 'POST') {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body ?? {});
    }
    const controller = new AbortController();
    init.signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = now();
    const result = { ok: false, status: null, json: null, errorClass: null, errorText: null, durationMs: 0 };
    try {
      const res = await fetchImpl(url.toString(), init);
      result.status = res.status;
      const type = (res.headers.get('content-type') || '').toLowerCase();
      if (res.status === 401 || res.status === 403) {
        result.errorClass = ERROR_CLASS.unauthorized;
      } else if (res.status === 429) {
        result.errorClass = ERROR_CLASS.rateLimited;
      } else if (res.status >= 500) {
        result.errorClass = ERROR_CLASS.server;
      } else if (!res.ok) {
        result.errorClass = ERROR_CLASS.client;
      } else if (type.includes('text/html') || (res.redirected && !type.includes('json'))) {
        // a redirect to the sign-in page answers 200 with HTML
        result.errorClass = ERROR_CLASS.unauthorized;
        result.errorText = 'redirected to a web page';
      } else {
        const text = await res.text();
        try {
          result.json = text === '' ? {} : JSON.parse(text);
          result.ok = true;
        } catch {
          result.errorClass = ERROR_CLASS.parse;
          result.errorText = 'response is not JSON';
        }
      }
      if (!result.ok && result.errorText === null) result.errorText = `HTTP ${res.status}`;
    } catch (err) {
      const aborted = err && err.name === 'AbortError';
      result.errorClass = aborted ? ERROR_CLASS.timeout : ERROR_CLASS.network;
      result.errorText = aborted ? `no answer within ${timeoutMs} ms` : String((err && err.message) || err).slice(0, 200);
    } finally {
      clearTimeout(timer);
      result.durationMs = Math.max(0, now() - started);
    }
    return result;
  }
  return { request };
}
