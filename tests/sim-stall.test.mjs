import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { dropTarget, placeActor } from '../src/lib/sim/monitoring/agentDrag.ts';
import { Creature } from '../src/lib/sim/actors/creature.ts';
import { Item } from '../src/lib/sim/items/item.ts';
import { AGENT_ACTIVITIES } from '../src/lib/sim/actors/agentActivities.ts';
import { freeStandingSlots, planPropTrip, useProp, useStandingProp } from '../src/lib/sim/props/propUse.ts';
import { setRandomSource } from '../src/lib/sim/random.ts';
import { Remains } from '../src/lib/sim/vore/remains.ts';
import { planDisposal } from '../src/lib/sim/vore/remainsDisposal.ts';
import { Renderer } from '../src/lib/sim/rendering/render.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { stepTowardCreatureRoom, stepTowardRoom } from '../src/lib/sim/facility/routing.ts';
import { propFrame, propCellOccupancy } from '../src/lib/sim/rendering/sprites.ts';
import { wait } from '../src/lib/sim/actors/tasks.ts';
import { WET_SECONDS } from '../src/lib/sim/actors/statusEffects.ts';
import { VORE_TYPES } from '../src/lib/sim/vore/voreTypes.ts';
import { World } from '../src/lib/sim/world.ts';
import sharp from 'sharp';

afterEach(() => setRandomSource(null));

const person = (id, vore = ['None'], height = '1.7 m') => toSimCharacter({ id, data: {
  title: id, position: 'Researcher', species: 'Human', height, accessLevel: 3, employeeID: 1,
  positiveTraits: [], negativeTraits: [], vorePreference: vore,
} });
const beast = (id) => toSimCreature({ id, data: {
  title: id, nickname: id, containmentClass: 'Safe', type: 'Creature', species: 'Lizard',
  height: '6 m', vorePreference: ['Predator'],
} });
const stall = (x, y = 30) => ({ type: 'stall', asset: 'stall', x, y, w: 48, h: 48, flip: false, brokenLook: true });

function room(id, props = []) {
  return new Room({
    id, name: id, camera: id, level: 0, width: 240, height: 160,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props, links: {},
  });
}

function setup(location, ...extraRooms) {
  setRandomSource(() => 0.99);
  const world = new World({ rooms: [location, ...extraRooms], roster: [], creatureRoster: [] });
  world.arrive = () => undefined;
  return world;
}

function advanceUntil(world, condition, limit = 1000) {
  for (let i = 0; i < limit && !condition(); i++) world.update(0.1);
  assert.ok(condition(), `condition not reached in ${limit / 10} simulation seconds`);
}

function onlyBathroomActivity(t) {
  const saved = [...AGENT_ACTIVITIES];
  const activity = saved.find(({ id }) => id === 'use-occupiable-prop');
  AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, activity);
  t.after(() => AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...saved));
}

test('staff autonomously reach the real restroom, disappear in a stall, and emerge', async (t) => {
  onlyBathroomActivity(t);
  const facility = await loadFacility();
  const hall = new Room(facility.find(({ id }) => id === 'level-1-east-corridor'));
  const restroom = new Room(facility.find(({ id }) => id === 'public-restroom'));
  const world = new World({ rooms: [hall, restroom], roster: [] });
  world.arrive = () => undefined;
  setRandomSource(() => 0.99);
  const entrance = hall.doors.find(({ id }) => id === 'north-2');
  const agent = world.spawn(person('staff'), hall, entrance.inside);
  advanceUntil(world, () => !!agent.insideProp, 1500);

  const prop = agent.insideProp;
  assert.equal(agent.room, restroom);
  assert.equal(prop.occupant, agent);
  assert.equal(prop.look, 'occupied');
  assert.equal(agent.exposed, false);
  assert.equal(agent.draggable, false);
  assert.equal(agent.busy, true);
  assert.ok(world.agentsIn(restroom).includes(agent), 'hidden occupants remain in the simulation');
  const renderer = Object.assign(Object.create(Renderer.prototype), { room: restroom });
  assert.equal(renderer.isVisible(agent, world), false);

  const { data, info } = await sharp('src/sim_assets/props/stall.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = { ...info, propCells: propCellOccupancy(info, data) };
  assert.equal(propFrame('stall', image, world.time, prop.look).y, 288);
  advanceUntil(world, () => !agent.insideProp);
  assert.equal(prop.occupant, undefined);
  assert.equal(prop.look, undefined);
  assert.equal(renderer.isVisible(agent, world), true);
});

test('competing staff use separate stalls and interrupted or broken occupancy is released', (t) => {
  onlyBathroomActivity(t);
  const washroom = room('washroom', [stall(35), stall(135)]);
  const world = setup(washroom);
  const first = world.spawn(person('first'), washroom, { x: 65, y: 95 });
  const second = world.spawn(person('second'), washroom, { x: 65, y: 95 });
  first.setPlan(world, planPropTrip(first, world));
  second.setPlan(world, planPropTrip(second, world));
  advanceUntil(world, () => !!first.insideProp && !!second.insideProp);
  assert.notEqual(first.insideProp, second.insideProp);

  const occupied = first.insideProp;
  first.setPlan(world, [wait(30, 'Interrupted')]);
  assert.equal(occupied.occupant, undefined);
  assert.equal(first.insideProp, undefined);
  const broken = second.insideProp;
  broken.break();
  world.update(0.1);
  assert.equal(second.insideProp, undefined);
  assert.equal(broken.occupant, undefined);
  assert.equal(broken.look, 'broken');
});

test('a voluntary stall trip survives an elevator journey to another floor', (t) => {
  onlyBathroomActivity(t);
  const floor = (id, level, props = []) => new Room({
    id, name: id, camera: id, level, width: 240, height: 160,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [
      { id: 'elevator', kind: 'elevator', bounds: { x: 100, y: 15, w: 40, h: 40 },
        threshold: { x: 120, y: 67 }, base: { x: 120, y: 55 } },
    ] }, elevator: { shaft: 'staff', big: false }, props, links: {},
  });
  const lobby = floor('lobby', 0);
  const washroom = floor('washroom', 1, [stall(35)]);
  setRandomSource(() => 0.99);
  const world = new World({ rooms: [lobby, washroom], roster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(person('staff'), lobby, { x: 60, y: 100 });
  advanceUntil(world, () => !!agent.insideProp, 2000);
  assert.equal(agent.room, washroom);
  assert.equal(agent.insideProp, washroom.props[0]);
});

test('dragging staff onto a free stall uses it and occupied stalls reject another drop', () => {
  const washroom = room('washroom', [stall(40)]);
  const world = setup(washroom);
  const agent = world.spawn(person('staff'), washroom, { x: 40, y: 120 });
  const prop = washroom.props[0];
  const target = dropTarget(world, agent, { x: 55, y: 50 }, null, prop);
  assert.equal(target.label, 'Use stall');
  assert.equal(placeActor(world, agent, target), true);
  world.update(0.1);
  assert.equal(prop.occupant, agent);
  const other = world.spawn(person('other'), washroom, { x: 140, y: 120 });
  assert.match(dropTarget(world, other, { x: 55, y: 50 }, null, prop).label, /occupied/);
  agent.statuses.apply('dead');
  world.update(0.1);
  assert.equal(prop.occupant, undefined);
  assert.equal(agent.insideProp, undefined);
});

const bathtub = (flip = false) => ({
  type: 'big_bathtub', asset: 'big_bathtub', x: 20, y: 0, w: 192, h: 192, flip, brokenLook: true,
  artBounds: { x: 30, y: 25, w: 120, h: 115 },
});

test('staff autonomously enter a bathtub, bathe while hidden, and stay wet longer than handwashing', (t) => {
  onlyBathroomActivity(t);
  const washroom = room('washroom', [bathtub()]);
  const world = setup(washroom);
  const prop = washroom.props[0];
  const agent = world.spawn(person('bather'), washroom, { x: 210, y: 120 });
  const renderer = Object.assign(Object.create(Renderer.prototype), { room: washroom });
  world.update(0.1);
  assert.equal(agent.statuses.has('wet'), false, 'approaching the bathtub does not wet the agent');
  advanceUntil(world, () => !!agent.insideProp);
  assert.equal(agent.insideProp, prop);
  assert.equal(prop.occupant, agent);
  assert.equal(prop.look, 'occupied');
  assert.equal(renderer.isVisible(agent, world), false);
  assert.equal(agent.activity, 'Taking a bath');
  assert.equal(agent.statuses.has('wet'), true);

  world.update(19);
  assert.equal(agent.insideProp, prop, 'bathing takes longer than a stall visit');
  assert.equal(agent.statuses.get('wet').remaining, 60, 'wet refreshes throughout bathing');
  advanceUntil(world, () => !agent.insideProp);
  assert.equal(prop.occupant, undefined);
  assert.equal(renderer.isVisible(agent, world), true);
  agent.setPlan(world, [wait(100, 'Finished bathing')]);
  world.update(WET_SECONDS);
  assert.equal(agent.statuses.has('wet'), true, 'bathers remain wet after handwashing would dry');
  world.update(60 - WET_SECONDS - 0.01);
  assert.equal(agent.statuses.has('wet'), true);
  world.update(0.02);
  assert.equal(agent.statuses.has('wet'), false);
});

test('bathtub drops respect mirroring, exclude other users, and release interrupted occupancy', () => {
  for (const ending of ['completion', 'death', 'breakage', 'removal', 'interruption']) {
    const washroom = room('washroom', [bathtub(true)]);
    const world = setup(washroom);
    const prop = washroom.props[0];
    const agent = world.spawn(person('bather'), washroom, { x: 40, y: 120 });
    const other = world.spawn(person('other'), washroom, { x: 210, y: 120 });
    other.setPlan(world, [wait(100)]);
    const target = dropTarget(world, agent, { x: 100, y: 80 }, null, prop);
    assert.equal(target.label, 'Use big_bathtub');
    assert.equal(placeActor(world, agent, target), true);
    world.update(0.1);
    assert.equal(agent.insideProp, prop, ending);
    assert.equal(agent.facing, 'right', 'flipped bathtubs are entered from the left');
    assert.equal(agent.statuses.get('wet').remaining, 60);
    assert.match(dropTarget(world, other, { x: 100, y: 80 }, null, prop).label, /occupied/);
    if (ending === 'death') agent.statuses.apply('dead');
    if (ending === 'breakage') prop.break();
    if (ending === 'removal') washroom.setProps([]);
    if (ending === 'interruption') agent.setPlan(world, [wait(100)]);
    world.update(ending === 'completion' ? 40 : 0.1);
    assert.equal(agent.insideProp, undefined, ending);
    assert.equal(prop.occupant, undefined, ending);
    assert.equal(agent.statuses.has('wet'), true, ending);
  }
});

test('three staff visibly use distinct bottom-side sink slots; a fourth cannot claim one', () => {
  const washroom = room('washroom', [{
    type: 'big_sink_f', asset: 'big_sink_f', x: 25, y: 10, w: 192, h: 96, flip: true, brokenLook: true,
    artBounds: { x: 16, y: 12, w: 150, h: 55 },
  }]);
  const world = setup(washroom);
  const prop = washroom.props[0];
  const users = Array.from({ length: 4 }, (_, i) =>
    world.spawn(person(`staff-${i}`), washroom, { x: 110, y: 125 }));
  users[3].setPlan(world, [{ ...wait(100, 'Waiting'), interruptible: false }]);
  const slots = freeStandingSlots(prop, washroom);
  assert.equal(slots.length, 3);
  for (const user of users.slice(0, 3)) {
    user.setPlan(world, planPropTrip(user, world, { room: washroom, prop }));
  }
  world.update(0.1);
  assert.deepEqual(freeStandingSlots(prop, washroom), []);
  assert.equal(planPropTrip(users[3], world), undefined);
  const target = dropTarget(world, users[3], prop.bounds, null, prop);
  assert.equal(target.kind, 'invalid');
  advanceUntil(world, () => users.slice(0, 3).every((user) => user.statuses.has('wet')));
  const renderer = Object.assign(Object.create(Renderer.prototype), { room: washroom });
  assert.equal(new Set(users.slice(0, 3).map((user) => user.x)).size, 3);
  for (const user of users.slice(0, 3)) {
    assert.ok(user.y >= prop.bounds.y + prop.bounds.h);
    assert.equal(user.facing, 'back');
    assert.equal(user.insideProp, undefined);
    assert.equal(renderer.isVisible(user, world), true);
  }
  assert.equal(prop.look, 'occupied', 'standing use selects the in-use look, if drawn');
  for (const user of users) user.setPlan(world, [wait(100, 'Finished')]);
  assert.equal(freeStandingSlots(prop, washroom).length, 3);
  assert.equal(prop.look, undefined);
  world.update(WET_SECONDS - 0.01);
  assert.equal(users[0].statuses.has('wet'), true);
  world.update(0.01);
  assert.equal(users[0].statuses.has('wet'), false);
});

test('sink approach reservations survive a temporary interruption and release when the plan is cancelled', () => {
  const washroom = room('washroom', [{
    type: 'big_sink_f', asset: 'big_sink_f', x: 25, y: 10, w: 192, h: 96, flip: false,
  }]);
  const world = setup(washroom);
  const prop = washroom.props[0];
  const agent = world.spawn(person('staff'), washroom, { x: 100, y: 150 });
  agent.setPlan(world, [useStandingProp(prop)]);
  assert.equal(freeStandingSlots(prop, washroom).length, 3, 'queued use does not reserve a slot');
  world.update(0.1);
  const available = freeStandingSlots(prop, washroom);
  assert.equal(available.length, 2);
  assert.equal(agent.statuses.has('wet'), false, 'walking toward a sink does not wet the actor');
  agent.interrupt(world, wait(0.1, 'Interrupted'));
  world.update(0.1);
  world.update(0.1);
  assert.deepEqual(freeStandingSlots(prop, washroom), available, 'resuming reuses the same reservation');
  agent.interrupt(world, wait(5, 'Interrupted again'));
  agent.setPlan(world, [wait(100)]);
  assert.equal(freeStandingSlots(prop, washroom).length, 3, 'cancelling suspended use releases its slot too');
});

test('sink drops wash hands and release slots on completion, death, breakage, removal or interruption', () => {
  for (const ending of ['completion', 'death', 'breakage', 'removal', 'interruption']) {
    const washroom = room('washroom', [{
      type: 'big_sink_f', asset: 'big_sink_f', x: 25, y: 10, w: 192, h: 96, flip: false, brokenLook: true,
    }]);
    const world = setup(washroom);
    const prop = washroom.props[0];
    const agent = world.spawn(person('staff'), washroom, { x: 100, y: 125 });
    const target = dropTarget(world, agent, { x: 100, y: 50 }, null, prop);
    assert.equal(target.label, 'Use big_sink_f');
    assert.equal(placeActor(world, agent, target), true);
    world.update(0.1);
    assert.equal(agent.statuses.has('wet'), true);
    assert.equal(freeStandingSlots(prop, washroom).length, 2);
    if (ending === 'death') agent.statuses.apply('dead');
    if (ending === 'breakage') prop.break();
    if (ending === 'removal') washroom.setProps([]);
    if (ending === 'interruption') agent.setPlan(world, [wait(100)]);
    // Check release in the same tick, before the next idle plan can reserve the sink again.
    world.update(ending === 'completion' ? 5 : 0.1);
    prop.repair();
    if (ending === 'removal') washroom.props.push(prop);
    assert.equal(freeStandingSlots(prop, washroom).length, 3, ending);
  }
});

test('real restroom sink exposes three reachable bottom-side slots', async () => {
  const facility = await loadFacility();
  const washroom = new Room(facility.find(({ id }) => id === 'public-restroom'));
  const prop = washroom.props.find(({ type }) => type === 'big_sink_f');
  const slots = freeStandingSlots(prop, washroom);
  assert.equal(slots.length, 3);
  for (const { point } of slots) {
    assert.ok(point.y >= prop.bounds.y + prop.bounds.h);
    assert.equal(washroom.canReach(washroom.doors[0].inside, point), true);
  }
});

test('a hidden occupant and swallowed passengers have no sprites and cannot be targeted by actors', () => {
  const washroom = room('washroom', [stall(40)]);
  const world = setup(washroom);
  const predator = world.spawn(person('pred', ['Predator'], '6 m'), washroom, { x: 64, y: 100 });
  const prey = world.spawn(person('prey', ['Prey']), washroom, { x: 66, y: 100 });
  assert.equal(world.vore.swallow(predator, prey, 'oral'), true);
  const target = dropTarget(world, predator, { x: 55, y: 50 }, null, washroom.props[0]);
  assert.equal(placeActor(world, predator, target), true);
  world.update(0.1);
  const renderer = Object.assign(Object.create(Renderer.prototype), { room: washroom });
  assert.equal(renderer.isVisible(predator, world), false);
  assert.equal(renderer.isVisible(prey, world), false);
  const other = world.spawn(person('other', ['Predator'], '15 m'), washroom, { x: 65, y: 100 });
  assert.equal(world.vore.eligible(other, predator), false);
  assert.equal(world.findChatPartner(other), undefined);
});

for (const kind of ['staff', 'creature']) {
  test(`${kind} flushes absorbed remains privately even with a witness in the restroom`, () => {
    const washroom = room('washroom', [stall(40)]);
    const world = setup(washroom);
    const predator = kind === 'staff'
      ? world.spawn(person('pred', ['Predator'], '6 m'), washroom, { x: 64, y: 100 })
      : new Creature(beast('pred'), washroom);
    if (predator instanceof Creature) {
      predator.x = 64;
      predator.y = 100;
      world.creatures.push(predator);
    }
    const prey = world.spawn(person('prey', ['Prey']), washroom, { x: 66, y: 100 });
    const item = Item.create('can');
    prey.receiveItem(item);
    assert.equal(world.vore.swallow(predator, prey, 'oral'), true);
    prey.statuses.apply('bones');
    world.update(0.1);
    const remains = predator.vore.remains[0];
    remains.wait = 0;
    const witness = world.spawn(person('witness'), washroom, { x: 170, y: 100 });
    witness.setPlan(world, [wait(100, 'Watching')]);
    advanceUntil(world, () => !!predator.insideProp);
    assert.equal(predator.insideProp, washroom.props[0]);
    assert.equal(predator.exposed, false);
    assert.equal(world.particles.in(washroom).length, 0);
    assert.ok(predator.vore.remains.includes(remains));
    advanceUntil(world, () => !predator.vore.remains.includes(remains));
    assert.deepEqual(washroom.remains, []);
    assert.equal(world.particles.in(washroom).length, 0, 'release particles stay inside the stall');
    assert.ok(washroom.items.includes(item), 'belongings still scatter beside the stall');
    assert.equal(prey.vore.ownRemains, null);
    assert.equal(world.vore.consumed.has('prey'), true, 'flushing does not respawn consumed prey');
    assert.equal(prey.statuses.remove('bones'), true);
    assert.equal(prey.removed, true, 'a flushed pile cannot restore its former owner');
  });
}

test('staff carry remains through the real restroom door and flush them despite other occupants', async () => {
  const facility = await loadFacility();
  const hall = new Room(facility.find(({ id }) => id === 'level-1-east-corridor'));
  const washroom = new Room(facility.find(({ id }) => id === 'public-restroom'));
  const world = new World({ rooms: [hall, washroom], roster: [] });
  world.arrive = () => undefined;
  setRandomSource(() => 0.99);
  const entrance = hall.doors.find(({ id }) => id === 'north-2');
  const predator = world.spawn(person('pred', ['Predator'], '6 m'), hall, entrance.inside);
  const prey = world.spawn(person('prey', ['Prey']), hall, entrance.inside);
  assert.equal(world.vore.swallow(predator, prey, 'oral'), true);
  prey.statuses.apply('bones');
  world.update(0.1);
  const remains = predator.vore.remains[0];
  remains.wait = 0;
  const witness = world.spawn(person('witness'), washroom, washroom.nearestWalkable({ x: 350, y: 180 }));
  witness.setPlan(world, [wait(100, 'Watching')]);

  advanceUntil(world, () => !!predator.insideProp, 1500);
  assert.equal(predator.room, washroom);
  assert.ok(predator.vore.remains.includes(remains));
  advanceUntil(world, () => !predator.vore.remains.includes(remains));
  assert.deepEqual(washroom.remains, []);
  assert.deepEqual(hall.remains, []);
});

for (const kind of ['staff', 'creature']) {
  test(`${kind} keeps remains and releases the stall when it is removed during disposal`, () => {
    const washroom = room('washroom', [stall(40)]);
    const world = setup(washroom);
    const predator = kind === 'staff'
      ? world.spawn(person('pred', ['Predator'], '6 m'), washroom, { x: 64, y: 100 })
      : new Creature(beast('pred'), washroom);
    if (predator instanceof Creature) {
      predator.x = 64;
      predator.y = 100;
      world.creatures.push(predator);
    }
    const prey = world.spawn(person('prey', ['Prey']), washroom, { x: 66, y: 100 });
    assert.equal(world.vore.swallow(predator, prey, 'oral'), true);
    prey.statuses.apply('bones');
    world.update(0.1);
    const remains = predator.vore.remains[0];
    remains.wait = 0;
    advanceUntil(world, () => !!predator.insideProp);
    const prop = predator.insideProp;
    washroom.setProps([]);
    world.update(0.1);
    assert.equal(predator.insideProp, undefined);
    assert.equal(prop.occupant, undefined);
    assert.ok(predator.vore.remains.includes(remains));
    assert.deepEqual(washroom.remains, []);
  });
}

test('unreachable or occupied stalls fall back to ordinary disposal', () => {
  for (const kind of ['staff', 'creature']) {
    const hall = room('hall');
    const inaccessible = new Room({
      id: 'washroom', name: 'washroom', camera: 'washroom', level: 0, width: 240, height: 160, restroom: true,
      nav: {
        floor: Array.from({ length: 160 }, () => [0, 100, 140, 240]),
        floorAreas: [Array.from({ length: 160 }, () => [0, 100]), Array.from({ length: 160 }, () => [140, 240])],
        exits: [{ id: 'west', kind: 'door', side: 'west', bounds: { x: 0, y: 30, w: 20, h: 80 },
          threshold: { x: 25, y: 100 }, base: { x: 5, y: 100 } }],
      },
      props: [stall(155)], links: { west: { room: 'hall', door: 'east' } },
    });

    const withDoor = new Room({
      id: hall.id, name: hall.name, camera: hall.camera, level: 0, width: 240, height: 160,
      nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [
        { id: 'east', kind: 'door', side: 'east', bounds: { x: 220, y: 30, w: 20, h: 80 },
          threshold: { x: 215, y: 100 }, base: { x: 235, y: 100 } },
      ] }, props: [], links: { east: { room: 'washroom', door: 'west' } },
    });
    const world = setup(withDoor, inaccessible);
    const actor = kind === 'staff'
      ? world.spawn(person('pred'), withDoor, { x: 80, y: 100 })
      : new Creature(beast('pred'), withDoor);
    if (actor instanceof Creature) {
      actor.x = 80;
      actor.y = 100;
      world.creatures.push(actor);
    }
    const prey = world.spawn(person('prey'), withDoor, { x: 80, y: 100 });
    world.removeFromCamera(prey);
    const outcome = VORE_TYPES.oral.outcomes.at(-1);
    const remains = new Remains({ actor: prey, type: 'oral', form: outcome.remains, disposal: outcome.disposal, items: [], wait: 0 });
    actor.vore.remains.push(remains);
    const route = (destination, point) => actor instanceof Creature
      ? stepTowardCreatureRoom(world, actor, destination, point)
      : stepTowardRoom(world, actor, destination, point);
    assert.equal(route(inaccessible, inaccessible.props[0].standPoint(inaccessible)), undefined);
    const destination = planDisposal(actor, world, route);
    assert.equal(destination.kind, 'travel', 'the restroom itself is still a valid private fallback');

    withDoor.setProps([stall(40)]);
    const local = withDoor.props[0];
    const other = world.spawn(person('other'), withDoor, local.standPoint(withDoor));
    assert.equal(local.enter(other), true);
    const fallback = planDisposal(actor, world, () => undefined);
    assert.equal(fallback.kind, 'place');
    assert.equal(fallback.prop, undefined);
    local.leave(other);
  }
});

for (const kind of ['staff', 'creature']) {
  test(`${kind} leaves visible remains when the only stall stays occupied`, () => {
    const washroom = room('washroom', [stall(40)]);
    const world = setup(washroom);
    const prop = washroom.props[0];
    const occupant = world.spawn(person('occupant'), washroom, prop.standPoint(washroom));
    occupant.setPlan(world, [useProp(prop, 120, 'Using the bathroom')]);
    world.update(0.1);
    const predator = kind === 'staff'
      ? world.spawn(person('pred'), washroom, { x: 120, y: 100 })
      : new Creature(beast('pred'), washroom);
    if (predator instanceof Creature) {
      predator.x = 120;
      predator.y = 100;
      world.creatures.push(predator);
    }
    const prey = world.spawn(person('prey'), washroom, { x: 120, y: 100 });
    world.removeFromCamera(prey);
    const outcome = VORE_TYPES.oral.outcomes.at(-1);
    const remains = new Remains({ actor: prey, type: 'oral', form: outcome.remains, disposal: outcome.disposal, items: [], wait: 0 });
    predator.vore.remains.push(remains);
    advanceUntil(world, () => washroom.remains.includes(remains));
    assert.equal(prop.occupant, occupant);
    assert.equal(predator.vore.remains.includes(remains), false);
  });
}
