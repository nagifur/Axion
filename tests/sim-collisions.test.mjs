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

test('collisions.json is in its saved layout, so saving it unchanged gives no diff', async () => {
  const text = await readFile(COLLISIONS_FILE, 'utf8');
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
