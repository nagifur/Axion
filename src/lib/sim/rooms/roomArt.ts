// Build-time only: checks room art against its level palette and paints the key colours.
// The browser never recolours anything; painted layers are served as plain sRGB PNGs from
// src/pages/sim-art/[room]/[layer].png.ts, so every renderer draws them like any other image.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { NavMapError } from './navMap.ts';
import type { RoomData } from './room.ts';
import {
  hex, KEY_COLORS, paintPixels, PALETTE_SLOTS, PALETTES_FILE, paletteSwap, ROOM_PALETTES, scanKeyColors,
  type RoomPalette,
} from './roomPalettes.ts';

export interface ArtLayer {
  /** Folder-relative file name: room.png or fg_*.png. */
  file: string;
  rgba: Buffer;
  width: number;
  height: number;
  /** Has an embedded colour profile, which shifts colours when converted to sRGB. */
  profiled: boolean;
}

/** RGBA pixels as the browser shows them: converted to sRGB, whatever the file's colour profile. */
export async function readArtLayer(folder: string, file: string): Promise<ArtLayer> {
  const image = sharp(path.join(folder, file));
  const { hasProfile } = await image.metadata();
  const { data, info } = await image.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { file, rgba: data, width: info.width, height: info.height, profiled: !!hasProfile };
}

/** Every layer of a room folder that a palette applies to. */
export const paintableLayers = (room: Pick<RoomData, 'foregrounds'>) => ['room.png', ...(room.foregrounds ?? [])];

/**
 * Decides which palette paints a room's art, given its room.json choice (null = "own").
 * Returns undefined when nothing needs painting. Throws for near-miss key colours, which would
 * otherwise silently stay grey, and for key colours on a level without a palette.
 */
export async function checkRoomPalette(folder: string, files: string[], choice: string | null, label: string): Promise<string | undefined> {
  if (choice === null) return undefined;
  let keyed = 0;
  for (const file of files) {
    const layer = await readArtLayer(folder, file);
    const scan = scanKeyColors(layer.rgba, layer.width);
    if (scan.nearMisses.length) {
      const [first] = scan.nearMisses.sort((a, b) => b.count - a.count);
      const others = scan.nearMisses.length - 1;
      throw new NavMapError(
        `${label}/${file} has ${hex(first.color)} at (${first.x}, ${first.y}) and ${first.count - 1} more pixels, ` +
        `almost the "${first.slot}" key colour ${hex(KEY_COLORS[first.slot])}${others ? ` (plus ${others} other near-key colours)` : ''}. ` +
        'Key colours must match exactly to be repainted. ' +
        (layer.profiled
          ? 'This PNG has an embedded colour profile; export it as plain sRGB (or without a profile).'
          : 'Repaint it with the exact key colour, avoiding soft brushes and anti-aliasing.') +
        ` Or add "palette": "own" to room.json to keep this room's colours as painted.`,
      );
    }
    keyed += PALETTE_SLOTS.reduce((sum, slot) => sum + scan.keyed[slot], 0);
  }
  if (!keyed) return undefined;
  if (!ROOM_PALETTES.has(choice)) {
    throw new NavMapError(
      `${label}: the art uses palette key colours, but ${PALETTES_FILE} has no "${choice}" palette. ` +
      `Add one (a "base" colour is enough), or set "palette" in room.json.`,
    );
  }
  return choice;
}

/** A layer's pixels with its palette applied. */
export async function paintArtLayer(folder: string, file: string, palette: RoomPalette) {
  const layer = await readArtLayer(folder, file);
  paintPixels(layer.rgba, paletteSwap(palette));
  return layer;
}

export async function encodePng({ rgba, width, height }: Pick<ArtLayer, 'rgba' | 'width' | 'height'>): Promise<Buffer> {
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
}

export interface PaintedLayer {
  /** Room folder (the template's, for camera groups). */
  room: string;
  file: string;
  palette: string;
  /** Site path, without base or version: sim-art/<room>/<layer>.png. */
  route: string;
}

/** The painted art layers needed by a facility, once per room folder. */
export function paintedLayers(rooms: RoomData[]): PaintedLayer[] {
  const layers = new Map<string, PaintedLayer>();
  for (const room of rooms) {
    if (!room.palette) continue;
    const folder = room.templateId ?? room.id;
    for (const file of paintableLayers(room)) {
      const route = `sim-art/${folder}/${file}`;
      layers.set(route, { room: folder, file, palette: room.palette, route });
    }
  }
  return [...layers.values()];
}

/**
 * Short content hash of a painted layer's inputs (source PNG and palette colours), appended to its
 * URL so browsers fetch new art after a palette or painting change, and cache it otherwise.
 */
export async function paintedLayerVersion(layer: PaintedLayer, assetsDir: string): Promise<string> {
  const hash = createHash('sha256');
  hash.update(await readFile(path.join(assetsDir, 'rooms', layer.room, layer.file)));
  hash.update(JSON.stringify(ROOM_PALETTES.get(layer.palette)));
  return hash.digest('hex').slice(0, 10);
}
