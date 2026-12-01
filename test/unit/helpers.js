import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Db, loadSql } from '../../src/db/sqlite.js';
import { migrate } from '../../src/db/migrations.js';

const here = dirname(fileURLToPath(import.meta.url));

export const fixture = (name) => JSON.parse(readFileSync(join(here, '..', 'fixtures', `${name}.json`), 'utf8'));

export async function freshDb() {
  const SQL = await loadSql();
  const db = new Db(SQL);
  migrate(db);
  return { SQL, db };
}
