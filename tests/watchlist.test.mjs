import assert from 'node:assert/strict';
import test from 'node:test';
import { formatWatchlist, watchlistEntries } from '../src/lib/watchlist.ts';

test('orders groups, drops placeholder or repeated names, and keeps custom statuses', () => {
  const entries = watchlistEntries([
    [
      { id: 'S-688', name: 'Genesis Chroma', status: 'Missing' },
      { id: 'C-007', name: '█████', status: 'Escaped' },
      { id: 'M-031', name: 'Mei', status: 'Escaped' },
    ],
    [{ id: 'R3VI', name: 'r3vi', status: 'Under review' }, { id: 'FF2400', name: 'None', status: 'Wanted' }],
    [{ name: 'Canvas', status: 'Wanted' }],
  ]);

  assert.deepEqual(entries, [
    { id: 'C-007', name: '', status: 'ESCAPED' },
    { id: 'M-031', name: 'Mei', status: 'ESCAPED' },
    { id: 'S-688', name: 'Genesis Chroma', status: 'MISSING' },
    { id: 'FF2400', name: '', status: 'WANTED' },
    { id: 'R3VI', name: '', status: 'UNDER REVIEW' },
    { id: '', name: 'Canvas', status: 'WANTED' },
  ]);
});

test('aligns IDs, names and statuses into monospace columns', () => {
  const rows = formatWatchlist(watchlistEntries([
    [{ id: 'M-031', name: 'Mei', status: 'Escaped' }, { id: 'S-688', name: 'Genesis Chroma', status: 'Missing' }],
    [{ name: 'Canvas', status: 'Wanted' }],
  ]));

  assert.deepEqual(rows, [
    'M-031    Mei               ESCAPED',
    'S-688    Genesis Chroma    MISSING',
    'Canvas                     WANTED',
  ]);
});

test('stacks statuses under their records when the table is too wide', () => {
  const entries = watchlistEntries([
    [{ id: 'M-031', name: 'Mei', status: 'Escaped' }, { id: 'S-688', name: 'Genesis Chroma', status: 'Missing' }],
    [{ name: 'Canvas', status: 'Wanted' }],
  ]);

  assert.equal(formatWatchlist(entries, 34).length, 3);
  assert.deepEqual(formatWatchlist(entries, 33), [
    'M-031  Mei',
    '  ESCAPED',
    'S-688  Genesis Chroma',
    '  MISSING',
    'Canvas',
    '  WANTED',
  ]);
});

test('an empty watchlist formats to no rows', () => {
  assert.deepEqual(watchlistEntries([[], [], []]), []);
  assert.deepEqual(formatWatchlist([]), []);
});
