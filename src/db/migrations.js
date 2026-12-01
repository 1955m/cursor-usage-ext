import schemaSql from './schema.sql';

// Split schema.sql into [{ version, name, sql }] at the "-- migration N: name" markers.
export function parseMigrations(sqlText = schemaSql) {
  const out = [];
  let current = null;
  for (const line of sqlText.split('\n')) {
    const m = /^-- migration (\d+): (.+)$/.exec(line);
    if (m) {
      current = { version: Number(m[1]), name: m[2].trim(), lines: [] };
      out.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  const migrations = out.map((x) => ({ version: x.version, name: x.name, sql: x.lines.join('\n') }));
  migrations.forEach((x, i) => {
    if (x.version !== i + 1) throw new Error(`schema.sql: migration numbers must be 1..n, got ${x.version} at position ${i + 1}`);
  });
  return migrations;
}

// Bring `db` (a Db from sqlite.js) up to date. Returns the list of versions applied now.
export function migrate(db, migrations = parseMigrations()) {
  db.exec('CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  const done = new Set(db.all('SELECT version FROM migrations').map((r) => r.version));
  const applied = [];
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    db.tx(() => {
      db.exec(m.sql);
      db.run('INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)', [m.version, m.name, Date.now()]);
    });
    applied.push(m.version);
  }
  return applied;
}

export function schemaVersion(db) {
  const row = db.get('SELECT MAX(version) AS v FROM migrations');
  return row ? row.v : 0;
}
