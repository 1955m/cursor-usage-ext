// Build-time constants (set by scripts/build.mjs through esbuild `define`).
// The production build talks to https://cursor.com only. The test build points
// the collector at a local mock server instead and adds the test hooks.
/* global __API_ORIGIN__ */

export const API_ORIGIN = typeof __API_ORIGIN__ === 'string' ? __API_ORIGIN__ : 'https://cursor.com';
// The origin the server sees on our requests (set by the declarativeNetRequest rule).
export const PAGE_ORIGIN = 'https://cursor.com';

export const ALARM_NAME = 'cursor-usage-collect';
export const PERIOD_MINUTES = 5;
export const DASHBOARD_URL = 'dashboard.html';
// Past this size the dashboard warns that the database is getting big.
export const DB_SIZE_WARN_BYTES = 64 * 1024 * 1024;
