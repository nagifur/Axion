// Level palette tools for room art. See docs/simulation/facility.md ("Level Palettes").
//
//   node scripts/room-palettes.mjs report
//       Which palette each room uses, how much of it is key-coloured, and which colours
//       look like they belong to the level ramp but are still hand-painted.
//   node scripts/room-palettes.mjs preview [room-id ...] [--out sheet.png]
//       Contact sheet of rooms (default: every room using key colours) in every palette.
//   node scripts/room-palettes.mjs convert <room-id ...|--all> [--to <palette>] [--max-delta 0.015] [--write]
//       Turns hand-painted level colours into key colours: each colour within --max-delta (OKLab ΔE)
//       of a palette slot becomes that slot's key. Separately painted colours are never merged
//       into one slot (that would flatten shading), unless they are near-identical strays.
//       Without --write it prints the mapping and saves a before/after image; with --write it
//       overwrites room.png and fg_*.png as plain sRGB PNGs.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { SIM_ASSETS_DIR } from '../src/lib/sim/rooms/roomAssets.ts';
import { encodePng, readArtLayer } from '../src/lib/sim/rooms/roomArt.ts';
import {
  colorDistance, hex, KEY_COLORS, levelPaletteName, nearestSlot, OWN_PALETTE, paintPixels, PALETTE_SLOTS,
  paletteSwap, rgbOf, ROOM_PALETTES, scanKeyColors,
} from '../src/lib/sim/rooms/roomPalettes.ts';

const ROOMS_DIR = path.join(SIM_ASSETS_DIR, 'rooms');
/** OKLab ΔE treated as "the same colour" by default: invisible on flat pixel art. */
const DEFAULT_MAX_DELTA = 0.015;
/** Colours this close to each other may share a slot (stray pixels of almost the same colour). */
const MERGE_DELTA = 0.012;
/** Colours this close to a slot are worth mentioning in the report as conversion candidates. */
const CANDIDATE_DELTA = 0.06;
const KEY_SET = new Set(Object.values(KEY_COLORS));

// ---- Room folders ---------------------------------------------------------------------------

async function readRoomFolder(id) {
  const folder = path.join(ROOMS_DIR, id);
  const json = JSON.parse(await readFile(path.join(folder, 'room.json'), 'utf8'));
  const files = ['room.png', ...(await readdir(folder)).filter((file) => /^fg_.+\.png$/.test(file)).sort()];
  const layers = await Promise.all(files.map((file) => readArtLayer(folder, file)));
  const own = json.palette === OWN_PALETTE;
  return { id, folder, json, layers, own, paletteName: own ? null : json.palette ?? levelPaletteName(json.level) };
}

async function roomIds() {
  const entries = await readdir(ROOMS_DIR, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

/** Visible pixel count per colour, across layers. */
function colorCounts(layers) {
  const counts = new Map();
  for (const { rgba } of layers) {
    for (let i = 0; i < rgba.length; i += 4) {
      if (!rgba[i + 3]) continue;
      const color = rgbOf(rgba[i], rgba[i + 1], rgba[i + 2]);
      counts.set(color, (counts.get(color) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Which colours become which key: each colour within maxDelta of its nearest slot, except that a
 * slot only takes the closest such colour and near-identical strays of it, so detail survives.
 */
function planConversion(counts, palette, maxDelta) {
  const bySlot = new Map();
  for (const [color, n] of counts) {
    if (KEY_SET.has(color)) continue;
    const nearest = nearestSlot(color, palette);
    if (nearest.distance > maxDelta) continue;
    bySlot.set(nearest.slot, [...(bySlot.get(nearest.slot) ?? []), { color, n, distance: nearest.distance }]);
  }
  const toKey = new Map();
  for (const [slot, candidates] of bySlot) {
    const [best, ...rest] = candidates.sort((a, b) => a.distance - b.distance || b.n - a.n);
    toKey.set(best.color, KEY_COLORS[slot]);
    for (const other of rest) {
      if (colorDistance(other.color, best.color) <= MERGE_DELTA) toKey.set(other.color, KEY_COLORS[slot]);
    }
  }
  return toKey;
}

const percent = (part, whole) => `${((100 * part) / Math.max(1, whole)).toFixed(1)}%`;
const totalPixels = (counts) => [...counts.values()].reduce((a, b) => a + b, 0);
const pad = (text, width) => String(text).padEnd(width);

// ---- report ----------------------------------------------------------------------------------

async function report() {
  console.log(`Key colours: ${PALETTE_SLOTS.map((slot) => `${slot} ${hex(KEY_COLORS[slot])}`).join(', ')}\n`);
  for (const id of await roomIds()) {
    const room = await readRoomFolder(id);
    const counts = colorCounts(room.layers);
    const total = totalPixels(counts);
    const keyed = [...counts].filter(([color]) => KEY_SET.has(color)).reduce((sum, [, n]) => sum + n, 0);
    const palette = room.paletteName && ROOM_PALETTES.get(room.paletteName);
    const status = room.own ? 'own colours'
      : !keyed ? `${room.paletteName}, not converted`
        : `${room.paletteName}, ${percent(keyed, total)} painted by palette`;
    console.log(`${pad(id, 32)} L${room.json.level}  ${status}${palette || room.own ? '' : '  (no such palette!)'}`);
    if (room.json.instances && room.json.palette === undefined) {
      const levels = new Set(room.json.instances.map((instance) => instance.level ?? room.json.level));
      levels.delete(room.json.level);
      for (const level of levels) {
        const name = levelPaletteName(level);
        console.log(`    L${level} instances: ${name}${keyed && !ROOM_PALETTES.has(name) ? '  (no such palette!)' : ''}`);
      }
    }
    for (const layer of room.layers) {
      for (const miss of scanKeyColors(layer.rgba, layer.width).nearMisses) {
        console.log(`    ! ${layer.file}: ${hex(miss.color)} ×${miss.count} at (${miss.x}, ${miss.y}) is almost key "${miss.slot}"`);
      }
    }
    if (!palette || room.own) continue;
    const planned = planConversion(counts, palette, DEFAULT_MAX_DELTA);
    const candidates = [...counts]
      .filter(([color]) => !KEY_SET.has(color))
      .map(([color, n]) => ({ color, n, ...nearestSlot(color, palette) }))
      .filter((c) => c.distance <= CANDIDATE_DELTA)
      .sort((a, b) => b.n - a.n);
    for (const c of candidates) {
      const verdict = planned.has(c.color) ? 'convertible' : 'close: needs a larger --max-delta, or repaint';
      console.log(`    ${hex(c.color)} ${pad(percent(c.n, total), 6)} ~ ${pad(c.slot, 9)} ΔE ${c.distance.toFixed(3)}  ${verdict}`);
    }
  }
}

// ---- preview ---------------------------------------------------------------------------------

const CELL = { w: 300, h: 150, gap: 12, label: 26, marker: 20 };
const escapeXml = (text) => text.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
const label = (text, width, height, size = 14, colour = '#d7dde3') => Buffer.from(
  `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
  `<text x="4" y="${height - 8}" font-family="Menlo, monospace" font-size="${size}" fill="${colour}">${escapeXml(text)}</text></svg>`,
);

/** Layers stacked over the feed's backdrop colour, painted with `palette` (null: as painted). */
async function flatten(layers, palette) {
  const [first] = layers;
  return sharp({ create: { width: first.width, height: first.height, channels: 4, background: '#05080d' } })
    .composite(layers.map((layer) => {
      const rgba = Buffer.from(layer.rgba);
      if (palette) paintPixels(rgba, paletteSwap(palette));
      return { input: rgba, raw: { width: layer.width, height: layer.height, channels: 4 } };
    }))
    .png().toBuffer();
}

/** A room flattened with one palette and shrunk (never enlarged) into a contact-sheet cell. */
async function paintedThumbnail(room, palette) {
  const [first] = room.layers;
  const flat = await flatten(room.layers, palette);
  const scale = Math.min(CELL.w / first.width, CELL.h / first.height, 1);
  return sharp(flat).resize(Math.max(1, Math.round(first.width * scale)), Math.max(1, Math.round(first.height * scale)), { kernel: 'nearest' }).png().toBuffer();
}

function swatches(palette) {
  const size = Math.floor(CELL.w / PALETTE_SLOTS.length);
  return Buffer.from(`<svg width="${CELL.w}" height="18" xmlns="http://www.w3.org/2000/svg">${PALETTE_SLOTS.map((slot, i) =>
    `<rect x="${i * size}" y="0" width="${size - 2}" height="18" fill="${hex(palette[slot])}"/>`).join('')}</svg>`);
}

async function preview(ids, out) {
  const rooms = await Promise.all((ids.length ? ids : await roomIds()).map(readRoomFolder));
  const shown = ids.length ? rooms : rooms.filter((room) => !room.own && room.layers.some((layer) =>
    Object.values(scanKeyColors(layer.rgba, layer.width).keyed).some(Boolean)));
  if (!shown.length) throw new Error('No rooms use key colours yet; pass room ids to preview them anyway.');
  const palettes = [['as painted', null], ...ROOM_PALETTES];
  const header = CELL.label + 18 + CELL.gap;
  const rowLabel = 260;
  const width = rowLabel + palettes.length * (CELL.w + CELL.gap);
  const rowHeight = CELL.h + CELL.marker + CELL.gap;
  const height = header + shown.length * rowHeight;
  const parts = [];
  for (const [column, [name, palette]] of palettes.entries()) {
    const left = rowLabel + column * (CELL.w + CELL.gap);
    parts.push({ input: label(name, CELL.w, CELL.label, 16), left, top: 0 });
    if (palette) parts.push({ input: swatches(palette), left, top: CELL.label });
  }
  for (const [row, room] of shown.entries()) {
    const top = header + row * rowHeight;
    const own = room.paletteName ?? OWN_PALETTE;
    parts.push({ input: label(room.id, rowLabel, 24, 13), left: 0, top: top + 4 });
    parts.push({ input: label(`L${room.json.level} · ${own}`, rowLabel, 24, 12, '#7f8a94'), left: 0, top: top + 26 });
    for (const [column, [name, palette]] of palettes.entries()) {
      const thumb = await paintedThumbnail(room, palette);
      parts.push({ input: thumb, left: rowLabel + column * (CELL.w + CELL.gap), top });
      if (name === room.paletteName) {
        const { height: drawn } = await sharp(thumb).metadata();
        parts.push({ input: label('▲ in game', CELL.w, CELL.marker, 12, '#4fe0ab'), left: rowLabel + column * (CELL.w + CELL.gap), top: top + drawn });
      }
    }
  }
  const png = await sharp({ create: { width, height, channels: 4, background: '#0b1016' } }).composite(parts).png().toBuffer();
  await writeFile(out, png);
  console.log(`Wrote ${out} (${shown.length} rooms × ${palettes.length} columns).`);
}

// ---- convert ---------------------------------------------------------------------------------

async function convert(ids, { to, maxDelta, write }) {
  const outDir = path.join(tmpdir(), 'axion-palette-convert');
  await mkdir(outDir, { recursive: true });
  for (const id of ids) {
    const room = await readRoomFolder(id);
    if (room.own && !to) {
      console.log(`${id}: "palette": "own" — skipped (pass --to <palette> to convert anyway).`);
      continue;
    }
    const name = to ?? room.paletteName;
    const palette = ROOM_PALETTES.get(name);
    if (!palette) throw new Error(`${id}: no "${name}" palette in palettes.json.`);
    const counts = colorCounts(room.layers);
    const total = totalPixels(counts);
    const toKey = planConversion(counts, palette, maxDelta);
    console.log(`${id} → ${name}`);
    for (const [color, n] of [...counts].sort((a, b) => b[1] - a[1])) {
      if (KEY_SET.has(color)) continue;
      const { slot, distance } = nearestSlot(color, palette);
      const converts = toKey.has(color);
      console.log(`    ${hex(color)} ${pad(percent(n, total), 6)} ${converts ? `→ ${pad(slot, 9)}` : `  kept     `} (nearest ${slot}, ΔE ${distance.toFixed(3)})`);
    }
    if (!toKey.size) {
      console.log('    nothing within --max-delta; unchanged.');
      continue;
    }
    const converted = room.layers.map((layer) => {
      const rgba = Buffer.from(layer.rgba);
      paintPixels(rgba, toKey);
      return { ...layer, rgba };
    });
    if (write) {
      for (const layer of converted) await writeFile(path.join(room.folder, layer.file), await encodePng(layer));
      if (to && to !== room.paletteName) console.log(`    note: set "palette": "${to}" in room.json to use this palette in game.`);
      console.log(`    wrote ${converted.map((layer) => layer.file).join(', ')}`);
    } else {
      const before = await flatten(room.layers, null);
      const after = await flatten(converted, palette);
      const { width, height } = await sharp(before).metadata();
      const file = path.join(outDir, `${id}.png`);
      await sharp({ create: { width: width * 2 + 8, height, channels: 4, background: '#0b1016' } })
        .composite([{ input: before, left: 0, top: 0 }, { input: after, left: width + 8, top: 0 }]).png().toFile(file);
      console.log(`    dry run: before | after in game → ${file}`);
    }
  }
}

// ---- CLI -------------------------------------------------------------------------------------

function option(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const [, value] = args.splice(index, 2);
  if (value === undefined) throw new Error(`${name} needs a value.`);
  return value;
}

const [command = 'report', ...args] = process.argv.slice(2);
try {
  if (command === 'report') await report();
  else if (command === 'preview') {
    const out = option(args, '--out') ?? path.join(tmpdir(), 'axion-palette-preview.png');
    await preview(args, path.resolve(out));
  } else if (command === 'convert') {
    const to = option(args, '--to');
    const maxDelta = Number(option(args, '--max-delta') ?? DEFAULT_MAX_DELTA);
    const write = args.includes('--write');
    const all = args.includes('--all');
    const ids = all ? await roomIds() : args.filter((arg) => !arg.startsWith('--'));
    if (!ids.length || !Number.isFinite(maxDelta)) throw new Error('Usage: convert <room-id ...|--all> [--to <palette>] [--max-delta 0.015] [--write]');
    await convert(ids, { to, maxDelta, write });
  } else {
    throw new Error(`Unknown command "${command}". Use report, preview or convert.`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
