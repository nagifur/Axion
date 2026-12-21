import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { NAV_COLORS, NavMapError, parseNavMap } from '../src/lib/sim/rooms/navMap.ts';
import { NavGrid } from '../src/lib/sim/rooms/pathfinding.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { PROP_COLLISIONS } from '../src/lib/sim/props/propCollisions.ts';
import { SIM_ASSETS_DIR, loadFacility, loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { World } from '../src/lib/sim/world.ts';
import { doorTowardExit, stepsTowardRooms, stepTowardWork, wanderDoors, wanderFloors } from '../src/lib/sim/facility/routing.ts';
import { exitThroughDoor, rideElevatorOut } from '../src/lib/sim/facility/transport.ts';
import { wait, walkTo } from '../src/lib/sim/actors/tasks.ts';
import { conversationPoint } from '../src/lib/sim/actors/conversation.ts';
import { planNext } from '../src/lib/sim/actors/planning.ts';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { random, seededRandom, setRandomSource } from '../src/lib/sim/random.ts';
import { PROP_TYPES } from '../src/lib/sim/rendering/sprites.ts';

const color = (kind) => [...NAV_COLORS.find((entry) => entry.kind === kind).rgb, 255];
const CLEAR = [0, 0, 0, 0];

test('room foregrounds are discovered automatically and must match the room canvas', async (t) => {
  const assets = await mkdtemp(path.join(tmpdir(), 'axion-foregrounds-'));
  t.after(() => rm(assets, { recursive: true, force: true }));
  const folder = path.join(assets, 'rooms', 'test');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'room.json'), JSON.stringify({ name: 'Test', level: 1, camera: 'CAM TEST', props: [] }));
  const png = (file, width, height, background) =>
    sharp({ create: { width, height, channels: 4, background } }).png().toFile(path.join(folder, file));
  await png('room.png', 32, 16, '#000000');
  await png('nav_map.png', 32, 16, '#00ff00');
  assert.equal((await loadRoom('test', assets)).foregrounds, undefined, 'layers are optional');
  await png('fg_wall.png', 32, 16, '#ffffff');
  await png('fg_ceiling.png', 32, 16, '#ffffff');
  await png('prototype.png', 5, 5, '#ffffff');
  const data = await loadRoom('test', assets);
  assert.deepEqual(data.foregrounds, ['fg_ceiling.png', 'fg_wall.png']);
  assert.deepEqual(new Room(data).foregrounds, data.foregrounds);
  const configure = (foregroundDepths) => writeFile(path.join(folder, 'room.json'),
    JSON.stringify({ name: 'Test', level: 1, props: [], foregroundDepths }));
  await configure({ 'fg_wall.png': 0, 'fg_ceiling.png': 16 });
  const configured = await loadRoom('test', assets);
  assert.deepEqual(configured.foregroundDepths, { 'fg_wall.png': 0, 'fg_ceiling.png': 16 });
  assert.deepEqual(new Room(configured).foregroundDepths, configured.foregroundDepths);
  for (const invalid of [null, [], 10, 'fg_wall.png']) {
    await configure(invalid);
    await assert.rejects(loadRoom('test', assets), /"foregroundDepths" must be an object/);
  }
  await configure({ 'fg_missing.png': 8 });
  await assert.rejects(loadRoom('test', assets), /fg_missing\.png.*no matching fg_\*\.png/);
  for (const invalid of [null, true, '8', {}, -1, 17]) {
    await configure({ 'fg_wall.png': invalid });
    await assert.rejects(loadRoom('test', assets), /fg_wall\.png.*finite floor Y between 0 and 16/);
  }
  await configure(undefined);
  await png('fg_wall.png', 31, 16, '#ffffff');
  await assert.rejects(loadRoom('test', assets), /fg_wall\.png is 31×16 but room\.png is 32×16/);
  const dorms = await loadRoom('level-1-dorms');
  assert.ok(dorms.foregrounds.includes('fg_ceiling.png'), 'the supplied ceiling is registered');
  assert.equal(dorms.foregroundDepths, undefined, 'existing ceilings remain overlays');
  const cafeteria = await loadRoom('level-1-cafeteria');
  assert.equal(new Room(cafeteria).foregroundDepths['fg_counter.png'], 243);
});

// Builds RGBA pixels from rows of characters: g = floor, d = door, e = elevator, . = transparent.
function paint(rows, extra = {}) {
  const palette = { g: color('floor'), d: color('door'), e: color('elevator'), r: color('blocked'), '.': CLEAR, ...extra };
  const width = rows[0].length;
  const pixels = new Uint8Array(width * rows.length * 4);
  rows.forEach((row, y) => [...row].forEach((char, x) => pixels.set(palette[char], (y * width + x) * 4)));
  return { pixels, width, height: rows.length };
}

const parse = (rows, extra) => {
  const { pixels, width, height } = paint(rows, extra);
  return parseNavMap(pixels, width, height, 'test.png');
};

test('reads floor spans and exits from a nav map', () => {
  const nav = parse([
    'd...e....d',
    'd...e....d',
    'dgggggggdd',
    '.ggggggggr',
  ]);
  assert.deepEqual(nav.floor[2], [1, 8]);
  assert.deepEqual(nav.floor[3], [1, 9]);
  assert.deepEqual(nav.exits.map((exit) => exit.id), ['west', 'east', 'elevator']);
  const elevator = nav.exits.find((exit) => exit.kind === 'elevator');
  assert.deepEqual(elevator.bounds, { x: 4, y: 0, w: 1, h: 2 });
  assert.deepEqual(elevator.threshold, { x: 4, y: 2 });
});

test('numbers doors that share a wall, left to right', () => {
  const nav = parse([
    'd.d.......',
    'gggggggggg',
  ]);
  assert.deepEqual(nav.exits.map((exit) => exit.id), ['north-1', 'north-2']);
});

test('names doors by the wall they are in, from where the floor touches them', () => {
  const nav = parse([
    '....dd....',
    'd...gg...d',
    'dggggggggd',
    '.gggggggg.',
    '...ddd....',
  ]);
  const sides = Object.fromEntries(nav.exits.map((exit) => [exit.id, exit.side]));
  assert.deepEqual(sides, { west: 'west', north: 'north', south: 'south', east: 'east' });
});

test('free-standing side doors take their threshold from the room-facing floor', () => {
  const nav = parse([
    'ggggggggggg',
    'gggddgggggg',
    'gggddgggggg',
    'gggddgggggg',
    'gggddgggggg',
  ]);
  const [door] = nav.exits;
  assert.equal(door.side, 'west');
  assert.ok(door.threshold.x >= 5, `threshold ${JSON.stringify(door.threshold)} is east of the door art`);
});

test('reports mistakes with the pixel position', () => {
  assert.throws(() => parse(['ggx'], { x: [12, 34, 56, 255] }), /unexpected colour #0C2238 at \(2, 0\)/);
  assert.throws(() => parse(['ggx'], { x: [5, 255, 0, 128] }), /semi-transparent pixel at \(2, 0\)/);
  assert.throws(() => parse(['gg.g']), /split into 2 separate areas.*\(3, 0\)/);
  assert.throws(() => parse(['d...', '.ggg']), /door at \(0, 0\) doesn't touch the green floor/);
  assert.throws(() => parse(['e.e', 'ggg']), /only one elevator/);
  assert.throws(() => parse(['....']), NavMapError);
});

test('accepts close-enough hand-picked colours', () => {
  assert.doesNotThrow(() => parse(['gx'], { x: [0, 255, 0, 255] }));
});

test('disconnected floors require an explicit opt-in and their own exits', () => {
  const read = (rows) => {
    const { pixels, width, height } = paint(rows);
    return parseNavMap(pixels, width, height, 'test.png', true);
  };
  const nav = read(['dgg..ggd']);
  assert.equal(nav.floorAreas.length, 2);
  assert.deepEqual(nav.floorAreas, [[[1, 3]], [[5, 7]]]);
  assert.throws(() => read(['dgg..gg.']), /separate floor area.*has no door or elevator/);
  assert.throws(() => read(['ggdgg']), /touches multiple separate floor areas/);
  assert.throws(() => parse(['dgg..ggd']), /split into 2 separate areas/);
});

const areaStaff = {
  id: 'area-staff', name: 'Area staff', href: '', tint: '#fff', scale: 1,
  position: 'Test', species: 'Human', accessLevel: '5', employeeID: 'area-staff', traits: [], weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
};

function areaRoom(id, split, exits = [], links = {}, level = 0) {
  const left = Array.from({ length: 80 }, () => [0, 64]);
  const right = Array.from({ length: 80 }, () => [80, 160]);
  return new Room({
    id, name: id, level, camera: id, width: 160, height: 80, props: [], links,
    nav: {
      width: 160, height: 80,
      floor: split ? left.map((row, y) => [...row, ...right[y]]) : left.map(() => [0, 160]),
      ...(split ? { floorAreas: [left, right] } : {}),
      exits: exits.map(([id, x]) => ({
        id, kind: 'door', side: id.split('-')[0],
        bounds: { x, y: 10, w: 2, h: 20 }, threshold: { x, y: 40 }, base: { x, y: 40 },
      })),
    },
  });
}

test('floor areas isolate walking and random destinations, while ghosts cross', () => {
  const room = areaRoom('split', true);
  const from = { x: 30, y: 40 };
  const to = { x: 120, y: 40 };
  assert.equal(room.canReach(from, to), false);
  assert.equal(room.route(from, to), null);
  assert.deepEqual(room.route(from, to, true), [to]);
  assert.equal(room.canReach(from, to, true), true);
  for (let i = 0; i < 100; i++) {
    const point = room.randomFloorPoint(() => i / 100, from);
    assert.equal(room.floorArea(point), room.floorArea(from));
    assert.ok(room.canReach(from, point));
  }
  assert.equal(room.floorArea(room.nearestWalkable({ x: 63, y: 40 })), 0);
  assert.equal(room.floorArea(room.nearestWalkable(to, from)), 0, 'exit snapping keeps its serving area');
});

test('random walks stay reachable when standing margins close a painted floor connection', () => {
  const floor = Array.from({ length: 80 }, (_, y) => y === 40 ? [0, 160] : [0, 64, 80, 160]);
  const room = new Room({
    id: 'narrow-connection', name: 'Narrow connection', level: 0, camera: 'test',
    width: 160, height: 80, props: [], links: {},
    nav: { width: 160, height: 80, floor, exits: [] },
  });
  const left = { x: 30, y: 40 };
  const right = { x: 120, y: 40 };
  assert.equal(room.sameFloorArea(left, right), true, 'green floor is connected');
  assert.equal(room.canReach(left, right), false, 'standing clearance closes the neck');
  for (const from of [left, right, { x: 30, y: 0 }]) {
    const random = seededRandom(42);
    for (let i = 0; i < 100; i++) {
      const target = room.randomFloorPoint(random, from);
      assert.ok(room.canReach(from, target), `reachable target from ${JSON.stringify(from)}`);
      assert.ok(room.route(from, target));
    }
  }
});

test('routes reject thin furniture barriers and blocked destinations', (t) => {
  PROP_TYPES.route_wall_test = { asset: 'route_wall_test' };
  PROP_COLLISIONS.set('route_wall_test', [{ x: 0, y: 0, w: 1, h: 80 }]);
  t.after(() => {
    delete PROP_TYPES.route_wall_test;
    PROP_COLLISIONS.revert('route_wall_test');
  });
  const room = areaRoom('barrier', false);
  room.setProps([{ type: 'route_wall_test', asset: 'route_wall_test', x: 21, y: 0, w: 1, h: 80, flip: false }]);
  for (const [from, to] of [
    [{ x: 18, y: 40 }, { x: 22, y: 40 }],
    [{ x: 20.4, y: 40 }, { x: 80, y: 40 }],
    [{ x: 18, y: 40 }, { x: 21, y: 40 }],
  ]) {
    assert.equal(room.canReach(from, to), false);
    assert.equal(room.route(from, to), null, `no route from ${from.x} to ${to.x}`);
    assert.deepEqual(room.route(from, to, true), [to], 'ghosts still ignore furniture');
  }
  assert.deepEqual(room.route({ x: 18, y: 40 }, { x: 20.4, y: 40 }), [{ x: 20.4, y: 40 }]);
  assert.equal(room.canReach({ x: 22, y: 40 }, { x: 80, y: 40 }), true, 'the exclusive right edge is not blocked');
  assert.deepEqual(room.route({ x: 80, y: 40 }, { x: 22, y: 40 }), [{ x: 22, y: 40 }]);
  for (const from of [{ x: 18, y: 40 }, { x: 22, y: 40 }]) {
    const random = seededRandom(42);
    for (let i = 0; i < 100; i++) {
      assert.ok(room.canReach(from, room.randomFloorPoint(random, from)), 'random walks cannot cross furniture');
    }
  }
  const rolls = [0, 0, 0.5];
  const jittered = room.randomFloorPoint(() => rolls.shift(), { x: 22, y: 40 });
  assert.equal(jittered.x, 22, 'jitter cannot jump across the thin barrier to x=20');
  room.setProps([]);
  assert.ok(room.randomFloorPoint(() => 0.99, { x: 18, y: 40 }).x > 22,
    'editing props rebuilds reachability so reopened floor is available');
});

test('routes recover standing clearance after falls and interrupted arrivals', () => {
  const room = areaRoom('recover', false);
  const from = { x: 30, y: 0 };
  const to = { x: 60, y: 40 };
  const path = room.route(from, to);
  assert.equal(room.canReach(from, to), true);
  assert.deepEqual(path[0], room.nearestWalkable(from));
  assert.deepEqual(path.at(-1), to);
  assert.ok(path.every((point) => room.isWalkable(point)));
});

test('seat routes approach on standing floor before entering their own furniture', () => {
  const room = areaRoom('seats', false);
  room.setProps([{ type: 'chair', asset: 'chair', x: 50, y: 0, w: 54, h: 55, flip: false }]);
  const seat = room.spots[0];
  const from = { x: 30, y: 40 };
  assert.equal(room.isWalkable(seat), false, 'the seat is deliberately inside the chair blocker');
  const path = room.route(from, seat);
  assert.equal(path.at(-1), seat);
  assert.ok(path.slice(0, -1).every((point) => room.isWalkable(point)));
  assert.equal(room.route(from, { x: seat.x, y: seat.y }), null, 'ordinary targets cannot enter furniture');
});

test('seat planning checks blocked approaches without A* and routes only when the agent walks', (t) => {
  PROP_TYPES.seat_wall_test = { asset: 'seat_wall_test' };
  PROP_COLLISIONS.set('seat_wall_test', [{ x: 0, y: 0, w: 1, h: 80 }]);
  t.after(() => {
    delete PROP_TYPES.seat_wall_test;
    PROP_COLLISIONS.revert('seat_wall_test');
  });
  const room = areaRoom('seat-detour', false);
  room.setProps([
    { type: 'chair', asset: 'chair', x: 70, y: 0, w: 54, h: 55, flip: false },
    { type: 'seat_wall_test', asset: 'seat_wall_test', x: 55, y: -30, w: 1, h: 80, flip: false },
  ]);
  const [seat] = room.spots;
  const [, wall] = room.props;
  const world = new World({ rooms: [room], roster: [], now: () => new Date(2026, 0, 1, 12) });
  const agent = world.spawn(areaStaff, room, { x: 30, y: 32 });
  const ghost = new Agent({ ...areaStaff, behavior: { ...areaStaff.behavior, ghost: true } }, room, agent);
  const findPath = t.mock.method(NavGrid.prototype, 'findPath');
  const route = t.mock.method(room, 'route');
  assert.equal(room.isWalkable(seat), false);
  assert.equal(room.lineClear(agent, room.nearestWalkable(seat)), false);
  assert.equal(world.freeSpot(room, 'chair', agent), seat, 'the wall has a detour');

  wall.y = 0;
  room.setProps(room.props);
  assert.equal(world.freeSpot(room, 'chair', agent), undefined, 'moving the wall closes the detour');
  assert.equal(world.freeSpot(room, 'chair', ghost), seat, 'ghosts ignore walls and seat blockers');
  wall.y = -30;
  room.setProps(room.props);
  assert.equal(world.freeSpot(room, 'chair', agent), seat, 'moving the wall back reopens the detour');
  assert.equal(route.mock.callCount(), 0);
  assert.equal(findPath.mock.callCount(), 0);

  t.mock.method(Math, 'random', () => 0.99);
  agent.update(world, 0);
  assert.equal(agent.activity, 'Grabbing a chair');
  assert.equal(agent.spot, seat);
  assert.equal(route.mock.callCount(), 1);
  assert.equal(findPath.mock.callCount(), 1);
  for (let i = 0; i < 100 && !agent.sitting; i++) agent.update(world, 0.1);
  assert.ok(agent.sitting);
  assert.deepEqual({ x: agent.x, y: agent.y }, { x: seat.x, y: seat.y });
  assert.equal(seat.prop.look, 'occupied');
  assert.equal(world.freeSpot(room, 'chair', ghost), undefined, 'the agent has reserved the occupied chair');
});

test('cafeteria chair selection preserves the seeded draw order and excludes broken and reserved seats', async (t) => {
  const room = new Room(await loadRoom('level-1-cafeteria'));
  const world = new World({ rooms: [room], roster: [] });
  const agent = world.spawn(areaStaff, room, { x: 1104, y: 117 });
  const other = world.spawn({ ...areaStaff, id: 'reservations' }, room, agent);
  const chairs = room.spots.filter((spot) => spot.kind === 'chair');
  assert.equal(chairs.length, 4);
  assert.ok(chairs[1].prop.break());
  other.spot = chairs[2];
  const candidates = chairs.filter((spot) => !spot.prop.broken && other.spot !== spot && room.route(agent, spot));
  assert.deepEqual(candidates, [chairs[0], chairs[3]]);

  const findPath = t.mock.method(NavGrid.prototype, 'findPath');
  const expected = seededRandom(42);
  setRandomSource(seededRandom(42));
  t.after(() => setRandomSource(null));
  for (let i = 0; i < 20; i++) {
    assert.equal(world.freeSpot(room, 'chair', agent), candidates[Math.floor(expected() * candidates.length)]);
  }
  assert.equal(random(), expected(), 'no draws are added or skipped');
  assert.equal(findPath.mock.callCount(), 0);
});

test('rooms without standing space report placement failures instead of returning blocked points', () => {
  // Painted floor can exist without enough clearance around the feet for a standing point.
  const narrow = new Room({
    id: 'narrow', name: 'Narrow', level: 0, camera: 'test', width: 12, height: 80, props: [], links: {},
    nav: { width: 12, height: 80, floor: Array.from({ length: 80 }, () => [0, 12]), exits: [] },
  });
  assert.throws(() => narrow.nearestWalkable({ x: 6, y: 40 }), /narrow:.*no walkable standing point/);
  assert.throws(() => narrow.randomFloorPoint(), /narrow:.*no walkable standing point/);
});

test('routine plans ignore seats, dispensers, and conversation partners on another area', (t) => {
  const room = areaRoom('split', true);
  room.setProps([
    { type: 'bench', asset: 'bench', x: 90, y: 0, w: 71, h: 37, flip: false },
    { type: 'vending_machine', asset: 'vending_machine', x: 100, y: 0, w: 40, h: 30, flip: false },
  ]);
  const world = new World({ rooms: [room], roster: [], now: () => new Date(2026, 0, 1, 12) });
  const agent = world.spawn(areaStaff, room, { x: 40, y: 40 });
  const partner = world.spawn({ ...areaStaff, id: 'partner' }, room, { x: 110, y: 40 });
  partner.setPlan(world, [wait(1000, 'Standing')]);
  partner.update(world, 0);
  assert.equal(world.freeSpot(room, 'bench', agent), undefined);
  const ghost = new Agent({ ...areaStaff, behavior: { ...areaStaff.behavior, ghost: true } }, room, agent);
  assert.ok(room.spots.includes(world.freeSpot(room, 'bench', ghost)), 'ghosts can choose seats on a different floor area');
  assert.equal(world.findChatPartner(agent), undefined);
  assert.equal(conversationPoint(agent, partner), undefined);
  const random = t.mock.method(Math, 'random', () => 0);
  for (let i = 0; i < 100; i++) {
    random.mock.mockImplementation(() => i / 100);
    const plan = planNext(agent, world);
    assert.ok(plan.every((task) => !/bench|vending|talk/i.test(task.activity)));
    agent.setPlan(world, plan);
    agent.update(world, 0.1);
    assert.equal(room.floorArea(agent), 0);
  }
});

test('facility routing cannot use a shortcut across another room\'s floor gap', () => {
  const a = areaRoom('a', false, [['east', 120]], { east: { room: 'b', door: 'west' } });
  const b = areaRoom('b', true, [['west', 30], ['east', 120]], {
    west: { room: 'a', door: 'east' }, east: { room: 'c', door: 'west' },
  });
  const c = areaRoom('c', false, [['west', 30], ['east', 120]], { west: { room: 'b', door: 'east' } }, 1);
  const world = new World({ rooms: [a, b, c], roster: [], now: () => new Date(2026, 0, 1, 12) });
  const agent = world.spawn(areaStaff, a, { x: 50, y: 40 });
  assert.equal(doorTowardExit(world, a, true, agent), null);
  assert.equal(stepTowardWork(world, areaStaff, a, agent), undefined);
  assert.equal(doorTowardExit(world, a, true), a.doors[0], 'room-only queries retain their existing behavior');
});

test('routing may revisit a room through a door serving a different floor area', () => {
  const a = areaRoom('a', false, [['east', 30], ['north', 120]], {
    east: { room: 'b', door: 'west' }, north: { room: 'b', door: 'north' },
  });
  const b = areaRoom('b', true, [['west', 30], ['north', 110], ['east', 130]], {
    west: { room: 'a', door: 'east' }, north: { room: 'a', door: 'north' }, east: { room: 'c', door: 'west' },
  });
  const c = areaRoom('c', false, [['west', 30], ['east', 130]], { west: { room: 'b', door: 'east' } });
  const world = new World({ rooms: [a, b, c], roster: [], now: () => new Date(2026, 0, 1, 12) });
  const agent = world.spawn(areaStaff, b, { x: 40, y: 40 });
  assert.equal(doorTowardExit(world, b, true, agent), b.doors[0]);
  assert.deepEqual(wanderDoors(world, agent), [b.doors[0]]);
  assert.equal(stepsTowardRooms(world, agent, [a, c]).get(c), b.doors[0]);
});

test('unreachable walking and transport cancel explicitly instead of crossing the gap', () => {
  for (const taskOf of [
    (room) => walkTo(room.doors[1].inside),
    (room) => exitThroughDoor(room.doors[1]),
    () => rideElevatorOut(),
  ]) {
    const room = areaRoom('split', true, [['west', 30], ['east', 120]]);
    // Put the elevator on the other area to exercise transport independently of the parser.
    room.elevator = { front: { x: 120, y: 40 } };
    const world = new World({ rooms: [room], roster: [], now: () => new Date(2026, 0, 1, 12) });
    const logs = [];
    world.hooks.log = (text) => logs.push(text);
    const agent = world.spawn(areaStaff, room, { x: 30, y: 40 });
    const task = taskOf(room);
    task.start(agent, world);
    assert.equal(task.update(agent, world, 1), true);
    assert.deepEqual({ x: agent.x, y: agent.y }, { x: 30, y: 40 });
    assert.ok(logs.some((text) => text.includes('cannot reach')));
    assert.deepEqual(wanderFloors(world, agent), []);
  }
});

test('walking carries leftover frame time across path waypoints', async (t) => {
  t.mock.method(Math, 'random', () => 0.99);
  const room = new Room(await loadRoom('level-1-offices'));
  const random = seededRandom(42);
  let route;
  for (let i = 0; i < 100; i++) {
    const from = room.randomFloorPoint(random);
    const to = room.randomFloorPoint(random);
    const path = room.route(from, to);
    if (path?.length > 1) {
      route = { from, to, path };
      break;
    }
  }
  assert.ok(route, 'the room fixture has a route with multiple waypoints');
  const expected = [route.from, ...route.path].reduce((seconds, point, index, points) =>
    index === 0 ? seconds : seconds + Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) / 28, 0);

  const elapsedAt = (dt) => {
    const agent = new Agent({ scale: 1, behavior: { speed: 1 }, stats: {} }, room, route.from);
    const world = { log() {} };
    const task = walkTo(route.to);
    task.start(agent, world);
    let elapsed = 0;
    for (let frames = 0; frames < 1000; frames++) {
      elapsed += dt;
      if (task.update(agent, world, dt)) return elapsed;
    }
    assert.fail('walking task did not finish');
  };
  for (const dt of [1 / 144, 1 / 60, 1 / 30, 0.1, 0.4]) {
    assert.ok(Math.abs(elapsedAt(dt) - expected) <= dt + 1e-9, `dt=${dt} should only add at most one frame of rounding`);
  }
});

test('door and elevator approaches preserve walking speed across path waypoints', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const room = areaRoom('transport', false);
  const from = { x: 30, y: 40 };
  const target = { x: 110, y: 40 };
  const waypoints = Array.from({ length: 20 }, (_, index) => ({ x: from.x + (index + 1) * 4, y: 40 }));
  t.mock.method(room, 'route', () => waypoints.map((point) => ({ ...point })));
  room.elevator = { front: target };
  const door = { id: 'east', inside: target, outside: { x: 130, y: 40 } };
  for (const [taskOf, speedMul] of [
    [() => exitThroughDoor(door), 1],
    [() => exitThroughDoor(door, 2.2), 2.2],
    [() => rideElevatorOut(), 1],
  ]) {
    for (const dt of [1 / 144, 1 / 60, 0.1, 0.4]) {
      const agent = new Agent(areaStaff, room, from);
      const task = taskOf();
      const world = { log() {} };
      task.start(agent, world);
      let elapsed = 0;
      while (agent.x !== target.x && elapsed < 20) {
        task.update(agent, world, dt);
        elapsed += dt;
      }
      const expected = (target.x - from.x) / agent.movementSpeed(speedMul);
      assert.equal(agent.x, target.x, 'approach reaches the threshold');
      assert.ok(Math.abs(elapsed - expected) <= dt + 1e-9, `dt=${dt}, speed=${speedMul}: ${elapsed} vs ${expected}`);
      assert.equal(agent.alpha, 1, 'approach does not fade or board within the same frame');
      assert.equal(agent.layer, 'room');
    }
  }
});

test('the heavy containment room has one isolated area served only by the south door', async () => {
  const room = new Room(await loadRoom('level-3-heavy-containment-room'));
  const south = room.doors.find((door) => door.id === 'south');
  const east = room.doors.find((door) => door.id === 'east');
  assert.ok(south && east);
  assert.ok(room.isWalkable(south.inside));
  assert.ok(room.isWalkable(east.inside));
  assert.equal(room.canReach(south.inside, east.inside), false);
  assert.deepEqual(room.doors.filter((door) => room.sameFloorArea(south.inside, door.inside)).map((door) => door.id), ['south']);
});

test('every elevator opening is left transparent in its room art', async () => {
  for (const data of await loadFacility()) {
    const elevator = data.nav.exits.find((exit) => exit.kind === 'elevator');
    if (!elevator) continue;
    const { data: pixels, info } = await sharp(path.join(SIM_ASSETS_DIR, 'rooms', data.templateId ?? data.id, 'room.png'))
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { x, y, w, h } = elevator.bounds;
    let opaque = 0;
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        if (pixels[(row * info.width + col) * 4 + 3] !== 0) opaque++;
      }
    }
    assert.equal(opaque, 0, `${data.id}: the elevator painted on nav_map.png should be see-through in room.png`);
  }
});

test('loads the Level 1 office room from its folder', async () => {
  const data = await loadRoom('level-1-offices');
  assert.deepEqual(data.nav.exits.map((exit) => exit.id), ['west', 'east', 'elevator']);

  const room = new Room(data);
  assert.equal(room.spots.length, 5);
  const flippedChair = room.spots.find((spot) => spot.kind === 'chair' && spot.facing === 'left');
  assert.deepEqual([flippedChair.x, flippedChair.y], [431, 157]);
  for (const door of room.doors) assert.ok(room.isWalkable(door.inside), `${door.id} door has a walkable entry point`);
  assert.ok(room.isWalkable(room.elevator.front));
});

test('routes around the elevator column instead of through it', async () => {
  const room = new Room(await loadRoom('level-1-offices'));
  const from = { x: 100, y: 155 };
  const to = { x: 300, y: 155 };
  assert.equal(room.isWalkable({ x: 200, y: 155 }), false);

  const path = room.route(from, to);
  assert.ok(path.length > 1);
  assert.deepEqual(path.at(-1), to);
  let previous = from;
  for (const point of path) {
    for (let t = 0.1; t < 1; t += 0.1) {
      const sample = { x: previous.x + (point.x - previous.x) * t, y: previous.y + (point.y - previous.y) * t };
      assert.ok(room.isWalkable(sample), `path stays on the floor at (${Math.round(sample.x)}, ${Math.round(sample.y)})`);
    }
    previous = point;
  }

  assert.deepEqual(room.route(from, to, true), [to], 'ghosts go straight through');
});
