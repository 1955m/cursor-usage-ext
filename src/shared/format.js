import { S } from '../i18n.js';

const pad = (n) => String(n).padStart(2, '0');

export function money(cents, { digits = 2 } = {}) {
  if (cents == null || Number.isNaN(cents)) return '—';
  const dollars = cents / 100;
  const abs = Math.abs(dollars).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${dollars < 0 ? '-' : ''}$${abs}`;
}

// Axis labels: whole dollars when the value is, cents otherwise ($0.50).
export function moneyAxis(cents) {
  return money(cents, { digits: cents % 100 === 0 ? 0 : 2 });
}

// 12.3% (API values may exceed 100; shown as given)
export function percent(v, digits = 1) {
  if (v == null || Number.isNaN(v)) return '—';
  return `${v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits })}%`;
}

export function compact(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${trim(n / 1e9)}B`;
  if (abs >= 1e6) return `${trim(n / 1e6)}M`;
  if (abs >= 1e3) return `${trim(n / 1e3)}K`;
  return String(Math.round(n * 100) / 100);
}
const trim = (x) => (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1)).replace(/\.0$/, '');

export function integer(n) {
  return n == null ? '—' : Math.round(n).toLocaleString('en-US');
}

export function dateKeyLabel(ms) {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

export function dateFull(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dateTime(ms) {
  if (ms == null) return '—';
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 15:05 (the x axis of a chart over one day)
export function timeOfDay(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dateTimeFull(ms) {
  if (ms == null) return '—';
  const d = new Date(ms);
  return `${dateFull(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function ago(ms, now) {
  if (ms == null) return S.time.never;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return S.time.justNow;
  if (s < 60) return S.time.secondsAgo(s);
  if (s < 3600) return S.time.minutesAgo(Math.floor(s / 60));
  if (s < 86400) return S.time.hoursAgo(Math.floor(s / 3600));
  return S.time.daysAgo(Math.floor(s / 86400));
}

export function countdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return S.time.sec(s);
  return S.time.minSec(Math.floor(s / 60), s % 60);
}

export function bytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
