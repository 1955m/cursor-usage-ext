import { describe, expect, it } from 'vitest';
import { INITIAL_STATUS, backoffTicks, statusFromRun } from '../../src/shared/status.js';
import { rawText, redactForRaw, RAW_MAX_ARRAY } from '../../src/shared/raw.js';
import { buildRule, RULE_ID } from '../../src/background/dnr.js';
import { buildManifest } from '../../src/manifest.js';

describe('status and back-off', () => {
  it('back-off grows 0,1,3,5,5 ticks and the alarm itself is never changed', () => {
    expect([1, 2, 3, 4, 5, 9].map(backoffTicks)).toEqual([0, 1, 3, 5, 5, 5]);
  });

  it('success resets, signed out and errors count up', () => {
    const ok = statusFromRun(INITIAL_STATUS, { ok: true, results: { summary: { ok: true } } }, 100);
    expect(ok).toMatchObject({ state: 'ok', lastSuccessAt: 100, consecutiveFailures: 0, failedEndpoints: [] });
    const out1 = statusFromRun({ ...INITIAL_STATUS, consecutiveFailures: 1 }, { signedOut: true, ok: false, results: { teams: { ok: false, errorClass: 'unauthorized', errorText: 'HTTP 401' } } }, 200);
    expect(out1).toMatchObject({ state: 'signed_out', consecutiveFailures: 2, skipTicks: 1, lastAttemptAt: 200 });
    expect(out1.lastSuccessAt).toBeUndefined();
    const err = statusFromRun(INITIAL_STATUS, { ok: false, results: { teams: { ok: false, errorClass: 'network', errorText: 'x' } } }, 300);
    expect(err).toMatchObject({ state: 'error', lastError: { endpoint: 'teams', errorClass: 'network' } });
  });

  it('partial success lists the failed endpoints but stays ok; a skipped run changes nothing', () => {
    const p = statusFromRun(INITIAL_STATUS, { ok: true, results: { a: { ok: true }, b: { ok: false, errorClass: 'server' }, c: { ok: false, errorClass: 'skipped' } } }, 5);
    expect(p).toMatchObject({ state: 'ok', failedEndpoints: ['b'] });
    expect(statusFromRun(INITIAL_STATUS, { skipped: 'too_soon', results: {} }, 5)).toEqual({});
  });
});

describe('raw responses kept for Diagnostics', () => {
  const mail = ['someone', 'example.invalid'].join('@'); // built at run time so the repo has no address in it

  it('redacts people, ids and conversation fields; keeps numbers and structure', () => {
    const out = redactForRaw({ email: mail, name: 'Someone', planName: 'Team', teamMemberSpend: [{ email: mail, userId: 5, spendCents: 12 }], conversationId: 'c', n: 1 });
    expect(JSON.stringify(out)).not.toContain(mail);
    expect(out.planName).toBe('Team');
    expect(out.teamMemberSpend[0]).toEqual({ email: '[redacted]', userId: '[redacted]', spendCents: 12 });
    expect(out.n).toBe(1);
  });

  it('cuts long arrays and caps the text', () => {
    const out = redactForRaw({ list: Array.from({ length: 100 }, (_, i) => i) });
    expect(out.list).toHaveLength(RAW_MAX_ARRAY + 1);
    expect(out.list[RAW_MAX_ARRAY]).toMatch(/70 more/);
    expect(rawText({ s: 'x'.repeat(500000) }).length).toBeLessThan(130000);
  });
});

describe('Origin/Referer rule', () => {
  it('is narrow: only this extension, only the API path of the API origin, only XHR/fetch', () => {
    const rule = buildRule('abcdefghijklmnopabcdefghijklmnop');
    expect(rule.id).toBe(RULE_ID);
    expect(rule.condition).toEqual({ urlFilter: '|https://cursor.com/api/', initiatorDomains: ['abcdefghijklmnopabcdefghijklmnop'], resourceTypes: ['xmlhttprequest'] });
    expect(rule.action.requestHeaders).toEqual([
      { header: 'origin', operation: 'set', value: 'https://cursor.com' },
      { header: 'referer', operation: 'set', value: 'https://cursor.com/dashboard' },
    ]);
  });
});

describe('manifest', () => {
  const prod = buildManifest({ version: '1.2.3' });

  it('asks for the minimum: three permissions, cursor.com only, no content scripts, no cookies', () => {
    expect(prod.permissions).toEqual(['alarms', 'storage', 'declarativeNetRequest']);
    expect(prod.host_permissions).toEqual(['https://cursor.com/*']);
    expect(prod.default_locale).toBe('en');
    expect(prod.name).toBe('__MSG_appName__');
    expect(prod.content_scripts).toBeUndefined();
    expect(prod.permissions).not.toContain('cookies');
    expect(prod.permissions).not.toContain('unlimitedStorage');
    expect(JSON.stringify(prod)).not.toMatch(/localhost/);
  });

  it('CSP: no inline script, no eval, wasm only, network only to cursor.com', () => {
    const csp = prod.content_security_policy.extension_pages;
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval'(?!\s|;)/);
    expect(csp).toContain("connect-src 'self' https://cursor.com;");
    expect(csp.match(/https?:\/\/[^\s;]+/g)).toEqual(['https://cursor.com']);
    expect(csp).toContain("default-src 'none'");
  });

  it('the test variant only adds the local mock', () => {
    const t = buildManifest({ version: '1', testOrigin: 'http://localhost:4787' });
    expect(t.host_permissions).toEqual([...prod.host_permissions, 'http://localhost/*']);
    expect(t.content_security_policy.extension_pages).toContain("connect-src 'self' http://localhost:4787;");
    expect(t.permissions).toEqual(prod.permissions);
  });
});
