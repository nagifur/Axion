import assert from 'node:assert/strict';
import test from 'node:test';
import { EventListeners } from '../src/lib/sim/monitoring/monitorDom.ts';
import { followCameraRoom, followCameraTarget } from '../src/lib/sim/monitoring/monitorFollow.ts';
import { bindSelection } from '../src/lib/sim/monitoring/monitorSelection.ts';
import { Remains } from '../src/lib/sim/vore/remains.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { World } from '../src/lib/sim/world.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { VORE_TYPES } from '../src/lib/sim/vore/voreTypes.ts';

const staff = (id) => ({
  id, name: id, href: '/', tint: '#fff', scale: 1, accessLevel: 'Admin',
  traits: [], weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
});

test('following staff tracks room changes and waits for elevator arrival', async () => {
  const from = new Room(await loadRoom('level-0-main-entrance'));
  const to = new Room(await loadRoom('level-3-main-entrance'));
  const world = new World({ rooms: [from, to], roster: [] });
  world.arrive = () => undefined;
  const agent = world.spawn(staff('followed'), from, from.randomFloorPoint());
  assert.equal(followCameraRoom(world, agent), from);
  assert.equal(followCameraTarget(world, agent).subject, agent);

  agent.room = to;
  assert.equal(followCameraRoom(world, agent), to);
  agent.room = from;
  world.elevatorDeparted(agent, to);
  assert.equal(agent.room, to, 'destination is set before the ride completes');
  assert.equal(followCameraRoom(world, agent), null);
  for (let i = 0; i < 200 && world.isRiding(agent); i++) world.update(0.1);
  assert.equal(world.isRiding(agent), false);
  assert.equal(followCameraRoom(world, agent), to);

  world.remove(agent, 'door');
  assert.equal(followCameraRoom(world, agent), null);
});

test('following a creature uses its current camera and waits while it is absent', () => {
  const room = (id, cell = false) => new Room({
    id, name: id, camera: id, level: 3, width: 240, height: 160, containmentCell: cell,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props: [], links: {},
  });
  const home = room('cell', true);
  const hall = room('hall');
  const creature = toSimCreature({
    id: 'creature.md',
    data: { title: 'Creature', nickname: 'Test', containmentClass: 'Containment', type: 'Creature', species: 'Test' },
  });
  const world = new World({ rooms: [home, hall], roster: [], creatureRoster: [creature] });
  const [actor] = world.creatures;
  assert.equal(followCameraRoom(world, actor), home);
  assert.equal(followCameraTarget(world, actor).subject, actor);
  actor.room = hall;
  assert.equal(followCameraRoom(world, actor), hall);
  actor.escaped = true;
  assert.equal(followCameraRoom(world, actor), null);
  world.recontain(actor);
  assert.equal(followCameraRoom(world, actor), home);
  actor.away = true;
  assert.equal(followCameraRoom(world, actor), null);
  actor.away = false;
  assert.equal(followCameraRoom(world, actor), home);
});

test('following held remains waits for elevator arrival and stays with the pile when its carrier leaves', async () => {
  const from = new Room(await loadRoom('level-0-main-entrance'));
  const to = new Room(await loadRoom('level-3-main-entrance'));
  const world = new World({ rooms: [from, to], roster: [] });
  world.arrive = () => undefined;
  const carrier = world.spawn(staff('carrier'), from, from.randomFloorPoint());
  const prey = world.spawn(staff('prey'), from, from.randomFloorPoint());
  prey.removed = true;
  world.removeFromCamera(prey);
  const pile = new Remains({
    actor: prey, type: 'oral', form: 'bones', disposal: VORE_TYPES.oral.outcomes[0].disposal, items: [], wait: 600,
  });
  carrier.vore.remains.push(pile);
  assert.equal(followCameraRoom(world, prey), from);
  assert.equal(followCameraTarget(world, prey).subject, carrier);

  world.elevatorDeparted(carrier, to);
  assert.equal(world.agents.includes(carrier), false, 'the carrier is only in the elevator roster');
  assert.equal(followCameraRoom(world, prey), null);
  for (let i = 0; i < 200 && world.isRiding(carrier); i++) world.update(0.1);
  assert.equal(world.isRiding(carrier), false);
  assert.equal(followCameraRoom(world, prey), to);

  world.remove(carrier, 'door');
  assert.ok(to.remains.includes(pile));
  assert.equal(followCameraRoom(world, prey), to, 'the remains stay on camera after the carrier departs');
  assert.equal(followCameraTarget(world, prey).subject, pile);
});

test('zoom follows swallowed passengers through their carrier rather than stale prey coordinates', async () => {
  const room = new Room(await loadRoom('level-0-main-entrance'));
  const world = new World({ rooms: [room], roster: [] });
  world.arrive = () => undefined;
  const profile = (id, role, height) => toSimCharacter({ id, data: {
    title: id, position: 'Researcher', species: 'Human', height, accessLevel: 3,
    employeeID: 1, positiveTraits: [], negativeTraits: [], vorePreference: [role],
  } });
  const predator = world.spawn(profile('predator', 'Predator', '6 m'), room, room.randomFloorPoint());
  const prey = world.spawn(profile('prey', 'Prey', '1.7 m'), room, { x: predator.x, y: predator.y });
  assert.equal(world.vore.swallow(predator, prey, 'oral'), true);
  predator.x += 100;
  assert.deepEqual(followCameraTarget(world, prey), { room, subject: predator });
});

test('following absorbed staff stops when their remains are permanently flushed', () => {
  const room = new Room({
    id: 'washroom', name: 'Washroom', camera: 'washroom', level: 0, width: 240, height: 160,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] },
    props: [{ type: 'stall', asset: 'stall', x: 40, y: 30, w: 48, h: 48, flip: false }], links: {},
  });
  const world = new World({ rooms: [room], roster: [] });
  world.arrive = () => undefined;
  const profile = (id, role, height) => toSimCharacter({ id, data: {
    title: id, position: 'Researcher', species: 'Human', height, accessLevel: 3,
    employeeID: 1, positiveTraits: [], negativeTraits: [], vorePreference: [role],
  } });
  const carrier = world.spawn(profile('carrier', 'Predator', '6 m'), room, { x: 64, y: 100 });
  const prey = world.spawn(profile('prey', 'Prey', '1.7 m'), room, { x: 66, y: 100 });
  const attributes = new Map();
  const followButton = Object.assign(new EventTarget(), {
    disabled: false,
    textContent: '',
    setAttribute(name, value) { attributes.set(name, value); },
    getAttribute(name) { return attributes.get(name) ?? null; },
  });
  const followStatus = { textContent: '' };
  const root = { querySelector: (selector) => selector.includes('toggle-follow') ? followButton : followStatus };
  const selection = bindSelection(root, world, new EventListeners(), () => {}, () => {});

  selection.select(prey);
  followButton.dispatchEvent(new Event('click'));
  assert.equal(selection.followed, prey);
  assert.equal(followButton.disabled, false);

  assert.equal(world.vore.swallow(carrier, prey, 'oral'), true);
  prey.statuses.apply('bones');
  world.update(0.1);
  assert.ok(prey.vore.ownRemains);
  assert.equal(selection.followed, prey, 'following continues while the remains exist');

  const remains = carrier.vore.remains[0];
  assert.equal(room.props[0].enter(carrier), true);
  world.vore.finishDisposal(carrier, remains, room.props[0]);
  selection.track(room, false, () => assert.fail('flushed remains have no camera target'));

  assert.equal(selection.followed, null);
  assert.equal(followStatus.textContent, '');
  assert.equal(followButton.disabled, true);
  selection.toggleFollowing(prey);
  assert.equal(selection.followed, null, 'unavailable actors cannot be followed programmatically');
});
