// Every visible string lives in _locales/<lang>/messages.json.
// English is the default. chrome.storage.local uiLanguage switches it without
// changing the browser language. Manifest name, description and the toolbar
// title use the same files through chrome.i18n.
import en from '../_locales/en/messages.json' with { type: 'json' };
import ja from '../_locales/ja/messages.json' with { type: 'json' };
import ko from '../_locales/ko/messages.json' with { type: 'json' };
import zh_CN from '../_locales/zh_CN/messages.json' with { type: 'json' };
import zh_HK from '../_locales/zh_HK/messages.json' with { type: 'json' };
import zh_TW from '../_locales/zh_TW/messages.json' with { type: 'json' };

export const LOCALES = ['en', 'zh_CN', 'zh_TW', 'zh_HK', 'ja', 'ko'];
const TABLES = { en, zh_CN, zh_TW, zh_HK, ja, ko };
const HTML_LANG = {
  en: 'en', zh_CN: 'zh-CN', zh_TW: 'zh-TW', zh_HK: 'zh-HK', ja: 'ja', ko: 'ko',
};
const STORAGE_KEY = 'uiLanguage';

export const S = {};
let current = 'en';
let mode = 'auto';

function compile(entry) {
  const msg = entry.message;
  const names = entry.placeholders ? Object.keys(entry.placeholders) : [];
  if (!names.length) return msg;
  return (...args) => {
    let text = msg;
    for (const name of names) {
      const idx = Number(name.slice(1)) - 1;
      text = text.replaceAll(`$${name}$`, args[idx] == null ? '' : String(args[idx]));
    }
    return text;
  };
}

function setPath(root, parts, value) {
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (cur[part] == null || typeof cur[part] !== 'object') cur[part] = {};
    cur = cur[part];
  }
  cur[parts[parts.length - 1]] = value;
}

export function applyLocale(lang) {
  const next = TABLES[lang] ? lang : 'en';
  current = next;
  for (const key of Object.keys(S)) delete S[key];
  const tree = {};
  for (const [key, entry] of Object.entries(TABLES[next])) setPath(tree, key.split('__'), compile(entry));
  Object.assign(S, tree);
  return current;
}

export function currentLocale() {
  return current;
}

export function localeMode() {
  return mode;
}

// Closest supported locale for a browser language list. Traditional Chinese
// keeps Hong Kong and Taiwan apart; everything else unsupported falls back to English.
export function matchLocale(tags) {
  const list = Array.isArray(tags) ? tags : tags == null ? [] : [tags];
  for (const raw of list) {
    if (raw == null || raw === '') continue;
    const tag = String(raw).replaceAll('_', '-').toLowerCase();
    const zh = tag === 'zh' || tag.startsWith('zh-');
    if (zh && (tag === 'zh-hk' || tag.startsWith('zh-hk-') || tag.includes('-hk'))) return tag.includes('hans') ? 'zh_CN' : 'zh_HK';
    if (zh && (tag === 'zh-tw' || tag.startsWith('zh-tw-') || tag.includes('-tw'))) return tag.includes('hans') ? 'zh_CN' : 'zh_TW';
    if (tag === 'zh-hant' || tag.startsWith('zh-hant-')) return 'zh_TW';
    if (zh) return 'zh_CN';
    if (tag === 'ja' || tag.startsWith('ja-')) return 'ja';
    if (tag === 'ko' || tag.startsWith('ko-')) return 'ko';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return 'en';
}

export function browserLanguageTags() {
  const tags = [];
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
      const ui = chrome.i18n.getUILanguage();
      if (ui) tags.push(ui);
    }
  } catch {
    // the mapping still works from navigator.languages
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.languages) tags.push(...navigator.languages);
  } catch {
    // tests and the service worker may have neither
  }
  return tags;
}

export function applyStored(stored, tags = browserLanguageTags()) {
  mode = stored && stored !== 'auto' && TABLES[stored] ? stored : 'auto';
  return applyLocale(mode === 'auto' ? matchLocale(tags) : mode);
}

export function htmlLang() {
  return HTML_LANG[current] || 'en';
}

applyLocale('en');

export async function readLocale() {
  let stored = 'auto';
  try {
    const got = await chrome.storage.local.get(STORAGE_KEY);
    if (got && got[STORAGE_KEY]) stored = got[STORAGE_KEY];
  } catch {
    stored = 'auto';
  }
  return applyStored(stored);
}

export async function writeLocale(lang) {
  const stored = lang === 'auto' || !TABLES[lang] ? 'auto' : lang;
  const resolved = applyStored(stored);
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: stored });
  } catch {
    // the pages still switch for this view
  }
  return resolved;
}

export function onLocaleChange(fn) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY]) return;
    applyLocale(changes[STORAGE_KEY].newValue);
    fn(current);
  });
}
