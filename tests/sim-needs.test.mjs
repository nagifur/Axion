import assert from 'node:assert/strict';
import test from 'node:test';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { Creature } from '../src/lib/sim/actors/creature.ts';
import { Item, itemActions } from '../src/lib/sim/items/item.ts';
import { useItem } from '../src/lib/sim/items/itemTasks.ts';
import { NEEDS, replenishNeed, syncNeedStatus, updateNeeds } from '../src/lib/sim/actors/needs.ts';
import { findNeedSource, planNeeds, starvationEmergency } from '../src/lib/sim/actors/needsPlanning.ts';
import { Prop } from '../src/lib/sim/props/prop.ts';
import { toSimCharacter, toSimCreature, toSimImpostor } from '../src/lib/sim/actors/roster.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { wait } from '../src/lib/sim/actors/tasks.ts';
import { World } from '../src/lib/sim/world.ts';

const person = (id, height = '6 m') => toSimCharacter({ id, data: {
  title: id, position: 'Researcher', species: 'Human', height, accessLevel: 1, employeeID: 1,
  positiveTraits: [], negativeTraits: [], vorePreference: ['None'],
} });
const flat = (props = [], split = false) => new Room({
  id: 'hall', name: 'Hall', camera: 'hall', level: 1, width: 320, height: 240,
  nav: { floor: Array.from({ length: 240 }, () => split ? [0, 100, 140, 320] : [0, 320]), exits: [] },
  props, links: {},
});
const dispenser = (type = 'big_lunch_deposit', x = 40) => ({
  type, asset: type, x, y: 20, w: 48, h: 48, flip: false,
});
function setup(t, room = flat(), ...extraRooms) {
  t.mock.method(Math, 'random', () => 0.5);
  t.mock.method(Prop.prototype, 'breakOnUse', () => false);
  const world = new World({ rooms: [room, ...extraRooms], roster: [], creatureRoster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(person('Staff'), room, { x: 64, y: 100 });
  agent.setPlan(world, [wait(600, 'Working')]);
  return { world, room, agent };
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const setNeed = (agent, need, value) => {
  agent.stats[need].current = value;
  syncNeedStatus(agent, need);
};

test('drain is capacity-relative, varied per actor and stable across timestep subdivisions', (t) => {
  const { agent } = setup(t);
  const other = new Agent(person('Other'), agent.room, agent);
  const faster = new Agent(person('Faster'), agent.room, agent);
  updateNeeds(agent, 120);
  for (let i = 0; i < 120; i++) updateNeeds(other, 1);
  near(agent.stats.hunger.current, 100 - 100 * 120 / NEEDS.hunger.drainSeconds);
  near(other.stats.hunger.current, agent.stats.hunger.current);
  near(other.stats.thirst.current, agent.stats.thirst.current);
  Math.random.mock.mockImplementation(() => 0.99);
  updateNeeds(faster, 120);
  assert.ok(faster.stats.hunger.current < agent.stats.hunger.current);
  Math.random.mock.mockImplementation(() => 0);
  const before = agent.stats.hunger.current;
  updateNeeds(agent, 120);
  near(before - agent.stats.hunger.current, 100 * 120 / NEEDS.hunger.drainSeconds);
  assert.throws(() => updateNeeds(agent, -1), /timestep/);
});

test('work and running increase drain, with running costing more than work', (t) => {
  const { room } = setup(t);
  const drains = ['idle', 'walking', 'working', 'running'].map((exertion, i) => {
    const agent = new Agent(person(`${i}`), room, { x: 60, y: 100 });
    updateNeeds(agent, 60, exertion);
    return 100 - agent.stats.thirst.current;
  });
  assert.ok(drains.every((drain, i) => i === 0 || drain > drains[i - 1]));
});

test('need statuses switch at the seek threshold and after partial replenishment, independently', (t) => {
  const { agent } = setup(t);
  const statusIds = () => agent.statuses.active.map(({ id }) => id);
  const initialStatuses = statusIds();
  agent.stats.hunger.current = 31;
  agent.stats.thirst.current = 31;
  updateNeeds(agent, 10);
  assert.deepEqual(statusIds(), initialStatuses, 'still above 30%');
  updateNeeds(agent, 10);
  assert.deepEqual(statusIds(), [...initialStatuses, 'hungry', 'thirsty']);
  assert.equal(agent.stats.hp.current, 100);
  assert.equal(agent.statuses.speedMultiplier, 1);

  agent.stats.hunger.current = 0;
  updateNeeds(agent, 1);
  assert.equal(agent.statuses.has('hungry'), false);
  assert.equal(agent.statuses.has('starving'), true);
  replenishNeed(agent, 'hunger', 30);
  assert.equal(agent.statuses.has('starving'), false);
  assert.equal(agent.statuses.has('hungry'), true, 'exactly 30% is still urgent');
  replenishNeed(agent, 'hunger', 1);
  assert.deepEqual(statusIds(), [...initialStatuses, 'thirsty']);
});

test('depletion damages only empty frame time, slows movement, and replenishment clears effects', (t) => {
  const { agent } = setup(t);
  const speed = agent.movementSpeed();
  agent.stats.hunger.current = 100 / NEEDS.hunger.drainSeconds * 5;
  agent.stats.thirst.current = 0;
  updateNeeds(agent, 10);
  assert.equal(agent.stats.hunger.current, 0);
  assert.equal(agent.stats.thirst.current, 0);
  near(agent.stats.hp.current, 100 - 100 * (NEEDS.hunger.damageFractionPerSecond * 5 + NEEDS.thirst.damageFractionPerSecond * 10));
  assert.equal(agent.statuses.has('starving'), true);
  assert.equal(agent.statuses.has('dehydrated'), true);
  near(agent.movementSpeed(), speed * NEEDS.hunger.speedMultiplier * NEEDS.thirst.speedMultiplier);
  replenishNeed(agent, 'hunger', 200);
  replenishNeed(agent, 'thirst', 200);
  assert.equal(agent.stats.hunger.current, 100);
  assert.equal(agent.statuses.has('starving'), false);
  assert.equal(agent.statuses.has('dehydrated'), false);
  assert.equal(agent.movementSpeed(), speed);
  agent.stats.hunger.current = 0;
  agent.stats.thirst.current = 0;
  updateNeeds(agent, 1000);
  assert.equal(agent.dead, true);
  assert.equal(agent.stats.hp.current, 0);
  updateNeeds(agent, 1000);
  assert.equal(agent.stats.hp.current, 0);
});

test('world ticks held staff, disguises and creatures, and wakes hungry nappers', (t) => {
  const { world, room, agent } = setup(t);
  agent.held = true;
  const disguise = world.spawn(person('Disguise'), room, { x: 100, y: 100 }, {
    ...person('Entity'), stats: { hunger: 200 }, name: 'Entity',
  });
  disguise.setPlan(world, [wait(600, 'Standing')]);
  const creature = new Creature(toSimCreature({ id: 'beast', data: {
    title: 'Beast', nickname: 'Beast', containmentClass: 'Safe', type: 'Creature', species: 'Lizard',
  } }), room);
  world.creatures.push(creature);
  world.update(1);
  assert.ok(agent.stats.hunger.current < 100);
  assert.ok(disguise.stats.hunger.current < 200);
  assert.ok(creature.stats.hunger.current < 100);
  creature.away = true;
  const hunger = creature.stats.hunger.current;
  world.update(1);
  assert.equal(creature.stats.hunger.current, hunger, 'a disguise already has its own live metabolism');
  agent.held = false;
  agent.statuses.apply('napping');
  agent.stats.hunger.current = 20;
  world.update(1);
  assert.equal(agent.napping, false);
});

test('urgent food seeking interrupts work, keeps a carried card, and completes the normal meal flow', (t) => {
  const { world, room, agent } = setup(t, flat([dispenser()]));
  const card = Item.create('card_level1');
  agent.receiveItem(card);
  setNeed(agent, 'hunger', 20);
  agent.update(world, 0);
  assert.equal(agent.meetingNeeds, true);
  agent.update(world, 0);
  assert.equal(agent.busy, true, 'casual conversation cannot pull staff away from seeking food');
  for (let i = 0; i < 300 && agent.stats.hunger.current < 90; i++) world.update(0.1);
  assert.ok(agent.stats.hunger.current > 90);
  assert.ok(agent.stats.thirst.current > 90);
  assert.equal(agent.statuses.has('hungry'), false);
  assert.ok(agent.inventory.includes(card), 'survival does not discard clearance');
  assert.equal(room.items.length, 0);
});

test('stored meals beat unreachable dispensers and drinking restores a bounded random amount on completion', (t) => {
  const { world, room, agent } = setup(t, flat([dispenser('big_lunch_deposit', 180)], true));
  setNeed(agent, 'hunger', 0);
  assert.equal(findNeedSource(agent, world, 'hunger'), undefined);
  const meal = Item.create('lunch');
  agent.receiveStoredItem(meal);
  const plan = planNeeds(agent, world);
  assert.equal(plan[0].activity, 'Retrieving a lunch');
  assert.equal(plan[1].activity, 'Eating lunch');
  agent.setPlan(world, plan);
  for (let i = 0; i < 100; i++) agent.update(world, 0.1);
  assert.equal(agent.stats.hunger.current, 100);
  const can = Item.create('can');
  agent.receiveItem(can);
  agent.stats.thirst.current = 0;
  agent.statuses.apply('dehydrated');
  const action = itemActions(can)[0];
  agent.setPlan(world, [useItem(action)]);
  agent.update(world, action.seconds - 0.5);
  assert.equal(agent.stats.thirst.current, 0);
  agent.update(world, 0.5);
  near(agent.stats.thirst.current, 55);
  assert.equal(agent.statuses.has('dehydrated'), false);
  assert.equal(room.items.length, 0);
});

test('a fixed partial refill is a need source and adds a fraction of capacity', (t) => {
  const { world, agent } = setup(t);
  const item = Item.create('can');
  const action = { ...itemActions(item)[0], restoresNeeds: { thirst: 0.25 } };
  t.mock.getter(item, 'kind', () => ({ actions: [action] }));
  agent.receiveItem(item);
  agent.stats.thirst.max = 200;
  setNeed(agent, 'thirst', 20);

  const source = findNeedSource(agent, world, 'thirst');
  assert.ok(source, 'the planner recognizes a fixed partial refill');
  agent.setPlan(world, source.build());
  agent.update(world, action.seconds);
  assert.equal(agent.stats.thirst.current, 70);
});

test('low thirst seeks drinks and can switch on a powered dispenser; broken/unpowered sources are excluded', (t) => {
  const { world, room, agent } = setup(t, flat([{ ...dispenser('vending_machine'), switchable: true, start: { on: false } }]));
  const machine = room.props[0];
  agent.stats.thirst.current = 10;
  assert.ok(findNeedSource(agent, world, 'thirst'));
  for (let i = 0; i < 200 && agent.stats.thirst.current < 40; i++) world.update(0.1);
  assert.ok(agent.stats.thirst.current > 40);
  assert.equal(agent.statuses.has('thirsty'), false);
  assert.equal(machine.on, true);
  machine.broken = true;
  assert.equal(findNeedSource(agent, world, 'thirst'), undefined);
  machine.broken = false;
  machine.setPowerSource(() => 'off');
  assert.equal(findNeedSource(agent, world, 'thirst'), undefined);
});

test('starvation hunts ignore roles/privacy but still enforce size, safety, capacity, food availability and cooldown', (t) => {
  const { world, room, agent } = setup(t);
  setNeed(agent, 'hunger', 0);
  const prey = world.spawn(person('Target', '2 m'), room, { x: 68, y: 100 });
  world.spawn(person('Witness', '6 m'), room, { x: 200, y: 100 });
  assert.equal(world.vore.eligible(agent, prey), false);
  assert.equal(world.vore.eligible(agent, prey, 'starvation'), true);
  prey.vore.safeFor = 10;
  assert.equal(world.vore.eligible(agent, prey, 'starvation'), false);
  prey.vore.safeFor = 0;
  agent.vore.cooldown = 1;
  assert.equal(world.vore.eligible(agent, prey, 'starvation'), false);
  agent.vore.cooldown = 0;
  prey.stats.hunger.current = 0;
  assert.equal(world.vore.eligible(prey, agent, 'starvation'), false);
  const capacity = agent.character.vore.capacity;
  agent.character.vore.capacity = 0;
  assert.equal(world.vore.eligible(agent, prey, 'starvation'), false);
  agent.character.vore.capacity = capacity;
  const lunch = Item.create('lunch');
  agent.receiveStoredItem(lunch);
  assert.equal(world.vore.eligible(agent, prey, 'starvation'), false);
  agent.retrieveItem(lunch);
  agent.consumeItem();
  const plan = planNeeds(agent, world);
  assert.match(plan[0].activity, /Stalking Target/);
  agent.setPlan(world, plan);
  agent.update(world, 0.1);
  assert.equal(prey.swallowed, true);
  assert.equal(agent.stats.hunger.current, 0, 'swallowing alone grants no nutrition');
  assert.equal(world.vore.eligible(agent, world.agents.at(-1), 'starvation'), false);
});

test('survival routing reaches a remote cafeteria and cannot use a clearance-blocked passage', (t) => {
  const room = flat();
  const cafeteria = flat([dispenser()]);
  cafeteria.id = 'cafeteria';
  cafeteria.name = 'Cafeteria';
  room.doors.push({
    id: 'east', side: 'east', inside: { x: 300, y: 100 }, outside: { x: 319, y: 100 },
    to: { room: cafeteria.id, door: 'west' },
  });
  cafeteria.doors.push({
    id: 'west', side: 'west', inside: { x: 20, y: 100 }, outside: { x: 0, y: 100 },
    to: { room: room.id, door: 'east' },
  });
  const { world, agent } = setup(t, room, cafeteria);
  setNeed(agent, 'hunger', 20);
  t.mock.method(world, 'canAgentUsePassage', () => false);
  assert.equal(findNeedSource(agent, world, 'hunger'), undefined);
  world.canAgentUsePassage.mock.restore();
  assert.match(planNeeds(agent, world)[0].activity, /Heading to the Cafeteria/);
  for (let i = 0; i < 450 && agent.stats.hunger.current < 90; i++) world.update(0.1);
  assert.equal(agent.room, cafeteria);
  assert.ok(agent.stats.hunger.current > 90);
});

test('an emergency pursuit stops if provisions appear before swallowing', (t) => {
  const { world, room, agent } = setup(t);
  setNeed(agent, 'hunger', 0);
  const prey = world.spawn(person('Target', '2 m'), room, { x: 160, y: 100 });
  agent.setPlan(world, planNeeds(agent, world));
  agent.update(world, 0.1);
  agent.receiveStoredItem(Item.create('lunch'));
  agent.update(world, 0.1);
  assert.equal(prey.swallowed, false);
  assert.equal(agent.meetingNeeds, false);
  agent.update(world, 0.1);
  assert.equal(agent.item?.type, 'lunch');
});

test('starvation cannot initiate a pursuit across disconnected floor areas', (t) => {
  const { world, room, agent } = setup(t, flat([], true));
  setNeed(agent, 'hunger', 0);
  const prey = world.spawn(person('Unreachable', '2 m'), room, { x: 180, y: 100 });
  assert.equal(world.vore.eligible(agent, prey, 'starvation'), true, 'size and physical state alone permit swallowing');
  assert.equal(planNeeds(agent, world), undefined, 'pursuit additionally needs an actual route');
});

test('a disguised starving actor uses its entity size and swallowing capability, not the copied identity', (t) => {
  const { world, room } = setup(t);
  const impostor = toSimImpostor({ id: 'entity', data: {
    title: 'Entity', nickname: 'Entity', usefulAbilities: ['Shapeshifting'], noteableEvents: [],
    species: 'Slime', height: '1 m', vorePreference: ['None'],
  } });
  const disguise = world.spawn(person('Disguise', '1 m'), room, { x: 100, y: 100 }, impostor);
  const prey = world.spawn(person('Large target', '10 m'), room, { x: 104, y: 100 });
  disguise.stats.hunger.current = 0;
  assert.equal(world.vore.eligible(disguise, prey, 'starvation'), true);
  assert.equal(world.vore.swallow(disguise, prey, 'oral', 'starvation'), true);
  assert.equal(prey.swallowed, true);
});

test('once out provisioning, staff top up other moderately low needs before returning', (t) => {
  const { world, agent } = setup(t, flat([dispenser('vending_machine'), dispenser('big_lunch_deposit', 200)]));
  setNeed(agent, 'thirst', 10);
  agent.stats.hunger.current = 50;
  assert.match(planNeeds(agent, world).at(-1).activity, /vending machine/i, 'the urgent need goes first');
  replenishNeed(agent, 'thirst', 100);
  assert.match(planNeeds(agent, world).at(-1).activity, /lunch deposit/i, 'tops up hunger on the same trip');
  replenishNeed(agent, 'hunger', 100);
  assert.equal(planNeeds(agent, world), undefined);
  agent.stats.hunger.current = 50;
  assert.equal(planNeeds(agent, world), undefined, 'a new trip only starts below the seek threshold');
});

const doorRoom = (id, props = [], clearance = 1, { outside = false, cell = false } = {}) => new Room({
  id, name: id, camera: id, level: 1, width: 220, height: 140,
  nav: {
    floor: Array.from({ length: 140 }, () => [0, 220]),
    exits: [{
      id: 'north', kind: 'door', side: 'north', bounds: { x: 150, y: 0, w: 46, h: 69 },
      threshold: { x: 173, y: 85 }, base: { x: 173, y: 69 },
    }],
  },
  props, doors: { north: { clearance, cell } },
  links: outside ? {} : { north: { room: id === 'hall' ? 'cafeteria' : 'hall', door: 'north' } },
});

function jammedSetup(t, clearance = 1, options = {}) {
  t.mock.method(Math, 'random', () => 0.5);
  t.mock.method(Prop.prototype, 'breakOnUse', () => false);
  const hall = doorRoom('hall', [], clearance, options);
  const cafeteria = doorRoom('cafeteria', [dispenser()], clearance);
  const world = new World({ rooms: options.outside ? [hall] : [hall, cafeteria], roster: [], creatureRoster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(person('Staff'), hall, { x: 40, y: 110 });
  const state = world.passageDoorFor(hall.doors[0]);
  state.breakPanel();
  return { world, hall, cafeteria, agent, state };
}

test('only depleted staff pry a jammed door they are cleared for, which then stays open until repaired', (t) => {
  const { world, cafeteria, agent, state } = jammedSetup(t);
  assert.equal(state.blocked, true);
  setNeed(agent, 'hunger', 10);
  assert.equal(planNeeds(agent, world), undefined, 'low but not depleted staff wait for repairs');
  setNeed(agent, 'hunger', 0);
  assert.equal(starvationEmergency(agent, world), false, 'a pryable route to food beats hunting');
  assert.match(planNeeds(agent, world)[0].activity, /Prying open the north door/);
  agent.setPlan(world, []);
  for (let i = 0; i < 900 && agent.stats.hunger.current < 90; i++) world.update(0.1);
  assert.equal(agent.room, cafeteria);
  assert.ok(agent.stats.hunger.current > 90);
  assert.equal(state.open, 1);
  assert.equal(state.panelBroken, true, 'prying does not repair the panel');
  assert.equal(state.stuckOpen, true);
  state.repairPanel();
  world.update(10);
  assert.equal(state.open, 0, 'a repaired panel closes the door again');
});

test('prying never bypasses clearance or a broken door leaf', (t) => {
  for (const [clearance, breakLeaf] of [[4, false], [1, true]]) {
    const { world, agent, state } = jammedSetup(t, clearance);
    if (breakLeaf) state.break();
    setNeed(agent, 'hunger', 0);
    assert.equal(findNeedSource(agent, world, 'hunger', { forcing: true }), undefined);
    assert.equal(planNeeds(agent, world), undefined);
    t.mock.restoreAll();
  }
});

test('depleted staff with no route at all pry any jammed exit, but never a cell door', (t) => {
  const { world, agent, state } = jammedSetup(t, 1, { outside: true });
  setNeed(agent, 'thirst', 0);
  assert.match(planNeeds(agent, world)[0].activity, /Prying open the north door/);
  state.pry(1);
  assert.equal(planNeeds(agent, world), undefined, 'an already pried door needs no more prying');
  t.mock.restoreAll();
  const cell = jammedSetup(t, 1, { outside: true, cell: true });
  setNeed(cell.agent, 'thirst', 0);
  assert.equal(planNeeds(cell.agent, cell.world), undefined);
});
