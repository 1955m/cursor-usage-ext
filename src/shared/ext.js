// Helpers for extension pages (popup, dashboard): open the database read-only
// from the extension's private storage, and learn when the collector wrote.
import { loadSql, openDatabase } from '../db/sqlite.js';
import { opfsStore } from '../db/stores.js';
import { SIGNAL_KEY, STATUS_KEY } from './status.js';

export const store = opfsStore();

// A read-only copy of the newest database file; null when nothing has been written yet.
export async function openReadOnlyDb() {
  const wasm = await (await fetch(chrome.runtime.getURL('sql-wasm.wasm'))).arrayBuffer();
  const SQL = await loadSql(wasm);
  const { db, source } = await openDatabase(store, SQL, { readOnly: true });
  if (source === 'fresh') {
    db.close();
    return null;
  }
  return db;
}

// Call `fn` when the collector reports a new write or a status change.
export function onCollectorUpdate(fn) {
  const listener = (changes, area) => {
    if ((area === 'session' && changes[SIGNAL_KEY]) || (area === 'local' && changes[STATUS_KEY])) fn();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function fetchNow() {
  return chrome.runtime.sendMessage({ type: 'cu:fetch-now' });
}
