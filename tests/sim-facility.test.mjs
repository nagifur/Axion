import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FacilityEventDirector } from '../src/lib/sim/events/facilityEvents.ts';
import { Item } from '../src/lib/sim/items/item.ts';
import { findNeedSource } from '../src/lib/sim/actors/needsPlanning.ts';
import { stepTowardRoom } from '../src/lib/sim/facility/routing.ts';
import { exitThroughDoor, leaveFacility, rideElevatorOut } from '../src/lib/sim/facility/transport.ts';
import { AGENT_ACTIVITIES } from '../src/lib/sim/actors/agentActivities.ts';
import { planNext } from '../src/lib/sim/actors/planning.ts';
import { BLACKOUT_BACKUP_SECONDS, BLACKOUT_RESTORE_SECONDS } from '../src/lib/sim/facility/floorPower.ts';
import { characterDataCapacity, unavailableCharacterStats } from '../src/lib/sim/monitoring/characterData.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { checkShafts, linkRooms, loadFacility, loadRoom, orderRooms } from '../src/lib/sim/rooms/roomLoader.ts';
import { cameraGroupsOnLevel } from '../src/lib/sim/rooms/facilityLayout.ts';
import { seededRandom, setRandomSource } from '../src/lib/sim/random.ts';
import { World } from '../src/lib/sim/world.ts';
import { WALK_CYCLES } from '../src/lib/sim/rendering/sprites.ts';

// Minimal room folder contents: only what linking and ordering look at.
function fakeRoom(id, doors, exits = {}) {
  return {
    data: { id, level: 1, links: {}, nav: { exits: doors.map((door) => ({ id: door, kind: 'door' })) } },
    exits: new Map(Object.entries(exits).map(([door, target]) => [door, typeof target === 'string' ? { room: target } : target])),
  };
}

test('links doors both ways and comes out of the opposite door by default', () => {
  const a = fakeRoom('a', ['west', 'east'], { east: 'b' });
  const b = fakeRoom('b', ['west', 'east']);
  linkRooms([a, b]);
  assert.deepEqual(a.data.links, { east: { room: 'b', door: 'west' } });
  assert.deepEqual(b.data.links, { west: { room: 'a', door: 'east' } });
});

test('uses the only door, or the one named explicitly', () => {
  const a = fakeRoom('a', ['east'], { east: 'b' });
  const b = fakeRoom('b', ['east']);
  linkRooms([a, b]);
  assert.deepEqual(a.data.links.east, { room: 'b', door: 'east' });

  const c = fakeRoom('c', ['west-1', 'west-2'], { 'west-2': { room: 'd', door: 'east-1' } });
  const d = fakeRoom('d', ['east-1', 'east-2']);
  linkRooms([c, d]);
  assert.deepEqual(d.data.links['east-1'], { room: 'c', door: 'west-2' });
});

test('explains linking mistakes', () => {
  assert.throws(() => linkRooms([fakeRoom('a', ['west'], { east: 'b' }), fakeRoom('b', ['west'])]), /mentions door "east", but nav_map.png has: west/);
  assert.throws(() => linkRooms([fakeRoom('a', ['east'], { east: 'nowhere' })]), /no such room folder/);
  assert.throws(
    () => linkRooms([fakeRoom('a', ['west-1'], { 'west-1': 'b' }), fakeRoom('b', ['east-1', 'east-2'])]),
    /unclear which of its doors \(east-1, east-2\)/,
  );
  assert.throws(
    () => linkRooms([fakeRoom('a', ['east'], { east: 'b' }), fakeRoom('b', ['west'], { west: 'c' }), fakeRoom('c', ['east'])]),
    /already leads to/,
  );
});

test('orders rooms west to east as they connect', () => {
  const rooms = [fakeRoom('a-middle', ['west', 'east'], { west: 'c-left', east: 'b-right' }), fakeRoom('b-right', ['west']), fakeRoom('c-left', ['east'])];
  linkRooms(rooms);
  assert.deepEqual(orderRooms(rooms.map((room) => room.data)).map((room) => room.id), ['c-left', 'a-middle', 'b-right']);
});

test('lays rooms out on a grid, with north up', () => {
  const rooms = [
    fakeRoom('hall', ['west', 'north', 'south']),
    fakeRoom('attic', ['south'], { south: 'hall' }),
    fakeRoom('cellar', ['north'], { north: 'hall' }),
    fakeRoom('wing', ['east'], { east: 'hall' }),
  ];
  linkRooms(rooms);
  assert.deepEqual(rooms[0].data.links, {
    north: { room: 'attic', door: 'south' },
    south: { room: 'cellar', door: 'north' },
    west: { room: 'wing', door: 'east' },
  });
  const ordered = orderRooms(rooms.map((room) => room.data));
  assert.deepEqual(Object.fromEntries(ordered.map((room) => [room.id, room.map])), {
    attic: { col: 1, row: 0 },
    wing: { col: 0, row: 1 },
    hall: { col: 1, row: 1 },
    cellar: { col: 1, row: 2 },
  });
  assert.deepEqual(ordered.map((room) => room.id), ['attic', 'wing', 'hall', 'cellar']);
});

const facility = async () => (await loadFacility()).map((data) => new Room(data));

async function cameraAssets(t, definitions) {
  const assets = await mkdtemp(path.join(tmpdir(), 'axion-cameras-'));
  t.after(() => rm(assets, { recursive: true, force: true }));
  for (const [id, json] of Object.entries(definitions)) {
    const folder = path.join(assets, 'rooms', id);
    await mkdir(folder, { recursive: true });
    for (const file of ['room.png', 'nav_map.png']) {
      await copyFile(path.join('src/sim_assets/rooms/level-3-heavy-cell', file), path.join(folder, file));
    }
    await writeFile(path.join(folder, 'room.json'), JSON.stringify(json));
  }
  return assets;
}

test('facility camera labels are unique and automatically numbered on every floor', async () => {
  const rooms = await loadFacility();
  assert.equal(new Set(rooms.map((room) => room.camera.toLowerCase())).size, rooms.length);
  for (const level of new Set(rooms.map((room) => room.level))) {
    const onLevel = rooms.filter((room) => room.level === level);
    assert.deepEqual(
      onLevel.map((room) => room.camera).sort(),
      onLevel.map((_, index) => `CAM ${level}-${String(index + 1).padStart(2, '0')}`).sort(),
    );
  }
});

test('camera numbering follows sorted folders and instance order, reserving custom labels first', async (t) => {
  const assets = await cameraAssets(t, {
    'z-custom': { name: 'Custom', level: 1, camera: ' cam 1-01 ' },
    'c-other-floor': { name: 'Other floor', level: 2 },
    'b-template': {
      name: 'Template', level: 1, camera: 'Unused template label', cameraGroup: 'Rooms',
      instances: [
        { id: 'room-z', name: 'First instance' },
        { id: 'room-a', name: 'Custom instance', camera: ' Reception ' },
        { id: 'room-b', name: 'Last instance' },
      ],
    },
    'a-normal': { name: 'Normal', level: 1 },
  });
  const labels = (rooms) => Object.fromEntries(rooms.map((room) => [room.id, room.camera]));
  const expected = {
    'a-normal': 'CAM 1-02',
    'room-z': 'CAM 1-03',
    'room-a': 'Reception',
    'room-b': 'CAM 1-04',
    'c-other-floor': 'CAM 2-01',
    'z-custom': 'cam 1-01',
  };
  assert.deepEqual(labels(await loadFacility(assets)), expected);
  assert.deepEqual(labels(await loadFacility(assets)), expected, 'reloading keeps the same labels');
  assert.equal((await loadRoom('a-normal', assets)).camera, 'CAM 1-01', 'standalone loads number only that room');
  assert.equal((await loadRoom('z-custom', assets)).camera, 'cam 1-01');
});

test('invalid and duplicate custom camera labels give actionable errors', async (t) => {
  const template = {
    name: 'Template', level: 1, cameraGroup: 'Rooms',
    instances: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }],
  };
  const assets = await cameraAssets(t, {
    template,
    custom: { name: 'Custom', level: 2, camera: 'Reception' },
  });
  const write = () => writeFile(path.join(assets, 'rooms/template/room.json'), JSON.stringify(template));
  for (const invalid of ['', ' ', null, 42]) {
    template.camera = invalid;
    await write();
    await assert.rejects(loadFacility(assets), /rooms\/template\/room.json: "camera" needs a non-empty custom label/);
    delete template.camera;
    template.instances[0].camera = invalid;
    await write();
    await assert.rejects(loadFacility(assets), /instance 1: "camera" needs a non-empty custom label/);
    delete template.instances[0].camera;
  }
  template.instances[0].camera = 'Security';
  template.instances[1].camera = ' security ';
  await write();
  await assert.rejects(loadFacility(assets), /duplicate camera label "security" on rooms "first" and "second"/);
  template.instances[1].camera = ' reception ';
  await write();
  await assert.rejects(loadFacility(assets), /duplicate camera label "reception" on rooms "custom" and "second"/);
});

test('instance overrides reject invalid names and floor numbers with source context', async (t) => {
  const template = { name: 'Utility Room', level: 1, instances: [{ id: 'utility' }] };
  const assets = await cameraAssets(t, { template });
  const file = path.join(assets, 'rooms/template/room.json');
  for (const [key, value] of [['name', ' '], ['level', '2'], ['level', 1.5], ['level', null]]) {
    template.instances[0] = { id: 'utility', [key]: value };
    await writeFile(file, JSON.stringify(template));
    await assert.rejects(loadFacility(assets), new RegExp(`rooms/template/room.json: instance 1: "${key}" must be`));
  }
});

const character = (id, behavior = {}) => ({
  id, name: id, href: `/Personnel/${id}`, tint: '#fff', scale: 1, position: 'Test', species: 'Test',
  accessLevel: '5', employeeID: id, traits: [], weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0.4, ghost: false, ...behavior },
});
const roster = Array.from({ length: 14 }, (_, i) => character(`staff-${i}`));
const noon = () => new Date(2026, 0, 1, 12);

function arrivalRoom(id, level, entrance) {
  const exits = entrance === 'door'
    ? [{
      id: 'outside', kind: 'door', side: 'east',
      bounds: { x: 130, y: 20, w: 20, h: 60 }, threshold: { x: 130, y: 50 }, base: { x: 150, y: 50 },
    }]
    : entrance === 'elevator'
      ? [{ id: 'lift', kind: 'elevator', bounds: { x: 10, y: 10, w: 28, h: 60 }, threshold: { x: 24, y: 80 } }]
      : [];
  return new Room({
    id, name: id, level, camera: id, width: 160, height: 100,
    nav: { floor: Array.from({ length: 100 }, () => [0, 160]), exits },
    ...(entrance === 'door' ? { doors: { outside: { clearance: 2, axionEntrance: true } } } : {}),
    props: [], links: {},
  });
}

test('camera groups connect personal rooms, cells and labs to their floor-plan rooms', async () => {
  const rooms = await loadFacility();
  const groups = (level) => cameraGroupsOnLevel(rooms, level).map(({ name, rooms, connections }) => ({
    name, count: rooms.length, connections: connections.map(({ id }) => id),
  }));
  assert.deepEqual(groups(1), [
    { name: 'Personal Rooms', count: 10, connections: ['level-1-dorms'] },
  ]);
  assert.deepEqual(groups(3), [
    { name: 'Heavy Containment Cells', count: 10, connections: ['level-3-heavy-containment-room'] },
    { name: 'Level 3 Labs', count: 5, connections: ['level-3-lab-corridor'] },
  ]);
  assert.deepEqual(groups(0), []);
});

test('camera group connections are deduplicated, floor-local and based on links, not names', () => {
  const room = (id, level, cameraGroup, targets = []) => ({
    ...fakeRoom(id, []).data, level, cameraGroup,
    links: Object.fromEntries(targets.map((target, i) => [i, { room: target, door: 'south' }])),
  });
  const rooms = [
    room('hall', 1, undefined, ['room-1', 'room-2']),
    room('other-hall', 1, undefined),
    room('room-1', 1, 'Private feeds', ['hall', 'other-hall', 'room-2']),
    room('room-2', 1, 'Private feeds', ['hall']),
    room('remote-hall', 2, undefined, ['room-1']),
    room('remote-room', 2, 'Private feeds', ['remote-hall']),
    room('isolated', 1, 'Standalone feeds'),
  ];
  const groups = cameraGroupsOnLevel(rooms, 1);
  assert.deepEqual(groups[0].rooms.map((room) => room.id), ['room-1', 'room-2']);
  assert.deepEqual(groups[0].connections.map((room) => room.id), ['hall', 'other-hall']);
  assert.deepEqual(groups[1].connections, []);
  assert.deepEqual(cameraGroupsOnLevel(rooms, 2)[0].connections.map((room) => room.id), ['remote-hall']);
});

test('loads the rooms in floor-plan order, level by level', async () => {
  const rooms = await facility();
  assert.deepEqual(rooms.map((room) => room.id), [
    'level-0-power-room', 'level-0-main-entrance', 'level-0-lookout',
    'level-1-server-room-a1', 'public-restroom', 'level-1-corridor',
    'level-1-main-entrance', 'level-1-east-corridor', 'level-1-dorms',
    'level-1-pipe-room', 'level-1-power-room', 'level-1-offices', 'level-1-rec-room', 'level-1-office-a1', 'level-1-cafeteria',
    ...Array.from({ length: 10 }, (_, i) => `level-1-personal-room-${String(i + 1).padStart(2, '0')}`),
    'level-2-lobby', 'level-2-power-room',
    'level-3-checkpoint', 'level-3-heavy-containment-room', 'level-3-main-entrance', 'level-3-power-room', 'level-3-lab-corridor',
    ...Array.from({ length: 10 }, (_, i) => `level-3-heavy-cell-${String(i + 1).padStart(2, '0')}`),
    ...Array.from({ length: 5 }, (_, i) => `level-3-lab-${String(i + 1).padStart(2, '0')}`),
    'level-4-trophy-room', 'level-4-gallery', 'level-4-power-room',
    'level-5-side-entry', 'level-5-power-room',
  ]);
  const offices = rooms.find((room) => room.id === 'level-1-offices');
  assert.deepEqual(offices.linkedDoors.map((door) => door.to.room), ['level-1-power-room', 'level-1-rec-room']);
  assert.equal(offices.outerDoors.length, 0);
  const pipe = rooms.find((room) => room.id === 'level-1-pipe-room');
  assert.equal(pipe.linkedDoors.find((door) => door.id === 'west').to.room, 'level-1-dorms');
  assert.equal(pipe.outerDoors.length, 0);
  const entrance = rooms.find((room) => room.id === 'level-1-main-entrance');
  assert.deepEqual(entrance.linkedDoors.find((door) => door.id === 'south').to, { room: 'level-1-office-a1', door: 'north' });
});

test('every desk in the Level 1 office can be reached from its door without walking through another desk', async () => {
  const office = (await facility()).find((room) => room.id === 'level-1-office-a1');
  const [door] = office.linkedDoors;
  const desks = office.props.filter((prop) => prop.type === 'work_desk');
  assert.ok(desks.length > 0);
  for (const desk of desks) {
    const stand = desk.standPoint(office);
    assert.ok(stand && office.canReach(door.inside, stand), `desk at ${desk.x},${desk.y}`);
    assert.ok(desk.blockedAreas.length, 'desks stand clear of the walls, so they block the floor');
  }
});

test('character data follows actual server damage, repairs, and the server room power branch', async () => {
  const rooms = await facility();
  const world = new World({ rooms, roster: [], now: noon });
  const serverRoom = world.room('level-1-server-room-a1');
  const racks = serverRoom.props.filter((prop) => prop.type === 'server_rack');
  const capacity = () => characterDataCapacity(world.rooms);
  const missing = (id = 'record-a') => unavailableCharacterStats(id, capacity()) ?? new Set();

  assert.deepEqual(capacity(), { online: 8, total: 8 });
  assert.equal(missing().size, 0);
  for (const rack of racks.slice(0, 4)) assert.equal(rack.break(), true);
  assert.deepEqual(capacity(), { online: 4, total: 8 });
  const half = missing();
  assert.equal(half.size, 3);
  assert.deepEqual(missing(), half, 'the same record retains the same missing fields');
  const patterns = new Set(Array.from({ length: 12 }, (_, i) => [...missing(`record-${i}`)].sort().join(',')));
  assert.ok(patterns.size > 1, 'different records can lose different fields');

  assert.equal(racks[4].break(), true);
  assert.equal(missing().size, 4);
  assert.ok([...half].every((stat) => missing().has(stat)), 'more damage cannot reveal a missing field');
  assert.equal(racks[4].repair(), true);
  assert.deepEqual(missing(), half, 'repair reverses the last step');

  const { power } = world.level(serverRoom.level);
  const transformer = world.rooms.flatMap((room) => room.props)
    .find((prop) => prop.kind.gridRole === 'transformer' && power.suppliesRoom(prop, serverRoom));
  assert.equal(transformer.break(), true);
  assert.equal(serverRoom.power, 'off');
  assert.deepEqual(capacity(), { online: 0, total: 8 });
  assert.equal(missing().size, 6);
  world.time += BLACKOUT_BACKUP_SECONDS;
  power.update();
  assert.equal(serverRoom.power, 'backup');
  assert.equal(missing().size, 6, 'emergency lights do not supply the data racks');

  assert.equal(transformer.repair(), true);
  world.time += BLACKOUT_RESTORE_SECONDS;
  assert.deepEqual(missing(), half, 'mains recovery does not repair the broken racks');
  for (const rack of racks.slice(0, 4)) assert.equal(rack.repair(), true);
  assert.equal(missing().size, 0);
  serverRoom.setProps(serverRoom.props.filter((prop) => !racks.includes(prop)));
  assert.deepEqual(capacity(), { online: 0, total: 0 });
  assert.equal(missing().size, 0, 'layouts without racks still show stats');
});

test('Power Room instances use the same source but have independent links and normal floor-plan feeds', async () => {
  const rooms = await loadFacility();
  const powerRooms = rooms.filter(({ templateId }) => templateId === 'power-room');
  assert.deepEqual(powerRooms.map(({ id }) => id), Array.from({ length: 6 }, (_, level) => `level-${level}-power-room`));
  const [, first, second] = powerRooms;
  const lobby = rooms.find(({ id }) => id === 'level-2-lobby');
  for (const [level, room] of powerRooms.entries()) {
    assert.equal(room.name, 'Power Room');
    assert.equal(room.level, level);
    assert.match(room.camera, new RegExp(`^CAM ${level}-`));
    assert.equal(room.cameraGroup, undefined);
    assert.ok(room.map, `${room.id} is on the floor plan`);
  }
  assert.deepEqual(second.map, { col: lobby.map.col + 1, row: lobby.map.row });
  assert.deepEqual(lobby.links.east, { room: second.id, door: 'west' });
  assert.deepEqual(second.links, { west: { room: lobby.id, door: 'east' } });
  assert.deepEqual(first.links.west, { room: 'level-1-pipe-room', door: 'east' });
  assert.equal(first.doors.west.clearance, 1);
  assert.equal(second.doors.west.clearance, 2, 'each placement inherits clearance only from its own neighbor');
});

test('finds the way out from rooms without an exit', async () => {
  const rooms = await facility();
  const world = new World({ roster, rooms, now: noon });
  const [power, offices, rec] = ['level-1-power-room', 'level-1-offices', 'level-1-rec-room'].map((id) => world.room(id));
  assert.equal(world.doorTowardExit(rec).to.room, offices.id, 'rec room leads to the elevator in the offices');
  assert.equal(world.doorTowardExit(offices), null, 'offices has the elevator');
  assert.equal(world.doorTowardExit(offices, true).to.room, power.id, 'without the elevator, run toward the Power Room');
});

test('staff rooms have walkable routes from the main entrance or a designated separate entrance', async () => {
  const rooms = await facility();
  const world = new World({ roster: [], rooms, now: noon });
  const main = world.room('level-0-main-entrance');
  const staff = character('facility-route-check');
  const entrance = main?.outerDoors.find((door) => world.canUsePassage(staff, door));
  assert.ok(entrance, 'the main entrance has a usable exterior door');
  assert.ok(main.isWalkable(entrance.inside), 'staff can stand inside the main entrance door');
  const agent = world.spawn(staff, main, entrance.inside);

  for (const room of rooms) {
    // Dedicated tests cover cell connections and owner-only dorm access.
    if (room.cell || room.personal) continue;
    const points = room.doors.filter((door) => !door.cell).map((door) => [door.id, door.inside]);
    if (room.elevator) points.push(['elevator', room.elevator.front]);
    assert.ok(points.length, `${room.id}: expected a staff door or elevator`);
    for (const [id, point] of points) {
      // The isolated Heavy Containment platform is served from off camera by its south door.
      if (room.id === 'level-3-heavy-containment-room' && id === 'south') {
        assert.ok(room.outerDoors.some((door) => door.id === id && world.canUsePassage(staff, door)),
          `${room.id}/${id}: expected a usable separate exterior entrance`);
        assert.ok(room.isWalkable(point), `${room.id}/${id}: exterior entrance must reach walkable floor`);
        continue;
      }
      const reachable = (room === main && room.canReach(agent, point)) || stepTowardRoom(world, agent, room, point);
      assert.ok(reachable, `${room.id}/${id}: no walkable route from ${main.id} for clearance ${staff.accessLevel}`);
    }
  }
});

test('people walk between rooms and come and go across multiple seeds', async () => {
  for (const seed of [0xc0ffee, 42, 314159]) {
    setRandomSource(seededRandom(seed));
    try {
      const rooms = await facility();
      const world = new World({ roster, rooms, now: noon });
      world.populate();
      const initialAgents = new Set(world.everyone());
      const visited = new Map();
      for (let t = 0; t < 900; t += 0.1) {
        world.update(0.1);
        const agents = world.everyone();
        assert.equal(new Set(agents).size, agents.length, 'an agent appears in more than one place');
        for (const agent of agents) {
          if (!visited.has(agent)) visited.set(agent, new Set());
          visited.get(agent).add(agent.room.id);
          if (agent.room.personal) {
            assert.notEqual(agent.room.ownerId, null, `nobody enters unassigned ${agent.room.id}`);
          }
          assert.ok(Number.isFinite(agent.x) && Number.isFinite(agent.y), `${agent.character.name} has a valid position`);
        }
      }
      const movers = [...visited.values()].filter((roomIds) => roomIds.size > 1).length;
      assert.ok(movers > 0, `seed ${seed}: someone moved to another room`);
      assert.ok([...visited.keys()].some((agent) => !initialAgents.has(agent)), `seed ${seed}: someone arrived after population`);
      assert.ok([...visited.keys()].some((agent) => agent.removed), `seed ${seed}: someone left the facility`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Facility scenario failed with seed ${seed}: ${detail}`, { cause: error });
    } finally {
      setRandomSource(null);
    }
  }
});

test('real facility population stays within personnel clearance', async (t) => {
  const rooms = await facility();
  const staff = Array.from({ length: 14 }, (_, i) => ({ ...character(`limited-${i}`), accessLevel: '3' }));
  const world = new World({ roster: staff, rooms, now: noon });
  t.mock.method(Math, 'random', () => 0.99);
  world.populate();
  assert.ok(world.presentCount() > 0);
  assert.ok(world.agents.filter((agent) => !agent.security).every((agent) => agent.room.level <= 3));
});

test('controlled arrivals respect clearance and only use designated doors', () => {
  const limited = { ...character('limited'), accessLevel: '3' };
  const eligible = arrivalRoom('eligible-door', 2, 'door');
  const restricted = arrivalRoom('restricted-lift', 4, 'elevator');
  const world = new World({ roster: [], rooms: [restricted, eligible], now: noon });
  const doorArrival = world.arrive(limited);
  assert.equal(doorArrival.room, eligible, 'restricted-floor entrances are excluded before selection');
  assert.equal(doorArrival.alpha, 0, 'door arrivals fade in');

  const lift = arrivalRoom('lift-only', 2, 'elevator');
  const liftWorld = new World({ roster: [], rooms: [lift], now: noon });
  assert.equal(liftWorld.arrive(limited), undefined, 'an ordinary elevator is not a facility entrance');

  const impostorRoom = arrivalRoom('restricted-impostor', 5, 'door');
  const impostorWorld = new World({ roster: [], rooms: [impostorRoom], now: noon });
  const impostorArrival = impostorWorld.arrive(limited, {
    id: 'fake', name: 'Fake', nickname: '', href: '', weight: 1,
  });
  assert.equal(impostorArrival.room, impostorRoom, 'impostors ignore their disguise clearance');
});

test('a ghost enters through the designated door and may phase normally after entry', (t) => {
  const staff = character('employee');
  const ghost = character('ghost', { ghost: true });
  const room = arrivalRoom('door-only', 2, 'door');
  const world = new World({ roster: [], rooms: [room], now: noon });
  const arriveByDoor = t.mock.method(world, 'arriveByDoor');
  const arriveThroughWall = t.mock.method(world, 'arriveThroughWall');
  const door = room.outerDoors.find(({ id }) => id === 'outside');
  assert.ok(door && world.canUsePassage(staff, door) && world.canUsePassage(ghost, door));

  const employee = world.arrive(staff);
  assert.equal(employee, arriveByDoor.mock.calls[0]?.result);
  assert.deepEqual(arriveByDoor.mock.calls[0].arguments.slice(0, 3), [staff, room, door]);
  assert.equal(arriveThroughWall.mock.callCount(), 0);

  const arrival = world.arrive(ghost);
  assert.equal(arriveByDoor.mock.callCount(), 2, 'ghosts use the designated door to enter');
  assert.equal(arriveThroughWall.mock.callCount(), 0);
  assert.equal(arrival, arriveByDoor.mock.calls[1].result);
  assert.equal(arrival.room, room);
  assert.equal(arrival.alpha, 0);
});

test('ordinary employees wait when no designated entrance is available', (t) => {
  const staff = { ...character('limited'), accessLevel: '3' };
  const eligible = arrivalRoom('no-entrance', 2);
  const restricted = arrivalRoom('restricted-no-entrance', 4);
  const world = new World({ roster: [], rooms: [restricted, eligible], now: noon });
  assert.equal(world.arrive(staff), undefined);
  assert.equal(world.agents.length, 0);
});

test('reports when no room is within clearance instead of spawning on a restricted floor', async () => {
  const rooms = (await facility()).filter((room) => room.level > 3);
  const staff = { ...character('limited'), accessLevel: '3' };
  const world = new World({ roster: [staff], rooms, now: noon });
  const warnings = [];
  world.hooks.log = (text, tone) => warnings.push({ text, tone });
  world.populate();
  assert.equal(world.arrive(staff), undefined);
  assert.equal(world.presentCount(), 0);
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every(({ text, tone }) => tone === 'warn' && text.includes('clearance')));
});

test('voluntary door and elevator plans respect clearance, but impostors do not', async (t) => {
  const rooms = await facility();
  const activities = [...AGENT_ACTIVITIES];
  t.after(() => AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...activities));
  const offices = rooms.find((room) => room.id === 'level-1-offices');
  const gallery = rooms.find((room) => room.id === 'level-4-gallery');
  const { side, inside, outside } = offices.linkedDoors[0];
  offices.doors.push({ side, inside, outside, id: 'restricted', to: { room: gallery.id, door: 'north' } });
  const world = new World({ roster: [], rooms, now: noon });
  const agent = world.spawn({ ...character('limited'), accessLevel: '3' }, offices, offices.elevator.front);
  world.time = agent.arrivedAt = 30;
  t.mock.method(offices, 'route', () => []);
  const destinations = [];
  t.mock.method(world.elevatorFor(offices), 'request', (_type, _agent, options) => {
    destinations.push(options.destination.level);
    return { board: false };
  });
  const random = t.mock.method(Math, 'random', () => 0);
  const choose = (actor, activityId, roll) => {
    AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...activities.filter(({ id }) => id === activityId));
    random.mock.mockImplementation(() => roll);
    return planNext(actor, world)[0];
  };
  for (const choice of [0, 0.5, 0.99]) {
    const elevator = choose(agent, 'wander-floor', choice);
    assert.equal(elevator.activity, 'Heading to the elevator');
    elevator.start(agent, world);
    elevator.update(agent, world, 0.1);

    const door = choose(agent, 'wander-room', choice);
    const allowed = offices.linkedDoors.filter((door) => world.room(door.to.room).level <= 3);
    assert.ok(allowed.some((exit) => door.activity === `Heading to the ${world.room(exit.to.room).name}`), door.activity);
  }
  assert.ok(destinations.every((level) => level <= 3));
  assert.ok(destinations.includes(3), 'own-clearance floor is available');
  assert.ok(destinations.some((level) => level < 3), 'lower floors are available');

  const impostor = world.spawn(agent.character, offices, agent, { id: 'fake', name: 'Fake', nickname: '', href: '', weight: 1 });
  impostor.arrivedAt = 30;
  impostor.enteredRoomAt = 0;
  const elevator = choose(impostor, 'wander-floor', 0.99);
  elevator.start(impostor, world);
  elevator.update(impostor, world, 0.1);
  assert.equal(destinations.at(-1), 5);
  assert.equal(choose(impostor, 'wander-room', 0.99).activity, `Heading to the ${gallery.name}`);
});

test('departure routes require door access but not a matching profile floor preference', async () => {
  const rooms = await facility();
  const world = new World({ roster: [], rooms, now: noon });
  const trophy = world.room('level-4-trophy-room');
  const gallery = world.room('level-4-gallery');
  const agent = world.spawn({ ...character('limited'), accessLevel: '3' }, trophy, trophy.randomFloorPoint());
  assert.equal(leaveFacility(agent, world, true)[0].activity, 'Waiting for an exit');
  agent.receiveStoredItem(Item.create('card_level4'));
  assert.equal(leaveFacility(agent, world, true)[0].activity, `Heading to the ${gallery.name}`);
  assert.equal(agent.leaving, true);
});

test('an unmasked impostor escapes through another room if needed', async () => {
  const rooms = await facility();
  const world = new World({ roster, rooms, now: noon });
  world.populate();
  const director = new FacilityEventDirector([{ id: 'm-779', name: 'M-779', nickname: 'Carny', href: '/Entities/m-779', weight: 1 }]);
  assert.ok(director.triggerImpostor(world));
  const impostor = world.agents.find((agent) => agent.impostor);
  for (let t = 0; t < 3 && impostor.alpha < 1; t += 0.1) world.update(0.1);

  assert.equal(world.interact(impostor), 'revealed');
  for (let t = 0; t < 120 && !impostor.removed; t += 0.1) world.update(0.1);
  assert.ok(impostor.removed, 'the impostor got away');
});

test('an elevator shaft stops at most once per level', () => {
  const stop = (id, level, shaft) => ({ id, level, elevator: { shaft, big: false } });
  assert.doesNotThrow(() => checkShafts([stop('a', 1, 'main'), stop('b', 2, 'main'), stop('c', 1, 'service')]));
  assert.throws(() => checkShafts([stop('a', 1, 'main'), stop('b', 1, 'main')]), /shaft "main" already stops on level 1 in a/);
});

test('the main elevator stops on every level', async () => {
  const rooms = await facility();
  const world = new World({ roster, rooms, now: noon });
  const offices = world.room('level-1-offices');
  const lobby = world.room('level-2-lobby');
  const stops = ['level-0-lookout', 'level-2-lobby', 'level-3-checkpoint', 'level-4-gallery', 'level-5-side-entry'];
  assert.deepEqual(world.elevatorStops(offices).map((room) => room.id), stops);
  assert.ok(world.elevatorStops(lobby).some((room) => room === offices));
  assert.deepEqual(world.elevatorStops(world.room('level-1-rec-room')), []);
});

test('riding the elevator down to level 2', async () => {
  const rooms = await facility();
  // A roster of one, so nobody else arrives by elevator and changes its lights.
  const world = new World({ roster: roster.slice(0, 1), rooms, now: noon });
  const offices = world.room('level-1-offices');
  const lobby = world.room('level-2-lobby');
  const log = [];
  world.hooks.log = (text) => log.push(text);

  const agent = world.spawn(roster[0], offices, offices.randomFloorPoint());
  const removed = [];
  world.hooks.removed = (actor) => removed.push(actor);
  agent.setPlan(world, [rideElevatorOut(lobby)]);
  const lights = { offices: new Set(), lobby: new Set() };
  let rode = false;
  for (let t = 0; t < 60 && !(agent.room === lobby && agent.layer === 'room' && !world.isRiding(agent)); t += 0.1) {
    world.update(0.1);
    lights.offices.add(world.elevatorFor(offices).light);
    lights.lobby.add(world.elevatorFor(lobby).light);
    if (world.isRiding(agent)) {
      rode = true;
      assert.ok(world.isPresent(agent.character.id), 'riders still count as present');
      assert.ok(!world.agentsIn(offices).includes(agent) && !world.agentsIn(lobby).includes(agent), 'riders are on no camera');
    }
  }

  assert.ok(rode, 'the agent spent time inside the moving car');
  assert.equal(agent.room, lobby);
  assert.equal(agent.layer, 'room');
  assert.deepEqual(world.agentsIn(lobby), [agent]);
  assert.deepEqual(removed, [], 'changing camera membership is not a departure from the facility');
  assert.ok(lights.offices.has('down') && !lights.offices.has('up'), 'level 2 is down from level 1');
  assert.ok(lights.lobby.has('down'), 'the car arrives at level 2 going down');
  assert.ok(log.some((line) => line.includes('from Level 1 to Level 2')));
});

test('walking through the gallery north door into the trophy room and back', async () => {
  const rooms = await facility();
  const world = new World({ roster: roster.slice(0, 1), rooms, now: noon });
  const gallery = world.room('level-4-gallery');
  const trophy = world.room('level-4-trophy-room');
  const north = gallery.doors.find((door) => door.id === 'north');
  const south = trophy.doors.find((door) => door.id === 'south');
  assert.deepEqual(north.to, { room: trophy.id, door: 'south' });
  assert.ok(north.outside.y < north.inside.y, 'the north door is walked into, away from the camera');
  assert.ok(south.outside.y > trophy.height, 'the south door is walked out of the picture');

  const approach = { x: north.inside.x, y: north.inside.y + 32 };
  assert.ok(gallery.isWalkable(approach), 'the starting point is on the gallery floor');
  const agent = world.spawn(roster[0], gallery, approach);
  agent.setPlan(world, [exitThroughDoor(north)]);
  const poses = new Set();
  for (let t = 0; t < 40 && agent.room !== trophy; t += 0.1) {
    world.update(0.1);
    if (agent.alpha < 1 && agent.room === gallery) poses.add(agent.frame.name);
  }
  assert.equal(agent.room.id, trophy.id);
  assert.ok(poses.size > 1, 'animates while stepping through');
  assert.ok([...poses].every((pose) => WALK_CYCLES.back.includes(pose)), 'walks away from the camera while stepping through');

  for (let t = 0; t < 5 && agent.alpha < 1; t += 0.1) world.update(0.1);
  assert.equal(agent.alpha, 1);
  assert.ok(trophy.isWalkable(agent), 'came in through the south edge onto the floor');

  agent.setPlan(world, [exitThroughDoor(south)]);
  for (let t = 0; t < 40 && agent.room !== gallery; t += 0.1) world.update(0.1);
  assert.equal(agent.room.id, gallery.id, 'and back through the same doors');
});

test('every elevator guard is cleared to reach food and drink from their post', async () => {
  const world = new World({ roster: [], rooms: await facility(), now: noon });
  world.populate();
  const guards = world.agents.filter((agent) => agent.security);
  assert.ok(guards.some((guard) => guard.room.level === 0), 'covers posts below the cafeteria');
  for (const guard of guards) {
    for (const need of ['hunger', 'thirst']) {
      assert.ok(findNeedSource(guard, world, need), `${guard.security.post.id} guard can reach ${need} provisions`);
    }
  }
});
