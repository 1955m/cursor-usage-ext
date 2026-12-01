// The extension manifest, generated per build so the test variant can reach the mock server.
// Name, description and the toolbar title come from _locales via chrome.i18n.

export const MIN_CHROME = '116';

// testOrigin: the mock cursor.com (test build only).
export function buildManifest({ version, testOrigin = null }) {
  const connect = ["'self'", testOrigin ?? 'https://cursor.com'];
  const manifest = {
    manifest_version: 3,
    default_locale: 'en',
    name: '__MSG_appName__',
    version,
    description: '__MSG_appDescription__',
    minimum_chrome_version: MIN_CHROME,
    permissions: ['alarms', 'storage', 'declarativeNetRequest'],
    host_permissions: [
      'https://cursor.com/*',
      ...(testOrigin ? [`${new URL(testOrigin).protocol}//${new URL(testOrigin).hostname}/*`] : []),
    ],
    background: { service_worker: 'background.js' },
    action: { default_popup: 'popup.html', default_title: '__MSG_actionTitle__', default_icon: { 16: 'icons/16.png', 32: 'icons/32.png' } },
    options_page: 'dashboard.html',
    icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' },
    content_security_policy: {
      extension_pages: [
        "default-src 'none'",
        "script-src 'self' 'wasm-unsafe-eval'", // wasm-unsafe-eval: sql.js compiles its WebAssembly module; no JavaScript eval
        "style-src 'self'",
        "img-src 'self'",
        `connect-src ${connect.join(' ')}`,
        "object-src 'none'",
        "base-uri 'none'",
      ].join('; '),
    },
  };
  return manifest;
}
