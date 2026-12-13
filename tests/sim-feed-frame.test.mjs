import assert from 'node:assert/strict';
import test from 'node:test';
import { feedAspect, MAX_FEED_ASPECT, MIN_FEED_ASPECT } from '../src/lib/sim/monitoring/feedFrame.ts';

const room = (id, width, height, templateId) => ({ id, width, height, templateId });

test('the camera screen takes the room shape that leaves the least empty space overall', () => {
  // A 2:1 screen wastes the least across 1.9, 2 and 2.6; wider or narrower screens waste more.
  assert.equal(feedAspect([room('a', 190, 100), room('b', 200, 100), room('c', 260, 100)]), 2);
});

test('rooms sharing artwork count once when choosing the screen shape', () => {
  const instances = Array.from({ length: 10 }, (_, index) => room(`personal-${index}`, 180, 100, 'personal'));
  assert.equal(feedAspect([...instances, room('hall', 220, 100), room('corridor', 230, 100)]), 2.2);
});

test('the screen shape stays within sensible bounds', () => {
  assert.equal(feedAspect([room('tower', 100, 200)]), Math.round(MIN_FEED_ASPECT * 1000) / 1000);
  assert.equal(feedAspect([room('tunnel', 600, 100)]), MAX_FEED_ASPECT);
});
