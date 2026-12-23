import assert from 'node:assert/strict';
import test from 'node:test';
import { cameraMapLevels } from '../src/lib/sim/monitoring/cameraMap.ts';

const room = (id, level, col, row, links = {}, extra = {}) =>
  ({ id, level, width: 100, map: { col, row }, links, ...extra });
const link = (target) => ({ room: target, door: 'x' });

test('places cameras on odd grid tracks and draws a corridor between linked neighbours', () => {
  const [level] = cameraMapLevels([
    room('a', 1, 0, 0, { east: link('b'), south: link('c') }),
    room('b', 1, 1, 0, { west: link('a') }),
    room('c', 1, 0, 1, { north: link('a') }),
  ]);
  assert.deepEqual(level.rooms.map(({ room, gridColumn, gridRow }) => [room.id, gridColumn, gridRow]), [
    ['a', 1, 1], ['b', 3, 1], ['c', 1, 3],
  ]);
  assert.deepEqual(level.corridors, [{ col: 2, row: 1, dir: 'h' }, { col: 1, row: 2, dir: 'v' }]);
  assert.equal(level.columns, 'minmax(120px, 100fr) 10px minmax(120px, 100fr)');
  assert.equal(level.rows, 'auto 8px auto');
});

test('leaves unlinked neighbours apart and keeps camera groups off the floor plan', () => {
  const [level] = cameraMapLevels([
    room('a', 2, 0, 0),
    room('b', 2, 1, 0),
    room('feed', 2, 0, 0, { door: link('a') }, { cameraGroup: 'Vents' }),
  ]);
  assert.deepEqual(level.corridors, []);
  assert.deepEqual(level.rooms.map((placed) => placed.room.id), ['a', 'b']);
  assert.deepEqual(level.groups.map((group) => [group.name, group.rooms.map((r) => r.id), group.connections.map((r) => r.id)]), [
    ['Vents', ['feed'], ['a']],
  ]);
});

test('builds one level per floor and rejects rooms the layout never placed', () => {
  const levels = cameraMapLevels([room('a', 1, 0, 0), room('b', 2, 0, 0)]);
  assert.deepEqual(levels.map((entry) => entry.level), [1, 2]);
  assert.throws(() => cameraMapLevels([{ id: 'lost', level: 1, width: 10, links: {} }]), /lost has no camera map position/);
});
