import assert from 'node:assert/strict';
import test from 'node:test';
import { loadProgress } from '../src/lib/sim/monitoring/monitorProgress.ts';

const withStorage = (t, raw) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => raw, setItem() {} },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
};

test('loadProgress keeps stored strings, including retired achievement IDs', (t) => {
  withStorage(t, JSON.stringify({
    achievements: ['doppelganger', 'retired-achievement', 7, null, { id: 'x' }],
    identified: ['FF2400', false],
    cameras: 'not-a-list',
    camera: 'level-1-lobby',
  }));
  assert.deepEqual(loadProgress(), {
    achievements: ['doppelganger', 'retired-achievement'],
    identified: ['FF2400'],
    cameras: [],
    camera: 'level-1-lobby',
  });
});
