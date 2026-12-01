import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildFixtures } from '../../scripts/gen-fixtures.mjs';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

describe('committed fixtures', () => {
  it('are exactly what scripts/gen-fixtures.mjs produces (run `npm run fixtures` after changing the generator)', () => {
    for (const [name, json] of Object.entries(buildFixtures())) {
      expect(JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')), name).toEqual(json);
    }
  });
});
