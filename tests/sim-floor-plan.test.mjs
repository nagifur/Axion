import assert from 'node:assert/strict';
import test from 'node:test';
import { loadFacility } from '../src/lib/sim/roomLoader.ts';
import { FLOOR_PLAN_STYLE, exitSide, overlaps, planFacility, planFloor, resolvePlacement } from '../src/lib/sim/floorPlan.ts';

const facility = loadFacility();
const cellNumber = (id) => Number(id.match(/(\d+)$/)[1]);

test('every floor places each of its rooms once, without overlaps, inside the plan', async () => {
  const data = await facility;
  const plans = planFacility(data);
  assert.deepEqual([...plans.keys()], [...new Set(data.map((room) => room.level))].sort((a, b) => a - b));
  for (const [level, plan] of plans) {
    const ids = data.filter((room) => room.level === level).map((room) => room.id).sort();
    assert.deepEqual(plan.rooms.map((room) => room.id).sort(), ids, `level ${level}`);
    for (const [i, a] of plan.rooms.entries()) {
      const source = data.find((room) => room.id === a.id);
      assert.deepEqual([a.w, a.h], [source.width, source.height], 'tiles keep the room size');
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= plan.width && a.y + a.h <= plan.height, `${a.id} inside level ${level}`);
      for (const b of plan.rooms.slice(i + 1)) {
        assert.ok(!overlaps(a, b, FLOOR_PLAN_STYLE.spacing - 1), `${a.id} and ${b.id} keep their spacing`);
      }
    }
  }
});

test('the plan is deterministic', async () => {
  const data = await facility;
  assert.deepEqual(planFloor(data, 1), planFloor(data, 1));
  assert.deepEqual(planFloor(data, 3), planFloor([...data].reverse(), 3), 'input order does not matter');
});

test('connectors run orthogonally from the door wall of one room to the door wall of the other', async () => {
  const data = await facility;
  for (const plan of planFacility(data).values()) {
    for (const link of plan.links) {
      const points = link.points;
      for (let i = 1; i < points.length; i++) {
        assert.ok(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y, 'segments are axis-aligned');
      }
      for (const [end, point] of [[link.from, points[0]], [link.to, points.at(-1)]]) {
        const rect = plan.rooms.find((room) => room.id === end.room);
        const exit = data.find((room) => room.id === end.room).nav.exits.find((candidate) => candidate.id === end.door);
        const edge = { north: rect.y, south: rect.y + rect.h, west: rect.x, east: rect.x + rect.w }[exitSide(exit)];
        const along = exitSide(exit) === 'north' || exitSide(exit) === 'south' ? point.y : point.x;
        assert.equal(along, edge, `${end.room}:${end.door} starts on its ${exitSide(exit)} wall`);
      }
    }
  }
});

test('heavy containment cells stack in two lanes in door order, odd cells in the back lane', async () => {
  const plan = planFloor(await facility, 3);
  const bank = plan.banks.find((candidate) => candidate.parent === 'level-3-heavy-containment-room');
  assert.equal(bank.side, 'north');
  assert.equal(bank.lanes, 2);
  const parent = plan.rooms.find((room) => room.id === bank.parent);
  const cells = plan.rooms.filter((room) => room.bank === bank.id);
  assert.equal(cells.length, 10);
  for (const cell of cells) {
    assert.equal(cell.lane, cellNumber(cell.id) % 2 ? 1 : 0);
    assert.ok(cell.y + cell.h < parent.y, `${cell.id} is above the containment room`);
  }
  for (const lane of [0, 1]) {
    const row = cells.filter((cell) => cell.lane === lane).sort((a, b) => a.x - b.x);
    assert.deepEqual(row.map((cell) => cellNumber(cell.id)), row.map((cell) => cellNumber(cell.id)).sort((a, b) => a - b));
  }
  const front = cells.filter((cell) => cell.lane === 0);
  assert.ok(cells.filter((cell) => cell.lane === 1).every((cell) => front.every((other) => cell.y + cell.h < other.y)));
});

test('personal rooms hang off both sides of the dorms in single lanes, in door order', async () => {
  const plan = planFloor(await facility, 1);
  const dorms = plan.rooms.find((room) => room.id === 'level-1-dorms');
  for (const side of ['west', 'east']) {
    const bank = plan.banks.find((candidate) => candidate.parent === dorms.id && candidate.side === side);
    assert.equal(bank.lanes, 1);
    const rooms = plan.rooms.filter((room) => room.bank === bank.id).sort((a, b) => a.y - b.y);
    assert.equal(rooms.length, 5);
    assert.ok(rooms.every((room) => side === 'west' ? room.x + room.w < dorms.x : room.x > dorms.x + dorms.w));
    const numbers = rooms.map((room) => cellNumber(room.id));
    assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  }
});

test('placement slides along the wall before pushing outward, unless pushing is cheaper', () => {
  const ideal = { x: 0, y: 0, w: 100, h: 50 };
  const placed = [{ x: 0, y: 0, w: 100, h: 50 }];
  assert.deepEqual(resolvePlacement({ ...ideal, x: 500 }, 'north', placed, 10), { x: 0, y: 0 }, 'clear spots stay put');
  assert.deepEqual(resolvePlacement(ideal, 'north', placed, 10, 2), { x: 110, y: 0 });
  assert.deepEqual(resolvePlacement(ideal, 'north', placed, 10, 1), { x: 0, y: -60 });
  const blocked = resolvePlacement(ideal, 'north', placed, 10, 2, [{ x: 90, y: -400, w: 400, h: 800 }]);
  assert.deepEqual(blocked, { x: -110, y: 0 }, 'keep-out channels are avoided');
});
