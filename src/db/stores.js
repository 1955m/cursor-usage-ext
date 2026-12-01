// Persistence for the database file. A store has:
//   loadAll(): Promise<Uint8Array[]>  all stored copies, newest first
//   save(bytes): Promise<void>        add a new copy, then drop old ones
// Writes never touch an existing copy, so a killed service worker leaves the
// previous copy intact; readers always pick the newest copy that opens.

const FILE_RE = /^usage\.(\d+)\.sqlite$/;
const KEEP = 2;

export function opfsStore({ dirName = 'cursor-usage-db' } = {}) {
  async function dir() {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(dirName, { create: true });
  }

  async function listGenerations(d) {
    const gens = [];
    for await (const [name] of d.entries()) {
      const m = FILE_RE.exec(name);
      if (m) gens.push({ gen: Number(m[1]), name });
    }
    return gens.sort((a, b) => b.gen - a.gen);
  }

  return {
    async loadAll() {
      const d = await dir();
      const out = [];
      for (const { name } of await listGenerations(d)) {
        try {
          const file = await (await d.getFileHandle(name)).getFile();
          out.push(new Uint8Array(await file.arrayBuffer()));
        } catch {
          // removed by a concurrent save; the next copy covers it
        }
      }
      return out;
    },

    async save(bytes) {
      const d = await dir();
      const gens = await listGenerations(d);
      const next = (gens[0] ? gens[0].gen : 0) + 1;
      const handle = await d.getFileHandle(`usage.${String(next).padStart(8, '0')}.sqlite`, { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close(); // the file only becomes visible with its full content
      for (const old of gens.slice(KEEP - 1)) {
        await d.removeEntry(old.name).catch(() => {});
      }
    },

    async sizeBytes() {
      const d = await dir();
      const [newest] = await listGenerations(d);
      if (!newest) return 0;
      return (await (await d.getFileHandle(newest.name)).getFile()).size;
    },

    async clear() {
      const d = await dir();
      for (const { name } of await listGenerations(d)) await d.removeEntry(name).catch(() => {});
    },
  };
}

// In-memory store for tests.
export function memoryStore(initial = []) {
  let copies = [...initial];
  return {
    async loadAll() {
      return copies.map((c) => c.slice());
    },
    async save(bytes) {
      copies = [bytes.slice(), ...copies].slice(0, KEEP);
    },
    async sizeBytes() {
      return copies[0] ? copies[0].length : 0;
    },
    async clear() {
      copies = [];
    },
    get copies() {
      return copies;
    },
  };
}
