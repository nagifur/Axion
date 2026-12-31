import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { planRepair, REFILL_SECONDS, REPAIR_SECONDS } from '../src/lib/sim/facility/repairs.ts';
import { isTrespassing, reactToTrespassing } from '../src/lib/sim/facility/trespass.ts';
import { planNext } from '../src/lib/sim/actors/planning.ts';
import { characterDataCapacity } from '../src/lib/sim/monitoring/characterData.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { wait, trip } from '../src/lib/sim/actors/tasks.ts';
import { exitThroughDoor } from '../src/lib/sim/facility/transport.ts';
import { World } from '../src/lib/sim/world.ts';
import { PROP_TYPES } from '../src/lib/sim/rendering/sprites.ts';
import { findNeedSource } from '../src/lib/sim/actors/needsPlanning.ts';

beforeEach((t) => t.mock.method(Math, 'random', () => 0.5));

const staff = (id = 'worker', position = 'Maintenance', accessLevel = '1') => ({
  id, name: id, href: '', tint: '#fff', scale: 1, position, species: 'Human',
  accessLevel, employeeID: id, traits: [], weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
});

function makeRoom(id = 'a', level = 1, props = [], linked = false) {
  return new Room({
    id, name: id, level, camera: id, width: 220, height: 140,
    nav: {
      floor: Array.from({ length: 140 }, () => [0, 220]),
      exits: [{
        id: 'north', kind: 'door', side: 'north',
        bounds: { x: 150, y: 0, w: 46, h: 69 },
        threshold: { x: 173, y: 85 }, base: { x: 173, y: 69 },
      }],
    },
    props, doors: { north: { clearance: 4 } },
    links: linked ? { north: { room: id === 'a' ? 'b' : 'a', door: 'north' } } : {},
  });
}

function setup(type = 'glass', level = 1, accessLevel = '1') {
  const room = makeRoom('a', level, type ? [{
    type, asset: type, x: 50, y: 35, w: 70, h: 40, flip: false,
    brokenLook: true, start: { broken: true, ...(type === 'light' ? { on: false } : {}) },
  }] : []);
  const world = new World({ rooms: [room], roster: [], now: () => new Date(2026, 0, 1, 23) });
  world.arrive = () => undefined;
  const logs = [];
  world.hooks.log = (text, tone) => logs.push({ text, tone });
  const agent = world.spawn(staff('worker', 'Maintenance', accessLevel), room, { x: 20, y: 110 });
  return { room, world, agent, prop: room.props[0], logs };
}

function arriveForRepair(agent, world) {
  agent.update(world, 0);
  for (let i = 0; i < 100 && !agent.activity.startsWith('Repairing'); i++) {
    agent.update(world, 1);
    agent.update(world, 0);
  }
  assert.match(agent.activity, /^Repairing/);
}

test('maintenance walks to any broken prop and repairs only after the full duration', () => {
  assert.equal(REPAIR_SECONDS, 12);
  for (const type of ['glass', 'chair', 'bench', 'table', 'light', 'vending_machine']) {
    const { world, agent, prop, logs } = setup(type);
    const before = prop.toData();
    agent.update(world, 0);
    assert.match(agent.activity, /^Going to repair/);
    assert.equal(prop.broken, true);
    assert.equal(agent.repairTarget.prop, prop);
    arriveForRepair(agent, world);
    assert.equal(prop.broken, true, 'walking time does not count toward repairs');
    agent.update(world, REPAIR_SECONDS - 0.25);
    assert.match(agent.activity, /^Repairing/);
    assert.equal(agent.moving, false);
    assert.equal(prop.broken, true);
    agent.update(world, 0.25);
    assert.equal(prop.broken, false);
    assert.equal(agent.repairTarget, undefined);
    assert.equal(prop.on, before.start.on ?? true, 'power state is preserved');
    assert.deepEqual(prop.toData(), before, 'starting configuration is unchanged');
    assert.equal(logs.filter(({ tone }) => tone === 'ok').length, 1);
  }
});

test('maintenance dispatches to an empty remote dispenser, claims it, and restores provisions', () => {
  const a = makeRoom('a', 1, [], true);
  const b = makeRoom('b', 1, [
    { type: 'big_lunch_deposit', asset: 'big_lunch_deposit', x: 20, y: 30, w: 48, h: 48, flip: false },
  ], true);
  const world = new World({ rooms: [a, b], roster: [] });
  world.arrive = () => undefined;
  const worker = world.spawn(staff('worker', 'Maintenance', '5'), a, { x: 30, y: 110 });
  const other = world.spawn(staff('other', 'Maintenance', '5'), a, { x: 60, y: 110 });
  const customer = world.spawn(staff('customer', 'Researcher', '5'), b, { x: 100, y: 110 });
  const prop = b.props[0];
  while (prop.dispense()) {}
  assert.equal(findNeedSource(customer, world, 'hunger'), undefined);
  assert.equal(planRepair(customer, world), undefined);
  const plan = planRepair(worker, world);
  assert.match(plan[0].activity, /Heading to refill the big lunch deposit in the b/);
  worker.setPlan(world, plan);
  assert.equal(planRepair(other, world), undefined, 'the remote work order reserves the dispenser');
  for (const agent of [other, customer]) agent.setPlan(world, [{ ...wait(100, 'Waiting'), interruptible: false }]);
  for (let i = 0; i < 300 && !worker.activity.startsWith('Refilling'); i++) world.update(0.1);
  assert.equal(worker.room.id, b.id);
  assert.match(worker.activity, /^Refilling/);
  assert.equal(worker.repairTarget.prop, prop);
  assert.equal(prop.look, 'empty', 'restocking leaves the empty look visible until completion');
  worker.update(world, REFILL_SECONDS - 0.2);
  assert.equal(prop.stock, 0);
  worker.update(world, 0.2);
  assert.equal(prop.stock, prop.stockCapacity);
  assert.equal(worker.repairTarget, undefined);
  assert.ok(findNeedSource(customer, world, 'hunger'));
});

test('maintenance takes a remote work order for a broken data rack and brings it online', () => {
  const a = makeRoom('a', 1, [], true);
  const b = makeRoom('b', 4, [
    { type: 'server_rack', asset: 'server_rack', x: 20, y: 30, w: 48, h: 48, flip: false },
  ], true);
  const world = new World({ rooms: [a, b], roster: [] });
  world.arrive = () => undefined;
  const worker = world.spawn(staff(), a, { x: 30, y: 110 });
  const [rack] = b.props;
  assert.equal(rack.break(), true);
  assert.deepEqual(characterDataCapacity(world.rooms), { online: 0, total: 1 });
  const plan = planRepair(worker, world);
  assert.equal(plan[0].repairTarget.prop, rack);
  assert.equal(worker.workOrderClearance, 4);
  worker.setPlan(world, plan);

  for (let i = 0; i < 300 && !worker.activity.startsWith('Repairing'); i++) world.update(0.1);
  assert.equal(worker.room, b);
  assert.equal(worker.repairTarget.prop, rack);
  assert.equal(rack.broken, true);
  worker.update(world, REPAIR_SECONDS);
  assert.deepEqual(characterDataCapacity(world.rooms), { online: 1, total: 1 });
});

test('maintenance approaches and faces a configured interaction side', (t) => {
  PROP_TYPES.side_fixture = { asset: 'side_fixture', breakable: true, interactionSide: 'right' };
  t.after(() => { delete PROP_TYPES.side_fixture; });
  const { world, room, agent, prop } = setup('side_fixture');
  arriveForRepair(agent, world);
  assert.deepEqual({ x: agent.x, y: agent.y }, prop.standPoint(room));
  assert.equal(agent.facing, 'left');
  agent.update(world, REPAIR_SECONDS);
  assert.equal(prop.broken, false);
});

test('maintenance does not repair from the wrong side when the configured side has no floor', (t) => {
  PROP_TYPES.side_fixture = { asset: 'side_fixture', breakable: true, interactionSide: 'right' };
  t.after(() => { delete PROP_TYPES.side_fixture; });
  const room = new Room({
    id: 'narrow', name: 'Narrow', level: 1, camera: 'test', width: 200, height: 140,
    nav: { floor: Array.from({ length: 140 }, () => [0, 100]), exits: [] },
    props: [{ type: 'side_fixture', asset: 'side_fixture', x: 80, y: 50, w: 16, h: 30, flip: false, start: { broken: true } }],
    links: {},
  });
  const world = new World({ rooms: [room], roster: [] });
  const agent = world.spawn(staff(), room, { x: 50, y: 100 });
  assert.equal(planRepair(agent, world), undefined);
});

test('job title, not clearance, determines eligibility, at any time and on any floor', () => {
  const { world, room, agent } = setup('glass', 3, '3');
  agent.character.position = ' maintenance ';
  assert.match(planNext(agent, world)[0].activity, /^Going to repair/);
  agent.character.position = 'Researcher';
  assert.equal(planRepair(agent, world), undefined);
  agent.character.position = 'Maintenance Supervisor';
  assert.equal(planRepair(agent, world), undefined);
  agent.character.position = 'Maintenance';
  const impostor = world.spawn(staff('fake'), room, agent, { id: 'fake' });
  assert.equal(planRepair(impostor, world), undefined);
});

test('new damage interrupts routine work but not protected tasks', () => {
  const { world, room, agent, prop } = setup();
  prop.repair();
  agent.setPlan(world, [wait(100, 'Working')]);
  agent.update(world, 0);
  prop.break();
  agent.update(world, 0);
  assert.match(agent.activity, /^Going to repair/);
  assert.equal(agent.repairTarget.prop, prop);

  agent.setPlan(world, [wait(100, 'Working')]);
  agent.statuses.apply('napping', 100);
  agent.update(world, 0);
  assert.equal(agent.repairTarget, undefined);
  agent.statuses.remove('napping');

  for (const task of [trip(), exitThroughDoor(room.doors[0])]) {
    agent.setPlan(world, [task]);
    agent.update(world, 0);
    agent.update(world, 0);
    assert.equal(agent.repairTarget, undefined);
  }
  agent.setPlan(world, [wait(100, 'Talking')]);
  // Conversations own the participants' plans until the conversation ends.
  agent.conversation = { ended: false };
  agent.update(world, 0);
  agent.update(world, 0);
  assert.equal(agent.activity, 'Talking');
  assert.equal(agent.repairTarget, undefined);
});

test('repairs claim equipment while walking and release claims on cancellation or removal', () => {
  const { world, room, agent, prop } = setup();
  const other = world.spawn(staff('other'), room, { x: 30, y: 110 });
  agent.update(world, 0);
  assert.equal(planRepair(other, world), undefined);
  agent.setPlan(world, []);
  other.update(world, 0);
  assert.equal(other.repairTarget.prop, prop);
  world.remove(other, 'north');
  assert.equal(other.repairTarget, undefined);
  assert.ok(planRepair(agent, world));
});

test('door and panel damage repair independently from either side without clearance', () => {
  const a = makeRoom('a', 1, [], true);
  const b = makeRoom('b', 1, [], true);
  const world = new World({ rooms: [a, b], roster: [] });
  const agent = world.spawn(staff(), a, { x: 30, y: 110 });
  const other = world.spawn(staff('other'), b, { x: 30, y: 110 });
  const state = world.passageDoorFor(a.doors[0]);
  assert.equal(state, world.passageDoorFor(b.doors[0]));
  state.break();
  arriveForRepair(agent, world);
  assert.equal(agent.repairTarget.part, 'door');
  assert.equal(planRepair(other, world), undefined, 'both camera views share a claim');
  state.breakPanel();
  agent.update(world, REPAIR_SECONDS);
  assert.equal(state.broken, false);
  assert.equal(state.panelBroken, true, 'repairing the door does not fix its panel');
  arriveForRepair(other, world);
  assert.equal(other.repairTarget.part, 'panel');
  other.update(world, REPAIR_SECONDS);
  assert.equal(state.panelBroken, false);
  assert.equal(state.blocked, false);
});

test('repairs abort safely if the prop is removed, moved, or fixed by someone else', () => {
  for (const invalidate of [
    ({ room }) => room.setProps([]),
    ({ prop }) => prop.repair(),
    ({ prop }) => { prop.x += 50; },
    ({ agent }) => { agent.x = 20; agent.y = 110; },
  ]) {
    const context = setup();
    const { world, agent, prop, logs } = context;
    arriveForRepair(agent, world);
    agent.update(world, 3);
    invalidate(context);
    const broken = prop.broken;
    agent.update(world, REPAIR_SECONDS);
    assert.equal(agent.repairTarget, undefined);
    assert.equal(logs.some(({ tone }) => tone === 'ok'), false);
    assert.equal(prop.broken, broken, 'an abandoned repair does not change damage');
  }
});

test('only reachable damage in the current room is considered, preferring the nearest target', () => {
  const { world, room, agent, prop } = setup();
  room.setProps([prop, {
    type: 'glass', asset: 'glass', x: 160, y: 35, w: 30, h: 40, flip: false,
    brokenLook: true, start: { broken: true },
  }]);
  assert.equal(planRepair(agent, world)[0].repairTarget.prop, prop);
  const away = makeRoom('away', 1, [prop.toData()]);
  room.setProps([]);
  const remoteWorld = new World({ rooms: [room, away], roster: [] });
  const worker = remoteWorld.spawn(staff('worker'), room, agent);
  assert.equal(planRepair(worker, remoteWorld), undefined, 'does not travel for remote non-critical damage');

  const divided = new Room({
    id: 'divided', name: 'divided', level: 1, camera: '', width: 220, height: 140,
    nav: { floor: Array.from({ length: 140 }, () => [0, 85, 135, 220]), exits: [] },
    props: [{ ...prop.toData(), x: 160, w: 30 }], links: {},
  });
  const dividedWorld = new World({ rooms: [divided], roster: [] });
  const stranded = dividedWorld.spawn(staff('stranded'), divided, { x: 30, y: 100 });
  assert.equal(planRepair(stranded, dividedWorld), undefined, 'does not walk across disconnected floor');
  stranded.character.behavior.ghost = true;
  assert.ok(planRepair(stranded, world), 'ghosts keep their existing ability to cross obstacles');
});

test('maintenance travels to remote damage that cuts off provisions or routes, but not cosmetic damage', () => {
  const a = makeRoom('a', 1, [], true);
  const b = makeRoom('b', 1, [{ type: 'glass', asset: 'glass', x: 50, y: 35, w: 70, h: 40, flip: false, start: { broken: true } }], true);
  const world = new World({ rooms: [a, b], roster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(staff('worker', 'Maintenance', '5'), a, { x: 30, y: 110 });
  assert.equal(planRepair(agent, world), undefined, 'broken glass elsewhere is not worth a trip');
  b.setProps([...b.props.map((prop) => prop.toData()),
    { type: 'vending_machine', asset: 'vending_machine', x: 20, y: 30, w: 48, h: 48, flip: false, start: { broken: true } }]);
  world.time += 10;
  const [trip] = planRepair(agent, world);
  assert.match(trip.activity, /Heading to repair the vending machine in the b/);
  assert.equal(trip.repairTarget.prop.type, 'vending_machine');
  const other = world.spawn(staff('other', 'Maintenance', '5'), a, { x: 60, y: 110 });
  agent.setPlan(world, [trip]);
  world.time += 10;
  assert.equal(planRepair(other, world), undefined, 'a remote claim is shared');
});

test('remote repairs that reconnect someone to provisions come before nearer critical damage', () => {
  const exit = (id, x) => ({
    id, kind: 'door', side: 'north', bounds: { x, y: 0, w: 46, h: 69 },
    threshold: { x: x + 23, y: 85 }, base: { x: x + 23, y: 69 },
  });
  const vending = (x, broken) => ({ type: 'vending_machine', asset: 'vending_machine', x, y: 30, w: 48, h: 48, flip: false,
    start: { broken } });
  const room = (id, exits, props, links) => new Room({
    id, name: id, level: 1, camera: id, width: 220, height: 140,
    nav: { floor: Array.from({ length: 140 }, () => [0, 220]), exits },
    props, doors: Object.fromEntries(exits.map(({ id: door }) => [door, { clearance: 4 }])), links,
  });
  const hub = room('hub', [exit('toNear', 150), exit('toFar', 10)], [vending(80, false)],
    { toNear: { room: 'near', door: 'north' }, toFar: { room: 'far', door: 'north' } });
  const near = room('near', [exit('north', 150)], [vending(20, true)], { north: { room: 'hub', door: 'toNear' } });
  const far = room('far', [exit('north', 150)], [vending(20, true)], { north: { room: 'hub', door: 'toFar' } });
  const world = new World({ rooms: [hub, near, far], roster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(staff('worker', 'Maintenance', '5'), hub, { x: 110, y: 110 });

  const [first] = planRepair(agent, world);
  assert.equal(first.repairTarget.room, near, 'with nobody cut off, the first critical target in floor order wins');

  // Without clearance for the far door, this staffer's only drink is the broken machine beside them.
  world.spawn(staff('guard', 'Security', '1'), far, { x: 110, y: 110 });
  const [trip] = planRepair(agent, world);
  assert.equal(trip.repairTarget.room, far);
  assert.match(trip.activity, /Heading to repair the vending machine in the far/);
});

test('a work order clears maintenance for critical damage on other floors until they are back on a cleared one', () => {
  const a = makeRoom('a', 1, [], true);
  const b = makeRoom('b', 4, [{ type: 'vending_machine', asset: 'vending_machine', x: 20, y: 30, w: 48, h: 48, flip: false,
    start: { broken: true } }], true);
  const world = new World({ rooms: [a, b], roster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(staff('worker', 'Maintenance', '1'), a, { x: 30, y: 110 });
  assert.equal(world.canAgentUsePassage(agent, a.doors[0]), false, 'not normally cleared for the door or floor');

  const [trip] = planRepair(agent, world);
  assert.equal(trip.repairTarget.room, b);
  assert.equal(agent.workOrderClearance, 4);
  assert.ok(world.canAgentUsePassage(agent, a.doors[0]), 'the order opens the route');

  const guard = world.spawn(staff('guard', 'Security guard', '4'), b, { x: 60, y: 110 });
  guard.security = { post: b, relieved: false };
  agent.room = b;
  assert.equal(isTrespassing(agent), false, 'guards respect the work order');
  reactToTrespassing(guard, world);
  assert.equal(guard.task ?? guard.plan[0], undefined, 'no escort is started');
  agent.room = a;

  b.props[0].repair();
  const away = world.spawn(staff('away', 'Maintenance', '1'), b, { x: 110, y: 110 });
  away.workOrderClearance = 4;
  const [home] = planRepair(away, world);
  assert.equal(home.activity, 'Returning from a work order');
  assert.equal(home.repairTarget, undefined);

  const back = world.spawn(staff('back', 'Maintenance', '1'), a, { x: 30, y: 110 });
  back.workOrderClearance = 4;
  assert.equal(planRepair(back, world), undefined);
  assert.equal(back.workOrderClearance, undefined, 'the order lapses on a cleared floor');
});
