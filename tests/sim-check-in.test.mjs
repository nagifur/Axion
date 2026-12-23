import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { dropTarget, placeActor } from '../src/lib/sim/monitoring/agentDrag.ts';
import { AGENT_ACTIVITIES } from '../src/lib/sim/actors/agentActivities.ts';
import { checkInRefusal, planPropTrip, useStandingProp } from '../src/lib/sim/props/propUse.ts';
import { seededRandom } from '../src/lib/sim/random.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { assignRoom, ownedRoom, vacantRoom } from '../src/lib/sim/rooms/roomAssignments.ts';
import { roomTitle } from '../src/lib/sim/rooms/roomTitles.ts';
import { toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { propCellOccupancy, propFrame } from '../src/lib/sim/rendering/sprites.ts';
import { World } from '../src/lib/sim/world.ts';

const at = (hour) => new Date(2026, 0, 1, hour);
const character = (id = 'staff') => ({
  id, name: id, species: 'Human', scale: 1, accessLevel: '3', weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
});
const desk = { type: 'check_in', asset: 'check_in', x: 60, y: 0, w: 96, h: 96, flip: false, switchable: true, brokenLook: true };
const makeRoom = (id, roomType, props = []) => new Room({
  id, name: id, camera: id, level: 1, width: 240, height: 160, roomType,
  nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] },
  props: [{ type: 'light', asset: 'light', x: 0, y: 0, w: 40, h: 17, flip: false }, ...props], links: {},
});
const connect = (from, to, y) => {
  from.doors.push({ id: `to-${to.id}`, side: 'east', inside: { x: 220, y }, outside: { x: 239, y }, to: { room: to.id, door: `to-${from.id}` } });
  to.doors.push({ id: `to-${from.id}`, side: 'west', inside: { x: 20, y }, outside: { x: 0, y }, to: { room: from.id, door: `to-${to.id}` } });
};

function lobbyWithDorms(count = 2, hour = 1, extraRooms = []) {
  const lobby = makeRoom('lobby', 'recreation', [desk]);
  const dorms = Array.from({ length: count }, (_, i) => makeRoom(`dorm-${i + 1}`, 'dorm'));
  dorms.forEach((dorm, i) => connect(lobby, dorm, 120 + i * 10));
  for (const room of extraRooms) connect(room, lobby, 60);
  const world = new World({ rooms: [lobby, ...dorms, ...extraRooms], roster: [], now: () => at(hour) });
  world.arrive = () => undefined;
  return { world, lobby, dorms, prop: lobby.props.find(({ type }) => type === 'check_in') };
}

function checkInAtDesk(world, agent, prop, limit = 300) {
  agent.setPlan(world, [useStandingProp(prop)]);
  let i = 0;
  do world.update(0.1); while (++i < limit && agent.activity === 'Checking in');
  assert.notEqual(agent.activity, 'Checking in', 'the check-in finishes');
}

test('room assignments give each character at most one vacant room, in facility order', () => {
  const { world, dorms } = lobbyWithDorms(2);
  assert.equal(vacantRoom(world, 'dorm'), dorms[0]);
  assert.equal(vacantRoom(world, 'recreation'), undefined, 'only personal rooms can be assigned');
  assert.equal(assignRoom(world, 'a', 'dorm'), dorms[0]);
  assert.equal(assignRoom(world, 'a', 'dorm'), undefined, 'one room per character');
  assert.equal(ownedRoom(world, 'a'), dorms[0]);
  assert.equal(assignRoom(world, 'b', 'dorm'), dorms[1]);
  assert.equal(assignRoom(world, 'c', 'dorm'), undefined, 'no vacancies left');
  assert.equal(ownedRoom(world, 'c'), undefined);
});

test('checking in assigns a dorm and shows the fourth sheet row for a few seconds', async (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const { world, lobby, dorms, prop } = lobbyWithDorms(2);
  const agent = world.spawn(character(), lobby, { x: 100, y: 130 });
  checkInAtDesk(world, agent, prop);
  assert.equal(dorms[0].ownerId, 'staff');
  assert.equal(prop.look, 'occupied');
  const { data, info } = await sharp('src/sim_assets/props/check_in.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = { ...info, propCells: propCellOccupancy(info, data) };
  assert.equal(propFrame('check_in', image, world.time, prop.look).y, 288);

  const confirmSeconds = prop.kind.checkIn.confirmSeconds;
  for (let elapsed = 0; elapsed < confirmSeconds - 0.5; elapsed += 0.1) world.update(0.1);
  assert.equal(prop.look, 'occupied', 'still confirming');
  for (let i = 0; i < 10; i++) world.update(0.1);
  assert.equal(prop.look, undefined, 'the desk returns to its normal look');

  checkInAtDesk(world, agent, prop);
  assert.equal(dorms[1].ownerId, null, 'checking in again does not take a second room');
  assert.equal(prop.look, undefined, 'a refused check-in shows no confirmation');
});

test('desks refuse impostors, existing owners, full dorms, and stop working without power', () => {
  const { world, lobby, dorms, prop } = lobbyWithDorms(1);
  const agent = world.spawn(character(), lobby, { x: 100, y: 130 });
  assert.equal(checkInRefusal(agent, world, prop), undefined);
  assert.match(checkInRefusal({ ...agent, character: agent.character, impostor: {} }, world, prop), /not on the staff list/);

  prop.setOn(false);
  assert.match(checkInRefusal(agent, world, prop), /not working/);
  prop.setOn(true);
  prop.break();
  assert.match(checkInRefusal(agent, world, prop), /not working/);
  prop.repair();

  dorms[0].assignOwner('other');
  assert.match(checkInRefusal(agent, world, prop), /No vacant dorm rooms/);
  dorms[0].assignOwner('staff');
  assert.match(checkInRefusal(agent, world, prop), /already has dorm-1/);

  dorms[0].assignOwner(null);
  prop.showConfirmation(3);
  prop.setOn(false);
  world.update(0.1);
  prop.setOn(true);
  assert.equal(prop.confirming, false, 'losing power cancels the confirmation');
});

test('ordinary prop trips never use check-in desks', () => {
  const { world, lobby, prop } = lobbyWithDorms(1, 10);
  const agent = world.spawn(character(), lobby, { x: 100, y: 130 });
  assert.equal(planPropTrip(agent, world), undefined);
  assert.equal(planPropTrip(agent, world, undefined, 'dorm')?.[0].activity, 'Checking in');
  assert.equal(prop.kind.checkIn.roomType, 'dorm');
});

test('dropping staff on the desk checks them in, and explains refusals', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const { world, lobby, dorms, prop } = lobbyWithDorms(1);
  const agent = world.spawn(character(), lobby, { x: 100, y: 130 });
  const target = dropTarget(world, agent, prop.interactionPoint, null, prop);
  assert.equal(target.label, 'Check in at check_in');
  assert.ok(placeActor(world, agent, target));
  for (let i = 0; i < 60; i++) world.update(0.1);
  assert.equal(dorms[0].ownerId, 'staff');
  agent.setPlan(world, []);
  assert.deepEqual(dropTarget(world, agent, prop.interactionPoint, null, prop),
    { kind: 'invalid', label: 'staff already has dorm-1' });
});

test('staff who want to rest check in first, then rest in their own dorm', (t) => {
  t.mock.method(Math, 'random', seededRandom(7));
  const saved = [...AGENT_ACTIVITIES];
  AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...saved.filter(({ id }) => ['follow-room-routine', 'stand'].includes(id)));
  t.after(() => AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...saved));

  const hall = makeRoom('hall', 'corridor');
  const { world, dorms, prop } = lobbyWithDorms(2, 1, [hall]);
  const agent = world.spawn(character(), hall, { x: 100, y: 60 });
  let confirmed = false;
  for (let i = 0; i < 6000 && agent.room !== dorms[0]; i++) {
    world.update(0.1);
    if (prop.confirming) confirmed = true;
  }
  assert.equal(dorms[0].ownerId, 'staff');
  assert.ok(confirmed, 'the desk confirmed the check-in');
  assert.equal(agent.room, dorms[0], 'the agent went on to their own dorm');
  assert.equal(dorms[1].ownerId, null, 'only one room was assigned');
});

test('owned dorms are titled after their owner, on or off shift', () => {
  const { world, lobby, dorms } = lobbyWithDorms(2);
  assert.equal(roomTitle(world, dorms[0]), 'dorm-1', 'vacant dorms keep their name');
  const nagi = world.spawn({ ...character('nagi'), name: 'Nagi' }, lobby, { x: 100, y: 130 });
  assignRoom(world, nagi.character.id, 'dorm');
  assert.equal(roomTitle(world, dorms[0]), "Nagi's Room");
  assert.equal(roomTitle(world, lobby), 'lobby', 'rooms without an owned title keep their name');

  world.remove(nagi, 'door');
  assert.equal(roomTitle(world, dorms[0]), 'dorm-1', 'an unknown owner falls back to the name');
  world.roster.push({ ...character('nagi'), name: 'Nagi' });
  assert.equal(roomTitle(world, dorms[0]), "Nagi's Room", 'rostered owners are found while away');
});

test('assigned containment cells are titled after their resident', () => {
  const cell = (id) => new Room({
    id, name: id, camera: id, level: 3, width: 240, height: 160, containmentCell: true,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props: [], links: {},
  });
  const resident = toSimCreature({
    id: 'resident.md',
    data: { title: 'Resident', nickname: 'Fluff', containmentClass: 'Containment', type: 'Creature', species: 'Test' },
  });
  const world = new World({ rooms: [cell('cell-1'), cell('cell-2')], roster: [], creatureRoster: [resident] });
  const [home] = world.creatures.map((creature) => creature.home);
  const empty = world.rooms.find((room) => room !== home);
  assert.equal(roomTitle(world, home), 'Fluff');
  assert.equal(roomTitle(world, empty), empty.name);
});
