import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  COLLISIONS_FILE, COLLISIONS_SAVE_PATH, PropCollisionRegistry, PROP_COLLISIONS, formatCollisions, parseCollisions,
} from '../src/lib/sim/props/propCollisions.ts';
import { propCollisionsDevSave } from '../src/lib/sim/editor/server/propCollisionsDevSave.ts';
import { Prop } from '../src/lib/sim/props/prop.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { DEFAULT_STATS } from '../src/lib/sim/actors/stats.ts';
import { toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { scare } from '../src/lib/sim/actors/creatureReactions.ts';
import { wait, walkTo } from '../src/lib/sim/actors/tasks.ts';
import { exitThroughDoor } from '../src/lib/sim/facility/transport.ts';
import { setRandomSource } from '../src/lib/sim/random.ts';
import { World } from '../src/lib/sim/world.ts';

const normalizeNewlines = (text) => text.replace(/\r\n/g, '\n');

test('collisions.json is in its saved layout, so saving it unchanged gives no diff', async () => {
  const text = normalizeNewlines(await readFile(COLLISIONS_FILE, 'utf8'));
  assert.equal(formatCollisions(parseCollisions(JSON.parse(text))), text);
  assert.equal(PROP_COLLISIONS.serialize(), text);
  assert.ok(PROP_COLLISIONS.of('chair').length, 'chairs and tables keep their migrated collision');
  assert.ok(PROP_COLLISIONS.of('table').length);
});

test('collisions are validated and formatted one area per line in type order', () => {
  const collisions = parseCollisions({ tub: [{ x: 1, y: 2, w: 3, h: 4 }, { x: 0, y: 0, w: 1, h: 1 }], art: [], bench: [{ x: 0, y: 5, w: 9, h: 2 }] });
  assert.deepEqual([...collisions.keys()], ['tub', 'bench'], 'types without areas are left out');
  assert.equal(formatCollisions(collisions), [
    '{',
    '  "bench": [',
    '    { "x": 0, "y": 5, "w": 9, "h": 2 }',
    '  ],',
    '  "tub": [',
    '    { "x": 1, "y": 2, "w": 3, "h": 4 },',
    '    { "x": 0, "y": 0, "w": 1, "h": 1 }',
    '  ]',
    '}',
    '',
  ].join('\n'));
  assert.equal(formatCollisions(new Map()), '{}\n');
  for (const bad of [null, [], { tub: {} }, { tub: [{ x: 0, y: 0, w: 0, h: 1 }] }, { tub: [{ x: -1, y: 0, w: 1, h: 1 }] },
    { tub: [{ x: 0.5, y: 0, w: 1, h: 1 }] }, { tub: [{ x: 0, y: 0, w: 1 }] }, { tub: ['wide'] }]) {
    assert.throws(() => parseCollisions(bad), /collisions\.json/, JSON.stringify(bad));
  }
});

test('the registry tracks live edits against what was saved', () => {
  const registry = new PropCollisionRegistry(parseCollisions({ tub: [{ x: 0, y: 0, w: 4, h: 4 }] }));
  assert.equal(registry.isEdited(), false);
  assert.throws(() => registry.set('tub', [{ x: 0, y: 0, w: -1, h: 4 }]), /Collision of "tub"/);
  assert.deepEqual(registry.of('tub'), [{ x: 0, y: 0, w: 4, h: 4 }], 'a rejected edit changes nothing');
  registry.set('sink', [{ x: 1, y: 1, w: 2, h: 2 }]);
  registry.set('tub', []);
  assert.deepEqual(registry.of('tub'), [], 'an empty collision removes the type');
  assert.equal(registry.isEdited('tub'), true);
  assert.equal(registry.isEdited('lamp'), false);
  assert.equal(registry.serialize(), formatCollisions(parseCollisions({ sink: [{ x: 1, y: 1, w: 2, h: 2 }] })));
  const written = parseCollisions(JSON.parse(registry.serialize()));
  registry.set('sink', [{ x: 1, y: 1, w: 3, h: 3 }]);
  registry.markSaved(written);
  assert.equal(registry.isEdited('sink'), true, 'edits made while saving stay unsaved');
  registry.revert('sink');
  assert.deepEqual(registry.of('sink'), [{ x: 1, y: 1, w: 2, h: 2 }]);
  assert.equal(registry.isEdited(), false);
});

test('a prop blocks every area of its type, mirrored with the prop, and rooms route around them', (t) => {
  PROP_COLLISIONS.set('collision_test', [{ x: 0, y: 30, w: 10, h: 10 }, { x: 20, y: 0, w: 5, h: 100 }]);
  t.after(() => PROP_COLLISIONS.revert('collision_test'));
  const placed = (x, flip) => new Prop({ type: 'collision_test', asset: 'collision_test', x, y: 0, w: 100, h: 100, flip });
  assert.deepEqual(placed(50, false).blockedAreas, [{ x: 50, y: 30, w: 10, h: 10 }, { x: 70, y: 0, w: 5, h: 100 }]);
  assert.deepEqual(placed(50, true).blockedAreas, [{ x: 140, y: 30, w: 10, h: 10 }, { x: 125, y: 0, w: 5, h: 100 }]);
  const room = new Room({
    id: 'collisions', name: 'Collisions', level: 1, camera: 'test', width: 200, height: 100,
    nav: { floor: Array.from({ length: 100 }, () => [0, 200]), exits: [] },
    props: [placed(50, true).toData()], links: {},
  });
  assert.equal(room.blockedAreas.length, 2);
  assert.equal(room.isWalkable({ x: 145, y: 35 }), false);
  assert.equal(room.isWalkable({ x: 127, y: 90 }), false);
  assert.equal(room.canReach({ x: 110, y: 50 }, { x: 180, y: 50 }), false, 'the tall area walls off the floor');
});

/** The plugin's middleware with a fake server, root and request, as the Vite dev server calls it. */
async function devSave(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'axion-collisions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, path.dirname(COLLISIONS_FILE)), { recursive: true });
  const plugin = propCollisionsDevSave(root);
  let route;
  let handler;
  plugin.configureServer({ middlewares: { use: (at, fn) => { route = at; handler = fn; } } });
  assert.equal(route, COLLISIONS_SAVE_PATH);
  assert.equal(plugin.apply, 'serve', 'never part of a build');
  const request = (body, { method = 'PUT', origin = 'http://localhost:4321', type = 'application/json' } = {}) =>
    new Promise((resolve) => {
      const req = Object.assign(Readable.from([Buffer.from(body)]), {
        method, headers: { host: 'localhost:4321', 'content-type': type, ...(origin && { origin }) },
      });
      const res = { statusCode: 200, setHeader() {}, end: (text = '') => resolve({ status: res.statusCode, text }) };
      handler(req, res);
    });
  return { root, plugin, request, file: path.join(root, COLLISIONS_FILE) };
}

test('the dev endpoint writes formatted collisions without reloading the editor', async (t) => {
  const { plugin, request, file } = await devSave(t);
  const body = JSON.stringify({ tub: [{ x: 1, y: 2, w: 3, h: 4 }], none: [] });
  assert.deepEqual(await request(body), { status: 204, text: '' });
  const text = await readFile(file, 'utf8');
  assert.equal(text, formatCollisions(parseCollisions(JSON.parse(body))));
  const update = (content) => plugin.handleHotUpdate({ file: file.split(path.sep).join('/'), read: async () => content });
  assert.deepEqual(await update(text), [], 'its own write does not reload the page');
  assert.equal(await update('{}\n'), undefined, 'edits made outside the editor still reload');
});

test('the dev endpoint only accepts valid collisions PUT from the editor page', async (t) => {
  const { request, file } = await devSave(t);
  const valid = JSON.stringify({ tub: [{ x: 0, y: 0, w: 1, h: 1 }] });
  assert.equal((await request(valid, { method: 'POST' })).status, 405);
  assert.equal((await request(valid, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await request(valid, { origin: null })).status, 403);
  assert.equal((await request(valid, { type: 'text/plain' })).status, 415, 'simple cross-site forms cannot send JSON');
  assert.equal((await request('{')).status, 400);
  const invalid = await request(JSON.stringify({ tub: [{ x: 0, y: 0, w: 0, h: 1 }] }));
  assert.equal(invalid.status, 400);
  assert.match(invalid.text, /positive w and h/);
  assert.equal((await request(`{"tub":[${'{"x":0,"y":0,"w":1,"h":1},'.repeat(20000)}]}`)).status, 413);
  await assert.rejects(readFile(file), { code: 'ENOENT' }, 'nothing was written');
});

function crowdRoom(id, { lanes, exits = [], containmentCell = false } = {}) {
  return new Room({
    id, name: id, level: 0, camera: id, width: 200, height: 80, containmentCell,
    nav: { floor: Array.from({ length: 80 }, (_, y) =>
      !lanes || lanes.some((center) => Math.abs(center - y) <= 3) ? [0, 200] : []), exits },
    props: [], links: {},
  });
}

function crowdWorld(t, rooms, creatureRoster = []) {
  setRandomSource(() => 0.99);
  t.after(() => setRandomSource(null));
  return new World({ rooms, roster: [], creatureRoster, now: () => new Date(2026, 0, 1, 12) });
}

function staff(world, room, name, x, y = 30) {
  const agent = world.spawn({
    id: name, name, href: '', tint: '#fff', scale: 1, position: 'Staff', species: 'Human',
    accessLevel: '5', employeeID: name, traits: [], weight: 1, stats: DEFAULT_STATS,
    behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
  }, room, { x, y });
  agent.setPlan(world, [wait(100, 'Waiting')]);
  return agent;
}

const largeCreature = () => toSimCreature({ id: 'beast', data: {
  title: 'Beast', nickname: 'Beast', containmentClass: 'Safe', type: 'Creature', species: 'Lizard', height: '6 m',
} });

test('a single-file crowd slows a runner fleeing a loose creature, then clears the shared doorway', (t) => {
  const exit = {
    id: 'east', kind: 'door', side: 'east', bounds: { x: 148, y: 7, w: 36, h: 26 },
    threshold: { x: 160, y: 30 }, base: { x: 180, y: 30 },
  };
  const hall = crowdRoom('hall', { lanes: [30], exits: [exit] });
  const empty = crowdRoom('empty', { lanes: [30] });
  const world = crowdWorld(t, [hall, empty, crowdRoom('cell', { containmentCell: true })], [largeCreature()]);
  const [creature] = world.creatures;
  creature.reposition(hall, { x: 10, y: 30 }, 20);
  const crowdRunner = staff(world, hall, 'Crowded', 20);
  const soloRunner = staff(world, empty, 'Solo', 20);
  scare(crowdRunner, world, creature, 'The runner spotted the loose creature.');
  soloRunner.setPlan(world, [walkTo(hall.doors[0].inside, 'Running', 2.2)]);
  const queue = [42, 54, 66].map((x) => staff(world, hall, `Queue ${x}`, x));
  for (const agent of queue) agent.setPlan(world, [{ ...wait(20, 'Holding position'), interruptible: false }]);

  world.update(1);
  assert.equal(crowdRunner.statuses.has('scared'), true);
  assert.ok(crowdRunner.x >= 36 && crowdRunner.x <= 50, `crowded runner advanced to ${crowdRunner.x}`);
  assert.ok(soloRunner.x - crowdRunner.x > 25, 'the crowd costs at least 25 room pixels in the first second');
  assert.deepEqual(queue.map(({ x, y }) => [x, y]), [[42, 30], [54, 30], [66, 30]], 'the runner does not teleport the queue');

  for (const agent of queue) agent.setPlan(world, [exitThroughDoor(hall.doors[0])]);
  for (let i = 0; i < 160 && [crowdRunner, ...queue].some((agent) => !agent.removed); i++) world.update(0.1);
  assert.ok([crowdRunner, ...queue].every((agent) => agent.removed), 'everyone can eventually cross');
});

test('staff yield around a person on open floor without reacting across an impassable divider', (t) => {
  const open = crowdRoom('open');
  const divided = crowdRoom('divided', { lanes: [30, 38] });
  const world = crowdWorld(t, [open, divided]);
  const walker = staff(world, open, 'Walker', 20);
  const obstacle = staff(world, open, 'Obstacle', 52);
  const otherLane = staff(world, divided, 'Other lane', 52, 38);
  const isolated = staff(world, divided, 'Isolated', 20);
  const goal = { x: 100, y: 30 };
  for (const agent of [walker, isolated]) agent.setPlan(world, [walkTo(goal), wait(100, 'Arrived')]);
  let lateral = 0;
  let closest = Infinity;
  for (let i = 0; i < 85; i++) {
    world.update(0.05);
    lateral = Math.max(lateral, Math.abs(walker.y - obstacle.y));
    closest = Math.min(closest, Math.hypot(walker.x - obstacle.x, walker.y - obstacle.y));
  }
  assert.ok(lateral > 8, 'the open lane allows a visible sidestep');
  assert.ok(closest > 9, `the sidestep avoided compressing through the other walker (${closest})`);
  assert.deepEqual([walker.x, walker.y, isolated.x, isolated.y, otherLane.y], [100, 30, 100, 30, 38]);
  assert.ok(Math.abs(isolated.walkDistance - 80) < 1e-6, 'the nearby actor across the divider did not affect movement');
});

test('sprint impacts can trip either participant, then let the interrupted task resume', async (t) => {
  for (const tripRunner of [true, false]) await t.test(tripRunner ? 'runner trips' : 'bystander trips', (t) => {
    const hall = crowdRoom('hall', { lanes: [30] });
    const world = crowdWorld(t, [hall]);
    const runner = staff(world, hall, 'Runner', 20);
    const bystander = staff(world, hall, 'Bystander', 52);
    const logs = [];
    world.hooks.log = (text) => logs.push(text);
    const route = walkTo({ x: 160, y: 30 }, 'Running to safety', 2.2);
    let first = true;
    runner.setPlan(world, [{
      ...route,
      update(agent, world, dt) {
        if (!first) return route.update(agent, world, dt);
        first = false;
        const rolls = tripRunner ? [0] : [0.99, 0];
        setRandomSource(() => rolls.shift() ?? 0.99);
        try {
          return route.update(agent, world, dt);
        } finally {
          setRandomSource(() => 0.99);
        }
      },
    }, wait(100, 'Safe')]);
    world.update(0.8);
    const victim = tripRunner ? runner : bystander;
    const other = tripRunner ? bystander : runner;
    assert.equal(victim.tripping, true);
    assert.equal(other.tripping, false);
    assert.ok(logs.some((text) => text.includes(`${victim.character.name} lost their footing after colliding with ${other.character.name}`)));
    const position = victim.x;
    world.update(0.6);
    assert.equal(victim.x, position, 'the recovery holds for its usual duration');
    for (let i = 0; i < 80 && runner.activity !== 'Safe'; i++) world.update(0.1);
    assert.equal(runner.x, 160);
    assert.equal(victim.tripping, false);
    assert.equal(bystander.activity, 'Waiting');
  });
});

test('a loose creature crowds security, but a held creature is no longer an obstacle', (t) => {
  const hall = crowdRoom('hall', { lanes: [30] });
  const home = crowdRoom('cell', { containmentCell: true });
  const world = crowdWorld(t, [hall, home], [largeCreature()]);
  const [creature] = world.creatures;
  creature.reposition(hall, { x: 52, y: 30 }, 20);
  const guard = staff(world, hall, 'Guard', 20);
  guard.security = { post: hall, relieved: false };
  guard.setPlan(world, [walkTo({ x: 160, y: 30 }), wait(100, 'At post')]);
  world.update(1.5);
  assert.ok(guard.x < 52, 'the guard cannot walk straight through a large creature at full speed');
  const before = guard.x;
  creature.held = true;
  world.update(1.5);
  assert.ok(Math.abs(guard.x - before - 42) < 1e-6, 'movement returns to ordinary pace while the creature is carried');
});
