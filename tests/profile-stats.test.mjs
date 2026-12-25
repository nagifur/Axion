import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeStatValue } from '../src/lib/profileStats.ts';

test('normalizes standalone unknown values with optional hyphens, case, and whitespace', () => {
  for (const value of ['-Unknown-', '-Unknown', 'Unknown-', 'Unknown', ' \t-uNKnOWn- \n']) {
    assert.equal(normalizeStatValue(value), 'Unknown');
  }
});

test('preserves numbers and does not rewrite other values or hover markup', () => {
  assert.equal(normalizeStatValue(0), '0');
  for (const value of ['None', '████', 'Unknown / 7', '26 / -Undeterminable-', '{{-Unknown-|Details unknown}}']) {
    assert.equal(normalizeStatValue(value), value);
  }
});
