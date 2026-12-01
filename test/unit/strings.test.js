import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { S, applyLocale } from '../../src/i18n.js';
import en from '../../_locales/en/messages.json' with { type: 'json' };

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.js') && !p.endsWith('i18n.js')) files.push(p);
  }
}(src));

describe('strings', () => {
  it('every locale lists the same messages', () => {
    const locales = readdirSync(join(src, '..', '_locales'));
    expect(locales.sort()).toEqual(['en', 'ja', 'ko', 'zh_CN', 'zh_HK', 'zh_TW']);
    for (const lang of locales) {
      const table = JSON.parse(readFileSync(join(src, '..', '_locales', lang, 'messages.json'), 'utf8'));
      expect(Object.keys(table).sort(), lang).toEqual(Object.keys(en).sort());
      for (const key of Object.keys(en)) {
        expect(Object.keys(table[key].placeholders || {}).sort(), `${lang} ${key}`).toEqual(Object.keys(en[key].placeholders || {}).sort());
      }
    }
  });

  it('every S.a.b used in the source exists', () => {
    applyLocale('en');
    const missing = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\bS\.([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)/g)) {
        let cur = S;
        for (const part of m[1].split('.')) cur = cur == null ? undefined : cur[part];
        if (cur === undefined) missing.push(`${f.slice(src.length + 1)}: S.${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('no Chinese text is hard-coded in the extension source', () => {
    const offenders = [];
    (function walk(d) {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(js|css|html)$/.test(p) && /[一-鿿]/.test(readFileSync(p, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))) offenders.push(p.slice(src.length + 1));
      }
    }(src));
    expect(offenders).toEqual([]);
  });

  it('english is the default and the previous wording is one switch away', () => {
    applyLocale('en');
    expect(S.status.signedOut).toBe('Cursor is not signed in. Sign in to cursor.com in this Chrome profile.');
    expect(S.noData).toBe('Numbers appear after the first update');
    expect(S.lang.en).toBe('English');
    expect(S.lang.zh_HK).toBe('繁體中文（香港）');
    expect(S.lang.auto).toBe('Auto (browser language)');
    applyLocale('zh_HK');
    expect(S.status.signedOut).toBe('Cursor 未登入：請喺呢個 Chrome 設定檔登入 cursor.com');
    expect(S.noData).toBe('第一次更新完成後會有資料');
    expect(S.popup.requests(3)).toBe('3 次請求');
    applyLocale('en');
    expect(S.popup.requests(3)).toBe('3 requests');
    expect(applyLocale('no-such')).toBe('en');
  });
});
