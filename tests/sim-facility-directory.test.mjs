import assert from 'node:assert/strict';
import test from 'node:test';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { facilityDirectory, searchFacilityDirectory } from '../src/lib/sim/monitoring/facilityDirectory.ts';
import { EventListeners } from '../src/lib/sim/monitoring/monitorDom.ts';
import { bindSelection } from '../src/lib/sim/monitoring/monitorSelection.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { World } from '../src/lib/sim/world.ts';

function fixture() {
  const data = {
    id: 'level-3-east-lab', name: 'East Lab', camera: 'CAM 3-07', level: 3, width: 240, height: 160,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props: [], links: {},
  };
  const room = new Room(data);
  const cell = new Room({ ...data, id: 'cell', name: 'Containment', camera: 'CAM 3-08', containmentCell: true });
  const creature = toSimCreature({ id: 'entity-192', data: {
    title: 'E-192', nickname: 'The Lantern', containmentClass: 'Containment', type: 'Creature', species: 'Test',
  } });
  const profile = toSimCharacter({ id: 'zoe-shaw', data: {
    title: 'Zoë Shaw', position: 'Researcher', species: 'Human', accessLevel: 3,
    employeeID: 'A-042', positiveTraits: [], negativeTraits: [],
  } });
  const world = new World({ rooms: [room, cell], roster: [profile], creatureRoster: [creature] });
  const agent = world.spawn(profile, room, { x: 80, y: 120 });
  return { world, room, agent, creature: world.creatures[0] };
}

test('facility search finds normalized names, aliases, badge and camera IDs, and exact floor shorthand', () => {
  const { world, room, agent, creature } = fixture();
  const entries = facilityDirectory(world);
  const first = (text, kind) => searchFacilityDirectory(entries, text, kind)[0];
  for (const query of ['ZOE shaw', 'shaw zoe', 'zoeshaw', 'a042', 'zoe-shaw']) {
    assert.equal(first(query).actor, agent, query);
  }
  for (const query of ['Lantren', 'entity192', 'E 192']) {
    assert.equal(first(query).actor, creature, query);
  }
  for (const query of ['East Lab', 'level-3-east-lab', 'cam307']) {
    assert.equal(first(query).room, room, query);
  }
  for (const query of ['l 3', 'floor 3', '3']) assert.equal(first(query).level, 3, query);
  assert.equal(first('lantern', 'room').title, 'The Lantern', 'an assigned cell is searchable by its visible title');
  assert.equal(first('zoe', 'creature'), undefined);
  assert.equal(first('A043', 'personnel'), undefined, 'near-miss badge numbers never resolve to the wrong agent');
  assert.equal(first('CAM 3-09', 'room'), undefined, 'near-miss camera codes never resolve to another feed');
});

test('directory resolves current locations and does not expose a concealed identity', () => {
  const { world, room, agent, creature } = fixture();
  creature.room = room;
  assert.match(facilityDirectory(world).find((entry) => entry.actor === creature).detail, /CAM 3-07/);
  creature.escaped = true;
  assert.match(facilityDirectory(world).find((entry) => entry.actor === creature).detail, /Outside facility/);

  world.elevatorDeparted(agent, room);
  assert.match(facilityDirectory(world).find((entry) => entry.actor === agent).detail, /Off camera/);
  agent.impostor = { id: 'secret-id', name: 'E-42', nickname: 'Shapeshifter' };
  assert.equal(searchFacilityDirectory(facilityDirectory(world), 'secret-id').length, 0);
  assert.equal(searchFacilityDirectory(facilityDirectory(world), 'zoe')[0].actor, agent);

  agent.revealed = true;
  assert.equal(searchFacilityDirectory(facilityDirectory(world), 'secret-id', 'creature')[0].actor, agent);
  world.remove(agent, 'door');
  assert.ok(facilityDirectory(world).every((entry) => entry.actor !== agent));
});

test('locating someone is observational and starting follow again does not unfollow them', () => {
  const { world, agent, creature } = fixture();
  const status = { textContent: '' };
  const root = { querySelector: (selector) => selector === '[data-monitor-follow-status]' ? status : null };
  world.interact = () => assert.fail('finding an actor must not interact with them');
  const selection = bindSelection(root, world, new EventListeners(), () => {}, () => {});
  selection.inspect(agent);
  selection.startFollowing(agent);
  selection.startFollowing(agent);
  assert.equal(selection.selected, agent);
  assert.equal(selection.followed, agent);
  selection.startFollowing(creature);
  assert.equal(status.textContent, 'Following The Lantern');
});
