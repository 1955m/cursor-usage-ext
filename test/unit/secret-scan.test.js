// The repo must never hold a real response, cookie, token, id, e-mail address or name.
// This scans everything that is committed (source, fixtures, docs, workflow) for
// the shapes such things take. Fixtures are synthetic by construction.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-test', '.git', 'coverage', 'test-results', 'shots']);
const SKIP_FILES = new Set(['package-lock.json']);
const TEXT_EXT = new Set(['.js', '.mjs', '.json', '.md', '.css', '.html', '.sql', '.yml', '.yaml', '.txt', '']);

export function listFiles(dir = root, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) listFiles(p, out);
    else if (TEXT_EXT.has(extname(name))) out.push(p);
  }
  return out;
}

export const PATTERNS = {
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g,
  jwt: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  longHex: /\b[0-9a-fA-F]{32,}\b/g,
  uuid: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
  // a long run of base64url-ish characters that mixes digits, upper and lower case: looks like a token or opaque id
  opaqueToken: /(?<![A-Za-z0-9_/.-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]{36,}(?![A-Za-z0-9_/.-])/g,
  providerPrefix: /\b(?:user_|sk-|ghp_|gho_|github_pat_|xox[bap]-|AKIA)[A-Za-z0-9_-]{16,}/g,
  cookieLine: /\b(?:WorkosCursorSessionToken|cursor_session)=(?!synthetic-session)[^\s;'"]{12,}/g,
  syncSecret: /"secret"\s*:\s*"(?!<)[^"]{16,}"/g,
};

describe('secret scan', () => {
  const files = listFiles();

  it('finds the files it should scan', () => {
    expect(files.some((f) => f.endsWith('src/collector/collect.js'))).toBe(true);
    expect(files.some((f) => f.includes('test/fixtures/'))).toBe(true);
    expect(files.some((f) => f.endsWith('README.md'))).toBe(true);
  });

  for (const [name, re] of Object.entries(PATTERNS)) {
    it(`no ${name} anywhere in the repo`, () => {
      const hits = [];
      for (const f of files) {
        const text = readFileSync(f, 'utf8');
        for (const m of text.matchAll(re)) hits.push(`${relative(root, f)}: ${m[0].slice(0, 12)}…`);
      }
      expect(hits).toEqual([]);
    });
  }

  it('the patterns themselves catch what they should', () => {
    const sample = {
      email: ['person', 'example.org'].join('@'),
      jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcDEF123_-xyz'].join('.'),
      longHex: 'a'.repeat(16) + '0123456789abcdef',
      uuid: ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-'),
      opaqueToken: 'Ab3'.repeat(14),
      providerPrefix: `${'sk'}-${'x'.repeat(20)}`,
      cookieLine: `WorkosCursorSessionToken=${'z'.repeat(24)}`,
      syncSecret: JSON.stringify({ secret: 'q'.repeat(32) }),
    };
    for (const [name, text] of Object.entries(sample)) expect(text.match(PATTERNS[name]), name).not.toBeNull();
  });
});
