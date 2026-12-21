import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectWorld, MAX_PARTICLES } from '../../scripts/sim-stress-invariants.mjs';
import { random, setRandomSource, withRandomSource } from '../../src/lib/sim/random.ts';

function fixture(actors = []) {
  const room = { id: 'room-a', power: 'normal', spots: [], props: [], items: [], remains: [], doors: [] };
  return {
    rooms: [room],
    time: 0,
    agents: actors,
    creatures: [],
    everyone: () => actors,
    room: (id) => id === room.id ? room : undefined,
    vore: { active: [] },
    events: { activeEvents: [] },
    incidents: { active: [] },
    particles: { particles: [], in: () => [] },
    level: () => ({ activeEvents: [] }),
    room,
  };
}

function actor(id, room) {
  return {
    uid: id,
    character: { id: `person-${id}`, name: `Person ${id}` },
    room,
    x: 10,
    y: 20,
    activity: 'Waiting',
    stats: { hp: { current: 100, max: 100 } },
    vore: { contents: [], remains: [], inside: null },
    inventory: [],
    item: null,
  };
}

test('stationary valid actors are not treated as stuck or invalid', () => {
  const world = fixture();
  world.agents.push(actor(1, world.room));
  assert.deepEqual(inspectWorld(world), []);
});

test('non-finite actor positions are a hard invariant failure', () => {
  const world = fixture();
  const subject = actor(1, world.room);
  subject.x = Number.NaN;
  world.agents.push(subject);
  assert.ok(inspectWorld(world).some(({ code }) => code === 'non-finite-position'));
});

test('active actors cannot reference a room outside the current world', () => {
  const world = fixture();
  world.agents.push(actor(1, { id: 'foreign-room', props: [], spots: [] }));
  assert.ok(inspectWorld(world).some(({ code }) => code === 'invalid-room-reference'));
});

test('exclusive seat reservations cannot be shared', () => {
  const world = fixture();
  const prop = {};
  const spot = { id: 'seat-a', prop };
  world.room.props.push(prop);
  world.room.spots.push(spot);
  const first = actor(1, world.room);
  const second = actor(2, world.room);
  first.spot = second.spot = spot;
  world.agents.push(first, second);
  assert.ok(inspectWorld(world).some(({ code }) => code === 'duplicate-seat-reservation'));
});

test('removed actors still exposed in active collections are a hard failure', () => {
  const world = fixture();
  const subject = actor(1, world.room);
  subject.removed = true;
  world.agents.push(subject);
  assert.ok(inspectWorld(world).some(({ code }) => code === 'removed-actor-active'));
});

test('the same actor cannot be registered twice', () => {
  const world = fixture();
  const subject = actor(1, world.room);
  world.agents.push(subject, subject);
  assert.ok(inspectWorld(world).some(({ code }) => code === 'duplicate-actor-registration'));
});

test('an item cannot be owned by a room and an actor at once', () => {
  const world = fixture();
  const subject = actor(1, world.room);
  const item = { x: 0, y: 0, w: 8, h: 8 };
  subject.item = item;
  world.room.items.push(item);
  world.agents.push(subject);
  assert.ok(inspectWorld(world).some(({ code }) => code === 'duplicate-item-ownership'));
});

test('particle collections respect the simulation hard cap', () => {
  const world = fixture();
  world.particles.particles = Array.from({ length: MAX_PARTICLES + 1 }, () => ({}));
  assert.ok(inspectWorld(world).some(({ code }) => code === 'particle-pool-overflow'));
});

test('temporary random sources restore the previous source even when a scenario throws', () => {
  setRandomSource(() => 0.25);
  try {
    assert.throws(() => withRandomSource(() => 0.75, () => {
      assert.equal(random(), 0.75);
      throw new Error('scenario failed');
    }), /scenario failed/);
    assert.equal(random(), 0.25);
  } finally {
    setRandomSource(null);
  }
});
