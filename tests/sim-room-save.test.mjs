import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import sharp from 'sharp';
import { roomLayoutDevSave } from '../src/lib/sim/editor/server/roomLayoutDevSave.ts';
import { ROOM_LAYOUT_SAVE_PATH } from '../src/lib/sim/editor/propEditor.ts';
import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';

async function setup(t, name = 'test-room') {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'axion-room-save-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const assets = path.join(root, 'src/sim_assets');
  const folder = path.join(assets, 'rooms', name);
  for (const dir of [folder, path.join(assets, 'props'), path.join(assets, 'items')]) {
    await mkdir(dir, { recursive: true });
  }
  const png = (file, width, height, background) =>
    sharp({ create: { width, height, channels: 4, background } }).png().toFile(file);
  await Promise.all([
    png(path.join(folder, 'room.png'), 240, 160, '#000000'),
    png(path.join(folder, 'nav_map.png'), 240, 160, '#05ff00'),
    png(path.join(assets, 'props', 'fixture.png'), 96, 96, '#ffffff'),
    png(path.join(assets, 'items', 'can.png'), 96, 96, '#ffffff'),
  ]);
  const original = {
    name: 'Test', level: 1, roomType: 'work',
    instances: [{ id: 'test-instance' }, { id: 'test-other-floor', level: 2 }],
    doors: {}, customMetadata: { keep: [1, 2, 3] },
    props: [{ type: 'fixture', x: 0, y: 0 }],
    items: [{ type: 'can', x: 10, y: 20 }],
  };
  const file = path.join(folder, 'room.json');
  await writeFile(file, `${JSON.stringify(original, null, 2)}\n`);
  const plugin = roomLayoutDevSave(root);
  let handler;
  plugin.configureServer({ middlewares: { use(route, fn) {
    assert.equal(route, ROOM_LAYOUT_SAVE_PATH);
    handler = fn;
  } } });
  const request = (data, { method = 'PUT', origin = 'http://localhost:4321', type = 'application/json' } = {}) =>
    new Promise((resolve) => {
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
        method, headers: { host: 'localhost:4321', origin, 'content-type': type },
      });
      const res = { statusCode: 200, setHeader() {}, end(text = '') { resolve({ status: res.statusCode, text }); } };
      handler(req, res);
    });
  return { root, assets, file, original, plugin, request };
}

test('room saves replace only props/items, reload correctly, and suppress only their own hot updates', async (t) => {
  const { assets, file, original, plugin, request } = await setup(t);
  const layout = {
    props: [{ type: 'fixture', x: -3, y: 45, flip: true, layer: 'foreground', interactionSide: 'left' }],
    items: [{ type: 'can', x: 90, y: 100, flip: true }],
  };
  assert.deepEqual(await request({ room: 'test-room', layout }), { status: 204, text: '' });
  const text = await readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(text), { ...original, ...layout });
  const rooms = await loadFacility(assets);
  assert.deepEqual(rooms.map(({ level }) => level), [1, 2]);
  for (const loaded of rooms) {
    assert.equal(loaded.props[0].x, -3);
    assert.equal(loaded.props[0].layer, 'foreground');
    assert.equal(loaded.props[0].interactionSide, 'left');
    assert.equal(loaded.items[0].flip, true);
  }
  const [first, second] = rooms.map((data) => new Room(data));
  assert.notEqual(first.props[0], second.props[0]);
  assert.notEqual(first.items[0], second.items[0]);
  assert.deepEqual(await plugin.handleHotUpdate({ file, read: async () => text }), []);
  assert.equal(await plugin.handleHotUpdate({ file, read: async () => `${text}\n` }), undefined);
  assert.deepEqual(await request({ room: 'test-room', layout: { props: [], items: [] } }), { status: 204, text: '' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { ...original, props: [], items: [] });
});

test('room saves accept underscored template folders such as t_junction', async (t) => {
  const { file, request } = await setup(t, 'test_room');
  const layout = { props: [], items: [{ type: 'can', x: 5, y: 5 }] };
  assert.deepEqual(await request({ room: 'test_room', layout }), { status: 204, text: '' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).items, layout.items);
});

test('room saves validate layouts and require same-origin JSON PUT without changing the file on failure', async (t) => {
  const { file, request } = await setup(t);
  const before = await readFile(file, 'utf8');
  const valid = { room: 'test-room', layout: { props: [], items: [] } };
  assert.equal((await request(valid, { method: 'POST' })).status, 405);
  assert.equal((await request(valid, { origin: 'https://other.example' })).status, 403);
  assert.equal((await request(valid, { origin: null })).status, 403);
  assert.equal((await request(valid, { type: 'text/plain' })).status, 415);
  for (const layout of [
    { props: [], items: null },
    { props: [{ type: '../fixture', x: 0, y: 0 }], items: [] },
    { props: [{ type: 'fixture', x: 0.5, y: 0 }], items: [] },
    { props: [{ type: 'fixture', x: 0, y: 0, flip: 'yes' }], items: [] },
    { props: [{ type: 'fixture', x: 0, y: 0, layer: 'bad' }], items: [] },
    { props: [{ type: 'fixture', x: 0, y: 0, on: false }], items: [] },
    { props: [{ type: 'fixture', x: 0, y: 0, asset: 'override' }], items: [] },
    { props: [], items: [{ type: 'missing', x: 0, y: 0 }] },
    { props: [], items: [{ type: 'can', x: 0, y: 0, flip: 1 }] },
  ]) {
    const response = await request({ room: 'test-room', layout });
    assert.equal(response.status, 400, JSON.stringify({ layout, response }));
    assert.ok(response.text);
  }
  assert.equal(await readFile(file, 'utf8'), before);
});

test('room save targets must be existing room folders, never arbitrary paths or external symlinks', async (t) => {
  const { root, assets, file, request } = await setup(t);
  const layout = { props: [], items: [] };
  for (const room of ['../test-room', '/tmp/other', 'test-room/../../other', '']) {
    assert.equal((await request({ room, layout })).status, 400);
  }
  assert.equal((await request({ room: 'missing-room', layout })).status, 404);
  const outside = path.join(root, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'room.json'), '{}\n');
  await symlink(outside, path.join(assets, 'rooms', 'external-room'));
  assert.equal((await request({ room: 'external-room', layout })).status, 403);
  assert.equal(await readFile(path.join(outside, 'room.json'), 'utf8'), '{}\n');
  assert.ok(JSON.parse(await readFile(file, 'utf8')).props.length);
});
