import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { notesForVersion } from '../../scripts/release-notes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');

describe('release notes', () => {
  it('the changelog has a section for the package version', () => {
    const notes = notesForVersion(changelog, pkg.version);
    expect(notes).toMatch(/\S/);
    expect(notes).not.toMatch(/^## /m);
  });

  it('stops at the next heading and ignores other versions', () => {
    const sample = ['# Changelog', '', '## 0.1.0', '', 'old', '', '## 0.2.0', '', 'new', ''].join('\n');
    expect(notesForVersion(sample, '0.2.0')).toBe('new\n');
    expect(notesForVersion(sample, '9.9.9')).toBeNull();
  });
});
