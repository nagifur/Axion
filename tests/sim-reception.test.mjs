import assert from 'node:assert/strict';
import sharp from 'sharp';
import test from 'node:test';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { staffedFacing, staffedPosition } from '../src/lib/sim/props/staffedInteractions.ts';
import { hasPropLook, propCellOccupancy, propFrame } from '../src/lib/sim/rendering/sprites.ts';
import { World } from '../src/lib/sim/world.ts';

const entranceData = await loadRoom('level-0-main-entrance');
const room = () => new Room(structuredClone(entranceData));
const employee = (id, name = id, position = 'Researcher') => ({
  id, name, position, species: 'Human', scale: 1, accessLevel: '3', employeeID: `ID-${id}`,
  traits: [], weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
  stats: { hp: 100, stamina: 100, magic: 0, hunger: 100, thirst: 100, satisfaction: 50 },
});
const day = () => new Date(2026, 0, 1, 12);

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
  assert.ok(log.some((message) => message.includes(`${replacement.character.name} entered the facility through the Main Entrance south entrance`)));
  assert.ok(!log.some((message) => message.includes(`${replacement.character.name} joined the reception queue`)));
});
