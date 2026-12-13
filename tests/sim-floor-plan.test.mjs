import assert from 'node:assert/strict';
import test from 'node:test';
import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { FLOOR_PLAN_STYLE, dockOffset, exitSide, overlaps, planFacility, planFloor, resolvePlacement, stackFloors } from '../src/lib/sim/monitoring/overview/floorPlan.ts';
import { measureShape, outline, spanAt } from '../src/lib/sim/rooms/roomShape.ts';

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

test('every door between two rooms on a floor docks them doorway to doorway, both ways', async () => {
  const data = await facility;
  const byId = new Map(data.map((room) => [room.id, room]));
  for (const [level, plan] of planFacility(data)) {
    const doors = data.filter((room) => room.level === level).flatMap((room) => Object.entries(room.links)
      .filter(([door, link]) => byId.get(link.room)?.level === level && room.nav.exits.some((exit) => exit.id === door && exit.kind === 'door')));
    assert.equal(plan.docks.length, doors.length, `level ${level} docks every door`);
    for (const dock of plan.docks) {
      const back = plan.docks.find((other) => other.from.room === dock.to.room && other.from.door === dock.to.door);
      assert.ok(back, `${dock.from.room} -> ${dock.to.room} docks back`);
      assert.deepEqual([back.offset.x, back.offset.y], [-dock.offset.x || 0, -dock.offset.y || 0], 'the same placement from either side');
      const from = byId.get(dock.from.room), to = byId.get(dock.to.room);
      const vertical = dock.side === 'north' || dock.side === 'south';
      const axis = vertical ? 'cols' : 'rows';
      const [first, second] = dock.side === 'south' || dock.side === 'east' ? [from, to] : [to, from];
      const shift = (vertical ? dock.offset.y : dock.offset.x) * (first === from ? 1 : -1);
      const lineUp = (vertical ? dock.offset.x : dock.offset.y) * (first === from ? 1 : -1);
      let touching = false;
      for (let at = 0; at < (vertical ? first.width : first.height); at++) {
        const a = spanAt(first, axis, at), b = spanAt(second, axis, at - lineUp);
        if (!a || !b) continue;
        assert.ok(a[1] <= b[0] + shift, `${dock.from.room} and ${dock.to.room} art doesn't overlap at ${at}`);
        touching ||= a[1] === b[0] + shift;
      }
      assert.ok(touching, `${dock.from.room} and ${dock.to.room} art touches`);
    }
  }
});

test('a docked room sits off the door\'s wall with the doors\' floor points lined up', () => {
  const exit = (id, side, base) => ({ id, kind: 'door', side, bounds: { x: 0, y: 0, w: 1, h: 1 }, threshold: base, base });
  const corridor = { width: 400, height: 300 }, restroom = { width: 200, height: 160 };
  const east = dockOffset(corridor, exit('east', 'east', { x: 398, y: 220 }), restroom, exit('west', 'west', { x: 2, y: 120 }), 0);
  assert.deepEqual(east, { x: 400, y: 100 }, 'right of the corridor, floors level');
  const north = dockOffset(corridor, exit('north', 'north', { x: 180, y: 40 }), restroom, exit('south', 'south', { x: 100, y: 158 }), 8);
  assert.deepEqual(north, { x: 80, y: -168 }, 'above the corridor across the gap, doors in line');
  // Wide at the top, narrow by its door: only the narrow band shares rows with the corridor.
  const dorms = { width: 300, height: 160, shape: { step: 80, rows: [[0, 300], [200, 300]], cols: [] } };
  const painted = dockOffset(corridor, exit('east', 'east', { x: 398, y: 40 }), dorms, exit('west', 'west', { x: 202, y: 150 }), 0);
  assert.deepEqual(painted, { x: 200, y: -110 }, 'pressed together until the art in the shared rows touches');
});

test('a room\'s shape is its art without the dark void around it', () => {
  // A void border with a notch cut into the room, and dark paint inside the room that isn't void.
  const pixels = [
    '.......',
    '.####..',
    '.##d##.',
    '.#####.',
    '.......',
  ];
  const rgba = pixels.flatMap((row) => [...row].map((cell) => (cell === '#' ? [90, 90, 90, 255] : cell === 'd' ? [4, 4, 4, 255] : [0, 0, 0, 255])).flat());
  const shape = measureShape(rgba, 7, 5, { step: 1, voidLevel: 16, minAlpha: 8 });
  assert.deepEqual(shape.rows, [null, [1, 5], [1, 6], [1, 6], null]);
  assert.deepEqual(shape.cols, [null, [1, 4], [1, 4], [1, 4], [1, 4], [2, 4], null]);
  const room = { width: 7, height: 5, shape };
  assert.deepEqual(spanAt(room, 'rows', 2), [1, 6]);
  assert.equal(spanAt(room, 'rows', 9), null);
  assert.deepEqual(outline(room).slice(0, 3), [{ x: 5, y: 1 }, { x: 5, y: 2 }, { x: 6, y: 2 }], 'follows the notch');
  assert.equal(measureShape(Array(4 * 4).fill(200), 2, 2), undefined, 'art painted to the edges keeps its rectangle');
});

test('floors stack in level order with their lift shafts lined up', () => {
  const floors = [
    { level: 2, bounds: { x: 0, y: 50, w: 300, h: 100 }, shaft: 40 },
    { level: 0, bounds: { x: 0, y: 0, w: 500, h: 200 }, shaft: 250 },
    { level: 1, bounds: { x: 0, y: 0, w: 0, h: 0 }, shaft: 0 },
  ];
  const offsets = stackFloors(floors, 1, 100);
  assert.deepEqual(offsets.get(1), { x: 0, y: 0 });
  // Above home: its bottom edge a gap above home's top.
  assert.deepEqual(offsets.get(0), { x: -250, y: -300 });
  // Below home: its visible top a gap below home's bottom.
  assert.deepEqual(offsets.get(2), { x: -40, y: 50 });
});

test('skipped levels leave a gap for each level between floors', () => {
  const floors = [
    { level: 0, bounds: { x: 0, y: 0, w: 10, h: 10 }, shaft: 5 },
    { level: 3, bounds: { x: 0, y: 0, w: 10, h: 10 }, shaft: 5 },
  ];
  assert.deepEqual(stackFloors(floors, 0, 100).get(3), { x: 0, y: 310 });
  assert.equal(stackFloors(floors, 7, 100).size, 0);
});
