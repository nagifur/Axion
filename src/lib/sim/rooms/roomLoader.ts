// Build-time only: reads room folders from src/sim_assets/rooms/<id>/ and checks them.
// A room folder holds room.png (the art), nav_map.png (where feet can go) and room.json
// (name, props, and which room each door leads to). Optional fg_*.png layers can cover occupants.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { NavMapError, parseNavMap } from './navMap.ts';
import type { RoomData } from './room.ts';
import { checkShafts, linkRooms, orderRooms, roomJsonPath, type LoadedRoom } from './facilityLayout.ts';
import { SIM_ASSETS_DIR, checkDoorAssets, imageSize, loadItemArt } from './roomAssets.ts';
import { readCamera, readDoors, readElevator, readExits, readInstances, type RoomInstance } from './roomJson.ts';
import { readItems, readProps } from './roomPlacements.ts';
import { isRoomType, ROOM_TYPES, type RoomType } from './roomTypes.ts';
import { measureShape, type RoomShape } from './roomShape.ts';
import { levelPaletteName, roomPaletteChoice } from './roomPalettes.ts';
import { hasKeyedArt, paintableLayers, requireRoomPalette } from './roomArt.ts';

export { checkShafts, linkRooms, orderRooms } from './facilityLayout.ts';
export { SIM_ASSETS_DIR, itemPreview, listPropTypes, loadItemArt, propPreview } from './roomAssets.ts';

interface RoomJson {
  roomType?: unknown;
  name?: unknown;
  level?: unknown;
  camera?: unknown;
  props?: unknown;
  items?: unknown;
  exits?: unknown;
  elevators?: unknown;
  doors?: unknown;
  disconnectedFloors?: unknown;
  cameraGroup?: unknown;
  containmentCell?: unknown;
  restroom?: unknown;
  instances?: unknown;
  foregroundDepths?: unknown;
  palette?: unknown;
}

export interface RoomLayoutJson {
  props: unknown[];
  items: unknown[];
}

type UnlabelledRoom = Omit<LoadedRoom, 'data'> & {
  data: Omit<RoomData, 'camera'> & { camera?: string };
};

type RoomSource = UnlabelledRoom & { instances?: RoomInstance[] };

function labelCameras(rooms: UnlabelledRoom[]): LoadedRoom[] {
  const used = new Map<string, string>();
  for (const { data } of rooms) {
    if (data.camera === undefined) continue;
    const key = data.camera.toLowerCase();
    const previous = used.get(key);
    if (previous !== undefined) {
      throw new NavMapError(
        `${roomJsonPath(data.templateId ?? data.id)}: duplicate camera label "${data.camera}" on rooms "${previous}" and "${data.id}". ` +
        'Use unique custom labels or omit "camera" for automatic numbering.',
      );
    }
    used.set(key, data.id);
  }
  const next = new Map<number, number>();
  return rooms.map(({ data, ...room }) => {
    let camera = data.camera;
    if (camera === undefined) {
      let number = next.get(data.level) ?? 1;
      do {
        camera = `CAM ${data.level}-${String(number++).padStart(2, '0')}`;
      } while (used.has(camera.toLowerCase()));
      next.set(data.level, number);
      used.set(camera.toLowerCase(), data.id);
    }
    return { ...room, data: { ...data, camera } };
  });
}

/** The outline of a room's painted art; see roomShape.ts. */
async function readShape(file: string): Promise<RoomShape | undefined> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return measureShape(data, info.width, info.height);
}

interface RoomHeader {
  name: string;
  level: number;
  camera?: string;
  roomType?: RoomType;
  /** Set when room.json places the template several times. */
  instances?: RoomInstance[];
}

/** Checks room.json's descriptive fields and reads its "instances". */
function readHeader(json: RoomJson, where: string): RoomHeader {
  if (typeof json.name !== 'string' || !json.name.trim() || typeof json.level !== 'number' || !Number.isSafeInteger(json.level)) {
    throw new NavMapError(`${where}: needs "name" (non-empty text) and "level" (whole number).`);
  }
  const camera = readCamera(json.camera, where);
  if (json.cameraGroup !== undefined && (typeof json.cameraGroup !== 'string' || !json.cameraGroup.trim())) {
    throw new NavMapError(`${where}: "cameraGroup" needs a non-empty name.`);
  }
  if (json.roomType !== undefined && !isRoomType(json.roomType)) {
    throw new NavMapError(`${where}: "roomType" must be one of: ${Object.keys(ROOM_TYPES).join(', ')}.`);
  }
  for (const flag of ['containmentCell', 'restroom'] as const) {
    const value = json[flag];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new NavMapError(`${where}: "${flag}" must be true or false.`);
    }
  }
  let instances: RoomInstance[] | undefined;
  if (json.instances !== undefined) {
    if (json.exits !== undefined) {
      throw new NavMapError(`${where}: put "exits" on each instance, not on the template.`);
    }
    instances = readInstances(json.instances, where, { name: json.name, level: json.level });
  } else if (json.cameraGroup !== undefined) {
    throw new NavMapError(`${where}: "cameraGroup" requires "instances".`);
  }
  return { name: json.name, level: json.level, camera, roomType: json.roomType, instances };
}

/** Lists the fg_*.png layers, each of which must match room.png pixel for pixel. */
async function listForegrounds(folder: string, room: { width: number; height: number }, label: string): Promise<string[]> {
  const foregrounds = (await readdir(folder, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^fg_.+\.png$/.test(entry.name))
    .map((entry) => entry.name).sort();
  for (const file of foregrounds) {
    const size = await imageSize(path.join(folder, file));
    if (size.width !== room.width || size.height !== room.height) {
      throw new NavMapError(
        `${label}/${file} is ${size.width}×${size.height} but room.png is ${room.width}×${room.height}. They must match pixel for pixel.`,
      );
    }
  }
  return foregrounds;
}

/** The floor Y at which each foreground layer starts covering occupants. */
function readForegroundDepths(raw: unknown, foregrounds: string[], height: number, where: string): Record<string, number> {
  const depths: Record<string, number> = {};
  if (raw === undefined) return depths;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new NavMapError(`${where}: "foregroundDepths" must be an object mapping fg_*.png filenames to floor Y coordinates.`);
  }
  for (const [file, depth] of Object.entries(raw)) {
    if (!foregrounds.includes(file)) {
      throw new NavMapError(`${where}: "foregroundDepths" mentions "${file}", but no matching fg_*.png layer exists.`);
    }
    if (typeof depth !== 'number' || !Number.isFinite(depth) || depth < 0 || depth > height) {
      throw new NavMapError(`${where}: "foregroundDepths" for "${file}" must be a finite floor Y between 0 and ${height}.`);
    }
    depths[file] = depth;
  }
  return depths;
}

/**
 * Picks the palette for art painted in key colours, or none when the room opts out or has no
 * keyed art. Also gives each instance its own palette (`instance.palette`) from its level.
 */
async function readPalette(
  json: RoomJson, level: number, instances: RoomInstance[] | undefined, folder: string, foregrounds: string[], label: string,
): Promise<string | undefined> {
  const where = `${label}/room.json`;
  let choice: string | null;
  try {
    choice = roomPaletteChoice(json.palette, level, where);
  } catch (error) {
    throw new NavMapError(error instanceof Error ? error.message : String(error));
  }
  if (choice === null || !await hasKeyedArt(folder, paintableLayers({ foregrounds }), label)) return undefined;
  const palette = requireRoomPalette(choice, where);
  for (const instance of instances ?? []) {
    const instanceChoice = json.palette === undefined ? levelPaletteName(instance.level) : palette;
    instance.palette = requireRoomPalette(instanceChoice, `${where}: instance "${instance.id}"`);
  }
  return palette;
}

async function readNav(folder: string, room: { width: number; height: number }, disconnectedFloors: unknown, label: string): Promise<RoomData['nav']> {
  const { data, info } = await sharp(path.join(folder, 'nav_map.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== room.width || info.height !== room.height) {
    throw new NavMapError(
      `${label}/nav_map.png is ${info.width}×${info.height} but room.png is ${room.width}×${room.height}. They must match pixel for pixel.`,
    );
  }
  if (disconnectedFloors !== undefined && typeof disconnectedFloors !== 'boolean') {
    throw new NavMapError(`${label}/room.json: "disconnectedFloors" must be true or false.`);
  }
  return parseNavMap(data, info.width, info.height, `${label}/nav_map.png`, disconnectedFloors === true);
}

async function readRoom(id: string, assetsDir: string, layout?: RoomLayoutJson): Promise<RoomSource> {
  const folder = path.join(assetsDir, 'rooms', id);
  const label = `sim_assets/rooms/${id}`;
  const where = `${label}/room.json`;
  const json = JSON.parse(await readFile(path.join(folder, 'room.json'), 'utf8')) as RoomJson;
  if (layout) Object.assign(json, layout);

  const { name, level, camera, roomType, instances } = readHeader(json, where);
  const room = await imageSize(path.join(folder, 'room.png'));
  const shape = await readShape(path.join(folder, 'room.png'));
  const foregrounds = await listForegrounds(folder, room, label);
  const foregroundDepths = readForegroundDepths(json.foregroundDepths, foregrounds, room.height, where);
  const palette = await readPalette(json, level, instances, folder, foregrounds, label);
  const nav = await readNav(folder, room, json.disconnectedFloors, label);
  const props = await readProps(json.props, where, assetsDir);
  const items = await readItems(json.items, where, assetsDir);

  return {
    data: {
      id, name, level, camera, width: room.width, height: room.height,
      ...(shape ? { shape } : {}),
      ...(palette ? { palette } : {}),
      nav, props, items, links: {}, doors: readDoors(json.doors, id, nav), elevator: readElevator(json.elevators, id, nav),
      ...(foregrounds.length ? { foregrounds } : {}),
      ...(Object.keys(foregroundDepths).length ? { foregroundDepths } : {}),
      ...(typeof json.cameraGroup === 'string' ? { cameraGroup: json.cameraGroup } : {}),
      ...(json.containmentCell ? { containmentCell: true } : {}),
      ...(json.restroom ? { restroom: true } : {}),
      ...(roomType !== undefined ? { roomType } : {}),
    },
    exits: readExits(json.exits, where),
    instances,
  };
}

/** Check editor changes with the same asset, state and coordinate rules as loading a room. */
export async function validateRoomLayout(id: string, layout: RoomLayoutJson, assetsDir = SIM_ASSETS_DIR): Promise<void> {
  await readRoom(id, assetsDir, layout);
}

/** Loads a room folder on its own, using template defaults and without linking doors. */
export async function loadRoom(id: string, assetsDir = SIM_ASSETS_DIR): Promise<RoomData> {
  const [{ data }] = labelCameras([await readRoom(id, assetsDir)]);
  await checkDoorAssets([data], assetsDir);
  return data;
}

/** Loads every room folder, links their doors and elevators together, and orders them for the camera map. */
export async function loadFacility(assetsDir = SIM_ASSETS_DIR): Promise<RoomData[]> {
  await loadItemArt(assetsDir);
  const folders = await readdir(path.join(assetsDir, 'rooms'), { withFileTypes: true });
  const ids = folders.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const templates = await Promise.all(ids.map((id) => readRoom(id, assetsDir)));
  const expanded = templates.flatMap((template): UnlabelledRoom[] => template.instances
    ? template.instances.map(({ exits, ...placement }) => ({
      data: { ...structuredClone(template.data), ...placement, templateId: template.data.id },
      exits,
    }))
    : [template]);
  const seen = new Set<string>();
  for (const room of expanded) {
    if (seen.has(room.data.id)) throw new NavMapError(`Duplicate room ID "${room.data.id}". Each room instance needs a unique ID.`);
    seen.add(room.data.id);
  }
  const rooms = labelCameras(expanded);
  linkRooms(rooms);
  await checkDoorAssets(rooms.map((room) => room.data), assetsDir);
  checkShafts(rooms.map((room) => room.data));
  return orderRooms(rooms.map((room) => room.data));
}
