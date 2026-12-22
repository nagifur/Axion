import assert from 'node:assert/strict';
import test from 'node:test';
import { Creature } from '../src/lib/sim/actors/creature.ts';
import { planCreatureCare } from '../src/lib/sim/actors/creatureCare.ts';
import { CREATURE_CARE } from '../src/lib/sim/actors/creatureCareTuning.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { wait } from '../src/lib/sim/actors/tasks.ts';
import { planRepair } from '../src/lib/sim/facility/repairs.ts';
import { seededRandom, setRandomSource } from '../src/lib/sim/random.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { VORE_TUNING } from '../src/lib/sim/vore/vore.ts';
import { World } from '../src/lib/sim/world.ts';

const staff = (position, accessLevel = 3, vorePreference = ['None']) => toSimCharacter({ id: position, data: {
  title: position, position, species: 'Human', height: '1.7 m', accessLevel, employeeID: 1,
  positiveTraits: [], negativeTraits: [], vorePreference,
} });
const flat = (props = []) => new Room({
  id: 'cell', name: 'Cell', camera: 'cell', level: 3, width: 240, height: 160, containmentCell: true,
  nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props, links: {},
});
const placed = (type, x) => ({ type, asset: type, x, y: 20, w: 40, h: 40, flip: false });

function fixture(t, rooms) {
  setRandomSource(seededRandom(42));
  t.after(() => setRandomSource(null));
  const world = new World({ rooms, roster: [], creatureRoster: [], now: () => new Date(2026, 0, 1, 12) });
  world.arrive = () => undefined;
  return world;
}

function resident(world, room, at, containmentClass = 'Safe', vorePreference = ['None']) {
  const beast = new Creature(toSimCreature({ id: 'test-creature', data: {
    title: 'Test creature', nickname: 'Test creature', containmentClass, type: 'Creature',
    species: 'Lizard', height: '4 m', vorePreference,
  } }), room);
  beast.reposition(room, at);
  world.creatures.push(beast);
  return beast;
}

function until(world, predicate, limit, message) {
  for (let i = 0; i < limit * 10; i++) {
    if (predicate()) return;
    world.update(0.1);
  }
  assert.ok(predicate(), `${message} at ${world.time.toFixed(1)}s`);
}

test('creatures finish the right serving at the station; interrupted use spends nothing', (t) => {
  const room = flat([placed('creature_feeder', 25), placed('creature_drinker', 155)]);
  const world = fixture(t, [room]);
  const [food, water] = room.props;
  const beast = resident(world, room, { x: 70, y: 100 });
  beast.stats.hunger.current = 18;
  beast.stats.thirst.current = 12;

  until(world, () => water.look === 'occupied', 12, 'creature reaches its more depleted need first');
  assert.equal(water.stock, water.stockCapacity);
  assert.equal(water.dispense(), null, 'the creature source never creates staff items');
  beast.held = true;
  world.update(0.1);
  assert.equal(water.look, undefined);
  assert.equal(water.stock, water.stockCapacity);
  assert.ok(beast.statuses.has('thirsty'));

  beast.held = false;
  until(world, () => water.stock < water.stockCapacity, 12, 'creature retries after it is released');
  assert.ok(beast.stats.thirst.current > 99 && !beast.statuses.has('thirsty'));
  assert.equal(food.stock, food.stockCapacity);
  until(world, () => food.stock < food.stockCapacity, 15, 'creature follows up with food');
  assert.ok(beast.stats.hunger.current > 99 && !beast.statuses.has('hungry'));
  assert.equal(water.stock, water.stockCapacity - 1);
  assert.equal(food.stock, food.stockCapacity - 1);
});

test('the last serving is atomic and breaking a station clears its active look without spending stock', (t) => {
  const room = flat([placed('creature_drinker', 50)]);
  const world = fixture(t, [room]);
  const [water] = room.props;
  t.mock.method(water, 'breakable', () => true, { getter: true });
  while (water.stock > 1) water.takeCreatureServing();
  const at = water.standPoint(room);
  const first = resident(world, room, at);
  const second = resident(world, room, at);
  first.stats.thirst.current = second.stats.thirst.current = 12;

  until(world, () => water.look === 'occupied', 4, 'both creatures can try to use the station');
  assert.equal(water.break(), true);
  world.update(0.1);
  water.repair();
  assert.equal(water.look, undefined);
  assert.equal(water.stock, 1);
  until(world, () => water.empty, 8, 'exactly one creature claims the last serving');
  assert.equal([first, second].filter((beast) => beast.stats.thirst.current > 99).length, 1);
  world.update(0.1);
  assert.equal(water.look, 'empty');
});

test('caretakers use real cell clearance, restock before visits, and alternate socializing and brushing', async (t) => {
  const rooms = (await loadFacility()).map((data) => new Room(data));
  const world = fixture(t, rooms);
  const hall = world.room('level-3-heavy-containment-room');
  const cell = world.room('level-3-heavy-cell-01');
  const door = hall.doors.find((door) => door.to?.room === cell.id);
  for (const room of rooms.filter((room) => room.cell)) {
    const stations = room.props.filter((prop) => prop.kind.creatureProvision);
    assert.equal(stations.length, 2, room.id);
    assert.ok(stations.every((prop) => {
      const point = prop.standPoint(room);
      return point && prop.operating && room.canReach(room.linkedDoors[0].inside, point);
    }), `${room.id} stations can be reached from its entrance`);
  }
  const feeder = cell.props.find((prop) => prop.kind.creatureProvision?.need === 'hunger');
  while (feeder.stock > 1) feeder.takeCreatureServing();
  const beast = resident(world, cell, feeder.standPoint(cell));
  const underCleared = world.spawn(staff('Caretaker', 2), hall, door.inside);
  assert.equal(planCreatureCare(underCleared, world), undefined);
  underCleared.held = true;
  const assistant = world.spawn(staff('Caretaker Assistant'), hall, door.inside);
  assert.equal(planCreatureCare(assistant, world), undefined);
  assistant.held = true;
  const caretaker = world.spawn(staff('  cAREtaker  '), hall, door.inside);
  caretaker.setPlan(world, [wait(600, 'Routine work')]);
  caretaker.update(world, 0);
  world.update(0.1);
  assert.equal(caretaker.repairTarget?.prop, feeder, 'low stock preempts routine work');
  const coworker = world.spawn(staff('Caretaker'), hall, door.inside);
  assert.notEqual(planCreatureCare(coworker, world)?.[0].repairTarget?.prop, feeder, 'another caretaker respects the active refill claim');
  coworker.held = true;
  const logs = [];
  world.hooks.log = (text) => logs.push(text);

  until(world, () => feeder.stock === feeder.stockCapacity, 40, 'caretaker enters and restocks the cell');
  assert.equal(caretaker.room, cell);
  assert.ok(!logs.some((text) => text.includes('socialized with')));
  until(world, () => logs.some((text) => text.includes('socialized with')), 40, 'caretaker makes a social visit');
  assert.equal(beast.room, cell);
  assert.equal(planCreatureCare(caretaker, world), undefined, 'a completed visit gives the resident a break');
  world.time += CREATURE_CARE.visitInterval;
  until(world, () => logs.some((text) => text.includes('brushed')), 40, 'next completed visit is brushing');

});

test('a visit gives way to personal provisions and maintenance does not refill creature stations', (t) => {
  const room = flat([placed('creature_feeder', 120), placed('big_lunch_deposit', 20)]);
  const world = fixture(t, [room]);
  const caretaker = world.spawn(staff('Caretaker'), room, { x: 80, y: 100 });
  resident(world, room, { x: 110, y: 105 });
  until(world, () => caretaker.activity.startsWith('Socializing'), 12, 'caretaker starts the visit');
  caretaker.stats.hunger.current = 12;
  until(world, () => caretaker.meetingNeeds, 2, 'personal needs preempt the visit');
  assert.equal(caretaker.careTarget, undefined, 'the suspended visit releases its claim');
  until(world, () => caretaker.stats.hunger.current > 90, 15, 'caretaker can use normal staff food');

  const [feeder] = room.props;
  while (feeder.stock > 0) feeder.takeCreatureServing();
  const technician = world.spawn(staff('Maintenance'), room, feeder.standPoint(room));
  assert.equal(planRepair(technician, world), undefined);
  assert.equal(planCreatureCare(caretaker, world)?.[0].repairTarget?.prop, feeder);
});

test('hunt decisions make caretakers rare prey, with Class M retaining the highest risk', (t) => {
  function startsHunt(position, tier, roll) {
    const room = flat();
    const world = fixture(t, [room]);
    const beast = resident(world, room, { x: 60, y: 100 }, tier, ['Predator']);
    const prey = world.spawn(staff(position, 3, ['Prey']), room, { x: 100, y: 100 });
    assert.equal(world.vore.eligible(beast, prey), true, 'training is not immunity');
    setRandomSource(() => VORE_TUNING.huntRate.predator * roll);
    world.vore.update(1);
    return beast.activity.startsWith('Hunting');
  }
  for (const tier of ['Class M', 'Class C', 'Class S']) {
    assert.equal(startsHunt('Researcher', tier, 0.9), true);
    assert.equal(startsHunt('Caretaker', tier, 0.025), false, 'at least 40× less likely');
    assert.equal(startsHunt('Caretaker', tier, 0.0005), true, 'rare catches are still possible');
  }
  assert.equal(startsHunt('Caretaker', 'Class M', 0.01), true);
  assert.equal(startsHunt('Caretaker', 'Class C', 0.01), false);
  assert.equal(startsHunt('Caretaker', 'Class C', 0.002), true);
  assert.equal(startsHunt('Caretaker', 'Class S', 0.002), false);
  assert.equal(startsHunt('Caretaker Assistant', 'Class M', 0.9), true);
});
