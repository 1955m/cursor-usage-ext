import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// schema.sql is imported as text by the source (esbuild does the same with --loader:.sql=text).
const sqlAsText = {
  name: 'sql-as-text',
  transform(_code, id) {
    if (id.endsWith('.sql')) return { code: `export default ${JSON.stringify(readFileSync(id, 'utf8'))};`, map: null };
    return null;
  },
};

export default defineConfig({
  plugins: [sqlAsText],
  test: {
    include: ['test/unit/**/*.test.js'],
    environment: 'node',
  },
});
