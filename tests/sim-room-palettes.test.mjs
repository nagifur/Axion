import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { loadFacility, loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { paintArtLayer, paintedLayers } from '../src/lib/sim/rooms/roomArt.ts';
import {
  KEY_COLORS, paintPixels, paletteSwap, parsePalettes, roomPaletteChoice, ROOM_PALETTES, scanKeyColors, toOklch,
} from '../src/lib/sim/rooms/roomPalettes.ts';

const KEYS = {
  highlight: '#e8e8e8', light: '#b8b8b8', base: '#888888', shade: '#606060', dark: '#383838', glow: '#ff00ff',
};
const rgba = (...pixels) => Uint8ClampedArray.from(pixels.flat());
const channelsOf = (rgb) => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];

test('palettes only need a base colour; missing tones are derived lighter and darker around it', () => {
  const { palettes } = parsePalettes({ keys: KEYS, palettes: { 'level-9': { base: '#3a6252', glow: '#00ffd4' } } });
  const palette = palettes.get('level-9');
  assert.equal(palette.base, 0x3a6252);
  assert.equal(palette.glow, 0x00ffd4, 'explicit slots win over derived ones');
  const lightness = ['highlight', 'light', 'base', 'shade', 'dark'].map((slot) => toOklch(palette[slot]).L);
  assert.deepEqual([...lightness].sort((a, b) => b - a), lightness, 'the ramp runs from light to dark');

  const grey = parsePalettes({ keys: KEYS, palettes: { grey: { base: '#979797' } } }).palettes.get('grey');
  for (const slot of ['shade', 'glow']) assert.ok(toOklch(grey[slot]).C < 0.02, `${slot} of a grey base stays grey`);
});

test('explains palettes.json mistakes', () => {
  const book = (palettes, keys = KEYS) => () => parsePalettes({ keys, palettes });
  assert.throws(book({ a: { shade: '#123456' } }), /needs at least "base"/);
  assert.throws(book({ a: { base: '#123456', wall: '#000000' } }), /unknown slot "wall"/);
  assert.throws(book({ a: { base: 'teal' } }), /must be a colour like/);
  assert.throws(book({ own: { base: '#123456' } }), /kebab-case and not "own"/);
  assert.throws(book({}, { ...KEYS, light: '#8a8a8a' }), /"light" and "base" are too similar/);
  assert.throws(() => parsePalettes({ keys: KEYS, palettes: {}, colours: {} }), /unknown top-level "colours"/);
  assert.doesNotThrow(() => parsePalettes({ $about: 'notes for artists', keys: KEYS, palettes: {} }));
});

test('painting swaps exact key colours only and keeps every alpha', () => {
  const palette = ROOM_PALETTES.get('level-4');
  const base = channelsOf(KEY_COLORS.base);
  const pixels = rgba([...base, 128], [...base, 0], [137, 136, 136, 255], [7, 19, 28, 255], [...channelsOf(KEY_COLORS.glow), 255]);
  assert.equal(paintPixels(pixels, paletteSwap(palette)), 2);
  assert.deepEqual([...pixels], [
    ...channelsOf(palette.base), 128,
    ...base, 0,
    137, 136, 136, 255,
    7, 19, 28, 255,
    ...channelsOf(palette.glow), 255,
  ]);
});

test('finds pixels that are almost, but not exactly, a key colour', () => {
  const base = channelsOf(KEY_COLORS.base);
  const pixels = rgba([...base, 255], [10, 10, 10, 255], [137, 136, 136, 255], [137, 136, 136, 255], [140, 140, 140, 0]);
  const scan = scanKeyColors(pixels, 2);
  assert.equal(scan.keyed.base, 1);
  assert.deepEqual(scan.nearMisses, [{ slot: 'base', color: 0x898888, x: 0, y: 1, count: 2 }], 'transparent pixels are ignored');
});

test('rooms default to their level palette, may opt out with "own", or borrow another palette', () => {
  assert.equal(roomPaletteChoice(undefined, 3, 'room.json'), 'level-3');
  assert.equal(roomPaletteChoice('own', 3, 'room.json'), null);
  assert.equal(roomPaletteChoice('level-5', 3, 'room.json'), 'level-5');
  assert.throws(() => roomPaletteChoice('level-99', 3, 'room.json'), /"palette" must be one of "level-0".*"own"/);
});

async function paletteRoom(t, json, paint) {
  const assets = await mkdtemp(path.join(tmpdir(), 'axion-palettes-'));
  t.after(() => rm(assets, { recursive: true, force: true }));
  const folder = path.join(assets, 'rooms', 'painted');
  await mkdir(folder, { recursive: true });
  const source = 'src/sim_assets/rooms/level-3-heavy-cell';
  await copyFile(path.join(source, 'nav_map.png'), path.join(folder, 'nav_map.png'));
  const { width, height } = await sharp(path.join(source, 'room.png')).metadata();
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([20, 20, 20, 255], i);
  paint(pixels, width);
  await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toFile(path.join(folder, 'room.png'));
  await writeFile(path.join(folder, 'room.json'), JSON.stringify({ name: 'Painted', level: 3, ...json }));
  return assets;
}

const paintKey = (pixels) => pixels.set([...channelsOf(KEY_COLORS.base), 255], 0);

test('loading resolves which palette paints a room, only when its art uses key colours', async (t) => {
  assert.equal((await loadRoom('painted', await paletteRoom(t, {}, paintKey))).palette, 'level-3');
  assert.equal((await loadRoom('painted', await paletteRoom(t, { palette: 'level-5' }, paintKey))).palette, 'level-5');
  assert.equal((await loadRoom('painted', await paletteRoom(t, { palette: 'own' }, paintKey))).palette, undefined);
  assert.equal((await loadRoom('painted', await paletteRoom(t, {}, () => {}))).palette, undefined);
});

test('loading rejects art that would silently stay grey', async (t) => {
  const nearMiss = (pixels, width) => pixels.set([137, 136, 136, 255], (2 * width + 5) * 4);
  await assert.rejects(
    loadRoom('painted', await paletteRoom(t, {}, nearMiss)),
    /room.png has #898888 at \(5, 2\).*almost the "base" key colour #888888.*"palette": "own"/,
  );
  await assert.rejects(loadRoom('painted', await paletteRoom(t, { level: 42 }, paintKey)), /no "level-42" palette/);
});

test('painted art is served once per source and palette, foreground layers included', async () => {
  const rooms = await loadFacility();
  const layers = paintedLayers(rooms);
  assert.equal(new Set(layers.map((layer) => layer.route)).size, layers.length);
  assert.ok(layers.some((layer) => layer.route === 'sim-art/level-1-cafeteria/level-1/fg_counter.png' && layer.palette === 'level-1'));
  assert.ok(rooms.filter((room) => room.palette).every((room) => room.palette === `level-${room.level}`));
});

test('placements of keyed templates get distinct floor colours and share assets when palettes match', async (t) => {
  const instances = [{ id: 'one' }, { id: 'two', level: 2 }, { id: 'three', level: 2 }];
  const assets = await paletteRoom(t, { instances }, paintKey);
  const folder = path.join(assets, 'rooms', 'painted');
  await copyFile(path.join(folder, 'room.png'), path.join(folder, 'fg_wall.png'));
  const rooms = await loadFacility(assets);
  assert.deepEqual(Object.fromEntries(rooms.map(({ id, palette }) => [id, palette])), {
    one: 'level-3', two: 'level-2', three: 'level-2',
  });
  const layers = paintedLayers(rooms);
  assert.deepEqual(layers.map(({ route }) => route).sort(), [
    'sim-art/painted/level-2/fg_wall.png', 'sim-art/painted/level-2/room.png',
    'sim-art/painted/level-3/fg_wall.png', 'sim-art/painted/level-3/room.png',
  ]);
  for (const { file, palette } of layers) {
    const colours = ROOM_PALETTES.get(palette);
    const { rgba: pixels } = await paintArtLayer(folder, file, colours);
    assert.deepEqual([...pixels.subarray(0, 4)], [...channelsOf(colours.base), 255]);
  }

  const write = (overrides) => writeFile(path.join(folder, 'room.json'), JSON.stringify({
    name: 'Painted', level: 3, instances, ...overrides,
  }));
  instances[1].level = 42;
  await write({});
  await assert.rejects(loadFacility(assets), /instance "two".*no "level-42" palette/);
  await write({ palette: 'level-4' });
  assert.equal(paintedLayers(await loadFacility(assets)).length, 2, 'a fixed palette is shared across floors');
  await write({ palette: 'own' });
  assert.deepEqual(paintedLayers(await loadFacility(assets)), []);
});
