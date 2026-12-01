import { describe, expect, it } from 'vitest';
import { matchLocale } from '../../src/i18n.js';

describe('browser language mapping', () => {
  it('picks the closest supported locale and falls back to English', () => {
    expect(matchLocale(['zh-HK'])).toBe('zh_HK');
    expect(matchLocale(['zh-Hant-HK'])).toBe('zh_HK');
    expect(matchLocale(['zh-TW'])).toBe('zh_TW');
    expect(matchLocale(['zh-Hant'])).toBe('zh_TW');
    expect(matchLocale(['zh-CN'])).toBe('zh_CN');
    expect(matchLocale(['zh-Hans'])).toBe('zh_CN');
    expect(matchLocale(['zh'])).toBe('zh_CN');
    expect(matchLocale(['ja-JP'])).toBe('ja');
    expect(matchLocale(['ko'])).toBe('ko');
    expect(matchLocale(['en-US'])).toBe('en');
    expect(matchLocale(['fr-FR', 'en'])).toBe('en');
    expect(matchLocale([])).toBe('en');
    expect(matchLocale(null)).toBe('en');
  });
});
