// Prints the CHANGELOG.md section for one version. The release workflow uses this as the GitHub Release notes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function notesForVersion(markdown, version) {
  const lines = String(markdown).split('\n');
  let on = false;
  const out = [];
  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (on) break;
      const headVer = line.slice(3).trim().split(/\s+/)[0].replace(/^v/, '');
      if (headVer === version) on = true;
      continue;
    }
    if (on) out.push(line);
  }
  if (!on) return null;
  const body = out.join('\n').trim();
  return body ? `${body}\n` : null;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const version = process.argv[2];
  if (!version) {
    console.error('usage: node scripts/release-notes.mjs <version>');
    process.exit(1);
  }
  const text = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const notes = notesForVersion(text, version);
  if (!notes) {
    console.error(`CHANGELOG.md has no section for ${version}`);
    process.exit(1);
  }
  process.stdout.write(notes);
}
