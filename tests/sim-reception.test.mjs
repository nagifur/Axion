import assert from 'node:assert/strict';
import sharp from 'sharp';
import test, { beforeEach } from 'node:test';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadFacility, loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { staffedFacing, staffedPosition } from '../src/lib/sim/props/staffedInteractions.ts';
import { hasPropLook, propCellOccupancy, propFrame } from '../src/lib/sim/rendering/sprites.ts';
import { World } from '../src/lib/sim/world.ts';
import { dropTarget, placeActor } from '../src/lib/sim/monitoring/agentDrag.ts';
import { PropEditor } from '../src/lib/sim/editor/propEditor.ts';
import { FacilityEventDirector } from '../src/lib/sim/events/facilityEvents.ts';
import { planNeeds } from '../src/lib/sim/actors/needsPlanning.ts';
import { syncNeedStatus } from '../src/lib/sim/actors/needs.ts';
import { planRepair } from '../src/lib/sim/facility/repairs.ts';
import { postPoint } from '../src/lib/sim/facility/security.ts';
import { Item } from '../src/lib/sim/items/item.ts';
import { toSimCreature } from '../src/lib/sim/actors/roster.ts';

beforeEach((t) => t.mock.method(Math, 'random', () => 0.5));
const entranceData = await loadRoom('level-0-main-entrance');
const room = () => new Room(structuredClone(entranceData));
const employee = (id, name = id, position = 'Researcher') => ({
  id, name, position, species: 'Human', scale: 1, accessLevel: '3', employeeID: `ID-${id}`,
  traits: [], weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
  stats: { hp: 100, stamina: 100, magic: 0, hunger: 100, thirst: 100, satisfaction: 50 },
});
const day = () => new Date(2026, 0, 1, 12);
const terminal = (room) => room.props.find(({ type }) => type === 'reception_pc');
const tickFor = (world, seconds) => {
  for (let i = 0; i < seconds * 10; i++) world.update(0.1);
};
function tickUntil(world, condition, seconds = 60) {
  for (let i = 0; i < seconds * 10 && !condition(); i++) world.update(0.1);
  assert.ok(condition(), 'simulation did not reach the expected state');
}

test('the south entrance is the sole configured facility arrival and uses its doorway', () => {
  const lobby = room();
  const entrances = lobby.outerDoors.filter((door) => door.axionEntrance);
  assert.deepEqual(entrances.map((door) => door.id), ['south']);

  const world = new World({ rooms: [lobby], roster: [], now: day });
  const arriving = world.arrive(employee('new-hire'));
  assert.ok(arriving);
  assert.deepEqual({ x: arriving.x, y: arriving.y }, entrances[0].outside);
  assert.equal(arriving.alpha, 0);
  assert.equal(arriving.receptionCheckIn, 'pending');

  const noEntrance = new Room({
    ...entranceData,
    doors: { ...entranceData.doors, south: { clearance: 0 } },
  });
  const postponed = new World({ rooms: [noEntrance], roster: [], now: day });
  assert.equal(postponed.arrive(employee('late-hire')), undefined);
  assert.equal(postponed.agents.length, 0);
  assert.ok(postponed.spawn(employee('setup'), noEntrance, { x: 250, y: 450 }),
    'low-level setup and initial population spawning stay independent from arrivals');
});

test('configured operator and customer points are reachable on opposite sides of the painted counter', () => {
  const lobby = room();
  const pc = lobby.props.find((prop) => prop.type === 'reception_pc');
  assert.ok(pc);
  const operator = staffedPosition(pc, lobby, 'operator');
  const customer = staffedPosition(pc, lobby, 'customer');
  const doorway = lobby.doors.find((door) => door.id === 'south');
  assert.ok(operator && customer);
  assert.ok(lobby.isWalkable(operator) && lobby.canReach(doorway.inside, operator));
  assert.ok(lobby.isWalkable(customer) && lobby.canReach(doorway.inside, customer));
  assert.ok(operator.y < 360, 'operator feet remain behind the counter');
  assert.ok(customer.y > 437, 'customer feet remain in front of the counter');
  assert.notDeepEqual(operator, customer);
  assert.equal(staffedFacing(pc, 'operator'), 'front');
  assert.equal(staffedFacing(pc, 'customer'), 'back');

  const mirrored = new (pc.constructor)({ ...pc.toData(), flip: true });
  lobby.props.push(mirrored);
  assert.equal(staffedFacing(mirrored, 'operator'), 'front');
  assert.ok(staffedPosition(mirrored, lobby, 'operator'));
  assert.ok(staffedPosition(mirrored, lobby, 'customer'));
});

test('mirroring a staffed prop swaps its left and right positions without turning them upside down', () => {
  const position = { side: 'left', position: 0.25, gap: 6, offset: { x: 3, y: 2 }, facing: 'right' };
  const prop = { type: 'desk', bounds: { x: 100, y: 200, w: 40, h: 80 }, kind: { staffedUse: { positions: { operator: position } } } };
  const openFloor = { props: [prop], nearbyWalkable: (point) => point };
  assert.deepEqual(staffedPosition(prop, openFloor, 'operator'), { x: 97, y: 222 });
  prop.flip = true;
  assert.deepEqual(staffedPosition(prop, openFloor, 'operator'), { x: 143, y: 222 });
});

test('arrivals queue FIFO, visibly check in, and resume after an interruption', () => {
  const lobby = room();
  const world = new World({ rooms: [lobby], roster: [], now: day });
  const log = [];
  world.hooks.log = (message) => log.push(message);
  world.reception.initialize();
  const [first, second, third] = [
    world.arrive(employee('first', 'Alex Finch')),
    world.arrive(employee('second', 'Nagi')),
    world.arrive(employee('third', 'Cleo')),
  ];
  assert.ok(first && second && third);
  const receptionist = world.agents.find((agent) => agent.receptionist);
  const pc = lobby.props.find((prop) => prop.type === 'reception_pc');
  assert.equal(receptionist.character.position, 'Receptionist');
  assert.match(receptionist.character.employeeID, /^NPC-/);
  assert.equal(world.presentCount(), 3, 'reception staff do not count toward employee targets');
  assert.equal(world.reception.checkInStatus(receptionist), 'Receptionist · reception pc');
  assert.equal(world.reception.checkInStatus(first), 'Awaiting reception check-in');

  for (let i = 0; i < 1000 && ![...world.reception.desks.values()].some((desk) => desk.active); i++) world.update(0.1);
  assert.equal(pc.look, 'occupied', 'the terminal animates while a customer is processed');
  const interruptedCustomer = [...world.reception.desks.values()][0].active;
  assert.equal(interruptedCustomer.receptionCheckIn, 'pending');
  assert.equal(interruptedCustomer.activity, 'Checking in at reception');
  pc.setOn(false);
  for (let i = 0; i < 120; i++) world.update(0.1);
  assert.equal(interruptedCustomer.receptionCheckIn, 'pending', 'an interrupted check-in does not grant access');
  const queued = [first, second, third].map(({ x, y }) => `${Math.round(x)},${Math.round(y)}`);
  assert.equal(new Set(queued).size, queued.length, 'waiting customers use distinct queue points');
  pc.setOn(true);

  for (let i = 0; i < 5000 && [first, second, third].some((agent) => agent.receptionCheckIn !== 'checked-in'); i++) {
    world.update(0.1);
  }
  assert.deepEqual([first, second, third].map((agent) => agent.receptionCheckIn), ['checked-in', 'checked-in', 'checked-in']);
  const completed = log.filter((message) => message.includes('checked in')).map((message) => message.split(' checked in ')[1].replace('.', ''));
  assert.deepEqual(completed, ['Alex Finch', 'Nagi', 'Cleo']);
  assert.ok(log.some((message) => message.includes('Reception terminal is offline')));
  assert.ok(log.some((message) => message.includes('Reception services have resumed')));
});

test('reception terminals participate in power, breakage, and automatic sprite states', async () => {
  const lobby = room();
  const pc = lobby.props.find((prop) => prop.type === 'reception_pc');
  assert.equal(pc.electric, true);
  assert.equal(pc.switchable, true);
  assert.equal(pc.breakable, true);
  assert.equal(pc.operating, true);
  pc.setOn(false);
  assert.equal(pc.operating, false);
  assert.equal(pc.look, 'off');
  pc.setOn(true);
  pc.break();
  assert.equal(pc.operating, false);
  assert.equal(pc.look, 'broken');
  const { data, info } = await sharp('src/sim_assets/props/reception_pc.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = { ...info, propCells: propCellOccupancy(info, data) };
  for (const look of ['off', 'broken', 'occupied']) assert.ok(hasPropLook('reception_pc', look, image));
  assert.equal(propFrame('reception_pc', image, 0, 'off').y, 96);
  assert.equal(propFrame('reception_pc', image, 0, 'broken').y, 192);
  assert.equal(propFrame('reception_pc', image, 0, 'occupied').y, 288);
});

test('a dead receptionist is replaced through the designated entrance without check-in', () => {
  const lobby = room();
  const world = new World({ rooms: [lobby], roster: [], now: day });
  const log = [];
  world.hooks.log = (message) => log.push(message);
  world.reception.initialize();
  const original = world.agents.find((agent) => agent.receptionist);
  original.statuses.apply('dead');
  for (let i = 0; i < 200 && !world.agents.some((agent) => agent.receptionist && agent !== original); i++) world.update(0.1);
  const replacement = world.agents.find((agent) => agent.receptionist && agent !== original);
  assert.ok(replacement);
  assert.notEqual(replacement.character.employeeID, original.character.employeeID);
  assert.equal(replacement.receptionCheckIn, 'checked-in');
  assert.equal(world.presentCount(), 0, 'a dead former receptionist never counts toward population');
  assert.equal(new FacilityEventDirector([{ id: 'impostor' }]).triggerImpostor(world), false,
    'a corpse whose reception duty was cleared is not a disguise');
  assert.ok(log.some((message) => message.includes(`${replacement.character.name} entered the facility through the Main Entrance south entrance`)));
  assert.ok(!log.some((message) => message.includes(`${replacement.character.name} joined the reception queue`)));
});

for (const interruption of ['unreachable floor', 'being held', 'napping']) {
  test(`the queue bypasses a customer interrupted by ${interruption} and serves them on return`, () => {
    const lobby = room();
    const isolated = new Room({
      id: 'isolated', name: 'Isolated', camera: 'isolated', level: 0, width: 120, height: 120,
      nav: { floor: Array.from({ length: 120 }, () => [0, 120]), exits: [] }, props: [], links: {},
    });
    const world = new World({ rooms: [lobby, isolated], roster: [], now: day });
    const first = world.arrive(employee('first'));
    const second = world.arrive(employee('second'));
    const third = world.arrive(employee('third'));
    tickUntil(world, () => first.activity === 'Checking in at reception');
    const position = { x: first.x, y: first.y };
    if (interruption === 'unreachable floor') {
      first.setPlan(world, []);
      Object.assign(first, { room: isolated, x: 60, y: 60 });
    } else if (interruption === 'being held') {
      first.held = true;
    } else {
      assert.ok(first.statuses.apply('napping'));
    }
    tickUntil(world, () => second.activity === 'Checking in at reception');
    assert.equal(first.receptionCheckIn, 'pending');
    if (interruption === 'napping') assert.equal(first.statuses.has('napping'), true);
    first.held = false;
    first.statuses.wake();
    Object.assign(first, { room: lobby, ...position });
    first.setPlan(world, []);
    tickUntil(world, () => first.receptionCheckIn === 'checked-in');
    assert.equal(second.receptionCheckIn, 'checked-in', 'returning does not displace the customer already being served');
    assert.equal(third.receptionCheckIn, 'pending', 'returning customers keep priority over later arrivals');
  });
}

test('pending customers cannot be dragged to another room or use an office chair', async () => {
  const lobby = room();
  const office = new Room(await loadRoom('level-1-offices'));
  const world = new World({ rooms: [lobby, office], roster: [], now: day });
  const customer = world.arrive(employee('customer'));
  tickUntil(world, () => customer.draggable);
  const seat = office.spots[0];
  assert.match(dropTarget(world, customer, seat, null, seat.prop, office).label, /check-in first/);
  assert.match(dropTarget(world, customer, { x: 200, y: 180 }, null, null, office).label, /check-in first/);
  assert.equal(placeActor(world, customer, { kind: 'seat', room: office, point: seat, label: 'Stale chair target' }), false);
  assert.ok(customer.room === lobby);
  assert.equal(customer.spot, undefined);
});

test('pending customers defer ordinary thirst but still seek water when depleted', () => {
  const lobby = room();
  const world = new World({ rooms: [lobby], roster: [], now: day });
  const customer = world.spawn(employee('thirsty'), lobby, staffedPosition(terminal(lobby), lobby, 'customer'));
  const can = Item.create('can');
  Object.assign(can, { x: customer.x - can.w / 2, y: customer.y - can.h });
  lobby.items.push(can);
  customer.pickUpItem(can);
  world.reception.requireCheckIn(customer);
  customer.stats.thirst.current = 20;
  syncNeedStatus(customer, 'thirst');
  assert.equal(planNeeds(customer, world), undefined);
  customer.stats.thirst.current = 0;
  syncNeedStatus(customer, 'thirst');
  assert.ok(planNeeds(customer, world)?.some((task) => task.needs), 'dehydration must still trigger provisioning');
});

test('a waiting customer switches to a reachable desk when their operator cannot act', () => {
  const lobby = room();
  const otherData = structuredClone(entranceData);
  otherData.id = 'alternate-reception';
  otherData.doors.south.axionEntrance = false;
  const alternate = new Room(otherData);
  for (const [from, to] of [[lobby, alternate], [alternate, lobby]]) {
    const point = staffedPosition(terminal(from), from, 'customer');
    const inside = from.nearestWalkable({ x: point.x - 45, y: point.y }, point);
    from.doors.push({ id: 'reception-link', side: 'west', inside, outside: inside,
      to: { room: to.id, door: 'reception-link' } });
  }
  const world = new World({ rooms: [lobby, alternate], roster: [], now: day });
  const log = [];
  world.hooks.log = (text) => log.push(text);
  const customer = world.arrive(employee('customer'));
  const operator = world.agents.find((agent) => agent.receptionist?.room === lobby);
  const otherOperator = world.agents.find((agent) => agent.receptionist?.room === alternate);
  tickUntil(world, () => customer.activity === 'Checking in at reception');
  operator.held = true;
  tickUntil(world, () => customer.receptionCheckIn === 'checked-in');
  assert.ok(customer.room === alternate);
  assert.ok(log.includes(`${otherOperator.character.name} checked in ${customer.character.name}.`));
});

test('editor reset reassigns the same operator; deleting reception sends them out', () => {
  const lobby = room();
  const world = new World({ rooms: [lobby], roster: [], now: day });
  const editor = new PropEditor({}, lobby, () => {});
  world.reception.initialize();
  const [operator] = world.agents;
  const original = terminal(lobby);
  tickUntil(world, () => operator.needsExertion === 'working');
  editor.reset();
  assert.ok(terminal(lobby) !== original);
  assert.ok(operator.receptionist?.prop === terminal(lobby));
  tickFor(world, 12);
  assert.deepEqual(world.everyone().map((agent) => agent.uid), [operator.uid]);
  lobby.setProps(lobby.props.filter((prop) => prop !== terminal(lobby)));
  assert.equal(operator.receptionist, undefined);
  assert.equal(world.presentCount(), 0);
  tickUntil(world, () => operator.removed);
});

test('maintenance on another floor prioritizes repairing reception and pending workers cannot take unrelated jobs', async () => {
  const rooms = (await loadFacility()).map((data) => new Room(data));
  const world = new World({ rooms, roster: [], now: day });
  const lobby = world.room('level-0-main-entrance');
  const upstairs = rooms.find((room) => room.level === 2 && room.elevator);
  const pc = terminal(lobby);
  world.reception.initialize();
  pc.break();
  upstairs.setProps([...upstairs.props,
    { type: 'glass', asset: 'glass', x: upstairs.elevator.front.x + 30, y: upstairs.elevator.front.y, w: 16, h: 16,
      flip: false, brokenLook: true, start: { broken: true } }]);
  const technician = world.spawn(employee('on-duty', 'On duty', 'Maintenance'), upstairs, upstairs.elevator.front);
  assert.ok(planRepair(technician, world)?.[0].repairTarget?.prop === pc, 'dispatches across floors despite a local job');
  technician.held = true;
  const pending = world.spawn(employee('pending', 'Pending', 'Maintenance'), upstairs, upstairs.elevator.front);
  world.reception.requireCheckIn(pending);
  tickUntil(world, () => pending.repairTarget?.prop === pc);
  tickUntil(world, () => !pc.broken, 120);
  assert.ok(upstairs.props.at(-1).broken, 'no unrelated repairs while check-in is pending');
  assert.equal(planRepair(pending, world), undefined);
});

test('an entrance breakdown during handover logs one outage and recovers without inside maintenance', () => {
  const lobby = room();
  let clock = day();
  const world = new World({ rooms: [lobby], roster: [], now: () => clock, externalEntranceRepairSeconds: 15 });
  const log = [];
  world.hooks.log = (text) => log.push(text);
  const outgoing = world.staffSecurityPost(lobby, true);
  world.reception.initialize();
  const entrance = world.passageDoorFor(lobby.outerDoors.find((door) => door.axionEntrance));
  entrance.break();
  entrance.breakPanel();
  clock = new Date(2026, 0, 1, 18);
  tickFor(world, 1);
  for (let i = 0; i < 12; i++) assert.equal(world.arrive(employee(`waiting-${i}`)), undefined);
  tickFor(world, 13);
  assert.equal(entrance.blocked, true);
  assert.equal(outgoing.security.relieved, false);
  assert.equal(world.everyone().filter((agent) => agent.security).length, 1);
  tickUntil(world, () => !entrance.blocked);
  assert.equal(entrance.panelBroken, false);
  tickUntil(world, () => world.agents.some((agent) => agent.security?.relief));
  const incoming = world.agents.find((agent) => agent.security?.relief);
  assert.ok(world.arrive(employee('after-repair')));
  assert.equal(outgoing.security.relieved, false);
  tickUntil(world, () => incoming.draggable);
  incoming.held = true;
  tickFor(world, 8);
  assert.equal(incoming.receptionCheckIn, 'pending');
  assert.equal(outgoing.security.relieved, false);
  assert.equal(world.everyone().filter((agent) => agent.security).length, 2);
  incoming.held = false;
  tickUntil(world, () => outgoing.security.relieved);
  assert.equal(incoming.receptionCheckIn, 'checked-in');
  const point = postPoint(lobby);
  assert.ok(Math.hypot(incoming.x - point.x, incoming.y - point.y) <= 1);
  tickUntil(world, () => outgoing.removed);
  assert.equal(log.filter((text) => text.includes('arrivals paused')).length, 1);
  assert.equal(log.filter((text) => text.includes('arrivals resumed')).length, 1);
  assert.equal(log.filter((text) => text.startsWith('External maintenance repaired')).length, 1);
});

test('external entrance repair can be disabled', () => {
  const lobby = room();
  const world = new World({ rooms: [lobby], roster: [], now: day, externalEntranceRepairSeconds: false });
  const entrance = world.passageDoorFor(lobby.outerDoors.find((door) => door.axionEntrance));
  entrance.break();
  assert.equal(world.arrive(employee('outside')), undefined);
  world.update(150);
  assert.equal(entrance.blocked, true);
  entrance.repair();
  assert.ok(world.arrive(employee('outside')));
});

test('a guard holds the watch during a breach even after relief reaches the post', (t) => {
  const lobby = room();
  const spareRoom = (id, containmentCell = false) => new Room({
    id, name: id, camera: id, level: 0, width: 100, height: 100, containmentCell,
    nav: { floor: Array.from({ length: 100 }, () => [0, 100]), exits: [] }, props: [], links: {},
  });
  let clock = day();
  const cell = spareRoom('cell', true);
  const isolated = spareRoom('isolated');
  const resident = toSimCreature({
    id: 'resident.md',
    data: { title: 'Resident', nickname: 'Resident', containmentClass: 'Safe', type: 'Creature', species: 'Test' },
  });
  const world = new World({ rooms: [lobby, cell, isolated], roster: [], creatureRoster: [resident], now: () => clock });
  const [creature] = world.creatures;
  creature.reposition(isolated, { x: 50, y: 50 });
  t.mock.method(creature, 'update', () => {});
  assert.equal(creature.loose, true);
  const outgoing = world.staffSecurityPost(lobby, true);
  world.reception.initialize();
  clock = new Date(2026, 0, 1, 18);
  tickUntil(world, () => world.agents.some((agent) => agent.security?.relief));
  const incoming = world.agents.find((agent) => agent.security?.relief);
  tickUntil(world, () => incoming.activity === 'Waiting to relieve the guard');
  outgoing.setPlan(world, [{ activity: 'Crossing during the response', transport: true, update: () => false }]);
  tickFor(world, 5);
  assert.equal(outgoing.security.relieved, false);
  assert.equal(incoming.security.relief, true);
  assert.equal(world.everyone().filter((agent) => agent.security).length, 2);
  outgoing.setPlan(world, []);
  world.recontain(creature);
  tickUntil(world, () => outgoing.removed);
  assert.equal(incoming.security.relief, undefined);
});
