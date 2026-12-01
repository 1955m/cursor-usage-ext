import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_KEY, alarmAction, mayRun, onAutoChange, parseAuto, readAuto, writeAuto } from '../../src/shared/autoupdate.js';

describe('auto-update switch state', () => {
  it('defaults to running; only an explicit true means paused', () => {
    expect(parseAuto(undefined)).toEqual({ paused: false, changedAt: null });
    expect(parseAuto(null).paused).toBe(false);
    expect(parseAuto({}).paused).toBe(false);
    expect(parseAuto({ paused: 'yes' }).paused).toBe(false);
    expect(parseAuto({ paused: true, changedAt: 5 })).toEqual({ paused: true, changedAt: 5 });
    expect(parseAuto({ paused: false, changedAt: 'x' })).toEqual({ paused: false, changedAt: null });
  });
});

describe('alarm guard', () => {
  const alarm = { name: 'a', periodInMinutes: 5 };
  it('running: create when missing or with another period, otherwise leave it', () => {
    expect(alarmAction({ paused: false, alarm: undefined, periodMinutes: 5 })).toBe('create');
    expect(alarmAction({ paused: false, alarm: { periodInMinutes: 30 }, periodMinutes: 5 })).toBe('create');
    expect(alarmAction({ paused: false, alarm, periodMinutes: 5 })).toBe('keep');
  });
  it('paused: clear a leftover alarm, never create one', () => {
    expect(alarmAction({ paused: true, alarm, periodMinutes: 5 })).toBe('clear');
    expect(alarmAction({ paused: true, alarm: undefined, periodMinutes: 5 })).toBe('keep');
    expect(alarmAction({ paused: true, alarm: null, periodMinutes: 5 })).toBe('keep');
  });
  it('paused drops every automatic start (alarm, browser start, install) but not asked-for runs', () => {
    for (const source of ['alarm', 'startup', 'install']) {
      expect(mayRun({ paused: true, source })).toBe(false);
      expect(mayRun({ paused: false, source })).toBe(true);
    }
    for (const source of ['manual', 'resume', 'test']) expect(mayRun({ paused: true, source })).toBe(true);
  });
});

describe('persisted flag', () => {
  afterEach(() => { delete globalThis.chrome; });

  function fakeChrome() {
    const data = {};
    const listeners = [];
    globalThis.chrome = {
      storage: {
        local: {
          get: async (key) => (key in data ? { [key]: data[key] } : {}),
          set: async (obj) => {
            const changes = {};
            for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: data[k], newValue: v }; data[k] = v; }
            listeners.forEach((fn) => fn(changes, 'local'));
          },
        },
        onChanged: { addListener: (fn) => listeners.push(fn), removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1) },
      },
    };
    return data;
  }

  it('reads running when nothing is stored, and what was written afterwards', async () => {
    const data = fakeChrome();
    expect((await readAuto()).paused).toBe(false);
    await writeAuto(true, 123);
    expect(data[AUTO_KEY]).toEqual({ paused: true, changedAt: 123 });
    expect(await readAuto()).toEqual({ paused: true, changedAt: 123 });
    await writeAuto(false, 456);
    expect((await readAuto()).paused).toBe(false);
  });

  it('tells every listener (the other page) when the flag changes, and only then', async () => {
    fakeChrome();
    const seen = vi.fn();
    const off = onAutoChange(seen);
    await chrome.storage.local.set({ somethingElse: 1 });
    expect(seen).not.toHaveBeenCalled();
    await writeAuto(true, 1);
    expect(seen).toHaveBeenCalledWith({ paused: true, changedAt: 1 });
    off();
    await writeAuto(false, 2);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
