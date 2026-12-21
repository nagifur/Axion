// Build-time only: reads room folders from src/sim_assets/rooms/<id>/ and checks them.
// A room folder holds room.png (the art), nav_map.png (where feet can go) and room.json
// (name, props, and which room each door leads to). Optional fg_*.png layers can cover occupants.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { NavMapError, parseNavMap } from './navMap.ts';
import type { PlacedProp, RoomData } from './room.ts';
import { itemFrame } from '../rendering/itemSprites.ts';
import { propFrame, type PropSheetImage } from '../props/propSprites.ts';
import { isPropSide, propSheetFeatures, propTypeOf } from '../props/propTypes.ts';
import { itemAssetType, type PlacedItem } from '../items/item.ts';
import { DOOR_STYLES, isDoorStyle, type DoorConfig } from '../facility/door.ts';
import { checkShafts, linkRooms, orderRooms, roomJsonPath, type DeclaredExit, type LoadedRoom } from './facilityLayout.ts';
import { SIM_ASSETS_DIR, checkDoorAssets, imageSize, itemImage, listPropTypes, loadItemArt, propImage } from './roomAssets.ts';
import { isRoomType, ROOM_TYPES } from './roomTypes.ts';
import { isPropLayer } from '../props/prop.ts';
import { measureShape, type RoomShape } from './roomShape.ts';
import { levelPaletteName, roomPaletteChoice } from './roomPalettes.ts';
import { hasKeyedArt, paintableLayers, requireRoomPalette } from './roomArt.ts';

export { checkShafts, linkRooms, orderRooms, type LoadedRoom } from './facilityLayout.ts';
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

interface RoomInstance {
  id: string;
  name: string;
  level: number;
  camera?: string;
  palette?: string;
  exits: Map<string, DeclaredExit>;
}

type RoomSource = UnlabelledRoom & { instances?: RoomInstance[] };

function readCamera(raw: unknown, label: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new NavMapError(`${label}: "camera" needs a non-empty custom label, or omit it for automatic numbering.`);
  }
  return raw.trim();
}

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

function readExits(raw: unknown, label: string): Map<string, DeclaredExit> {
  const exits = new Map<string, DeclaredExit>();
  if (raw === undefined) return exits;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new NavMapError(`${label}: "exits" should look like { "west": "other-room-id" }.`);
  }
  for (const [door, value] of Object.entries(raw)) {
    if (typeof value === 'string') exits.set(door, { room: value });
    else if (value && typeof value === 'object' && typeof value.room === 'string' && (value.door === undefined || typeof value.door === 'string')) {
      exits.set(door, { room: value.room, door: value.door });
    } else {
      throw new NavMapError(`${label}: exit "${door}" should be a room ID, or { "room": "...", "door": "..." }.`);
    }
  }
  return exits;
}

function readDoors(raw: unknown, id: string, nav: RoomData['nav']): Record<string, DoorConfig> {
  const doors: Record<string, DoorConfig> = {};
  if (raw === undefined) return doors;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new NavMapError(`${roomJsonPath(id)}: "doors" must be an object keyed by passage id.`);
  }
  for (const [door, value] of Object.entries(raw)) {
    const exit = nav.exits.find((candidate) => candidate.kind === 'door' && candidate.id === door);
    if (!exit) {
      const available = nav.exits.filter((exit) => exit.kind === 'door').map((exit) => exit.id);
      throw new NavMapError(`${roomJsonPath(id)}: "doors" mentions passage "${door}", but nav_map.png has: ${available.join(', ') || 'no doors'}.`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" needs { "clearance": 0 }.`);
    }
    for (const key of Object.keys(value)) {
      if (key !== 'clearance' && key !== 'big' && key !== 'style' && key !== 'cell' && key !== 'artSide' && key !== 'offset' && key !== 'panelOffset') {
        throw new NavMapError(`${roomJsonPath(id)}: door "${door}" has unknown property "${key}".`);
      }
    }
    const clearance = 'clearance' in value ? value.clearance : undefined;
    if (typeof clearance !== 'number' || !Number.isSafeInteger(clearance) || clearance < 0) {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" needs a non-negative whole-number "clearance".`);
    }
    const big = 'big' in value ? value.big : undefined;
    if (big !== undefined && typeof big !== 'boolean') {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" "big" must be true or false.`);
    }
    const style: unknown = 'style' in value ? value.style : undefined;
    if (style !== undefined && !isDoorStyle(style)) {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" "style" must be ${Object.keys(DOOR_STYLES).map((name) => `"${name}"`).join(' or ')}.`);
    }
    if (style !== undefined && (!DOOR_STYLES[style].sides.some((side) => side === exit.side) || big === true)) {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" "${style}" style only supports ${DOOR_STYLES[style].sides.map((side) => `${side}-facing`).join(' or ')}, non-big doors.`);
    }
    const cell = 'cell' in value ? value.cell : undefined;
    if (cell !== undefined && typeof cell !== 'boolean') {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" "cell" must be true or false.`);
    }
    const artSide = 'artSide' in value ? value.artSide : undefined;
    if (artSide !== undefined && ((artSide !== 'west' && artSide !== 'east') || (exit.side !== 'west' && exit.side !== 'east'))) {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" "artSide" must be "west" or "east" on a side-wall door.`);
    }
    const offset = (key: 'offset' | 'panelOffset') => {
      const point = key in value ? value[key] : undefined;
      if (point === undefined) return undefined;
      if (!point || typeof point !== 'object' || Array.isArray(point) ||
        !('x' in point) || !('y' in point) || typeof point.x !== 'number' || typeof point.y !== 'number' ||
        !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y) ||
        Object.keys(point).some((name) => name !== 'x' && name !== 'y')) {
        throw new NavMapError(`${roomJsonPath(id)}: door "${door}" "${key}" needs whole-number "x" and "y".`);
      }
      return { x: point.x, y: point.y };
    };
    const doorOffset = offset('offset');
    const panelOffset = offset('panelOffset');
    if (style && DOOR_STYLES[style].panel.integrated && panelOffset) {
      throw new NavMapError(`${roomJsonPath(id)}: door "${door}" has a built-in panel; use "offset" instead of "panelOffset".`);
    }
    doors[door] = {
      clearance,
      ...(big !== undefined ? { big } : {}),
      ...(style !== undefined ? { style } : {}),
      ...(cell !== undefined ? { cell } : {}),
      ...(artSide !== undefined ? { artSide } : {}),
      ...(doorOffset ? { offset: doorOffset } : {}),
      ...(panelOffset ? { panelOffset } : {}),
    };
  }
  return doors;
}

/** "elevators": { "shaft": "main", "big": true }. */
/** The outline of a room's painted art; see roomShape.ts. */
async function readShape(file: string): Promise<RoomShape | undefined> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return measureShape(data, info.width, info.height);
}

function readElevator(raw: unknown, id: string, nav: RoomData['nav']): RoomData['elevator'] {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new NavMapError(`${roomJsonPath(id)}: "elevators" should look like { "shaft": "main", "big": true }.`);
  }
  if (!nav.exits.some((exit) => exit.kind === 'elevator')) {
    throw new NavMapError(`${roomJsonPath(id)}: "elevators" is configured, but nav_map.png has no elevator.`);
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'shaft' && key !== 'big') {
      throw new NavMapError(`${roomJsonPath(id)}: unknown elevator property "${key}"; use "shaft" for the shaft name and "big" for a large car.`);
    }
  }
  const shaft = 'shaft' in raw ? raw.shaft : undefined;
  const big = 'big' in raw ? raw.big : undefined;
  if (shaft !== undefined && (typeof shaft !== 'string' || !shaft.trim())) {
    throw new NavMapError(`${roomJsonPath(id)}: elevator "shaft" needs a non-empty name, e.g. "main".`);
  }
  if (big !== undefined && typeof big !== 'boolean') {
    throw new NavMapError(`${roomJsonPath(id)}: elevator "big" must be true or false.`);
  }
  return { shaft, big: big ?? false };
}

function readInstances(raw: unknown, label: string, defaults: { name: string; level: number }): RoomInstance[] {
  if (!Array.isArray(raw) || !raw.length) {
    throw new NavMapError(`${label}: "instances" needs a non-empty array.`);
  }
  return raw.map((entry: unknown, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      !('id' in entry) || typeof entry.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id)) {
      throw new NavMapError(`${label}: instance ${index + 1} needs a kebab-case "id".`);
    }
    const where = `${label}: instance ${index + 1}`;
    for (const key of Object.keys(entry)) {
      if (!['id', 'name', 'level', 'camera', 'exits'].includes(key)) {
        throw new NavMapError(`${where} has unknown property "${key}".`);
      }
    }
    const name = 'name' in entry ? entry.name : defaults.name;
    const level = 'level' in entry ? entry.level : defaults.level;
    if (typeof name !== 'string' || !name.trim()) {
      throw new NavMapError(`${where}: "name" must be non-empty text, or omit it to use the template name.`);
    }
    if (typeof level !== 'number' || !Number.isSafeInteger(level)) {
      throw new NavMapError(`${where}: "level" must be a whole number, or omit it to use the template level.`);
    }
    return {
      id: entry.id, name, level,
      camera: readCamera('camera' in entry ? entry.camera : undefined, where),
      exits: readExits('exits' in entry ? entry.exits : undefined, where),
    };
  });
}

async function readRoom(id: string, assetsDir: string, layout?: RoomLayoutJson): Promise<RoomSource> {
  const folder = path.join(assetsDir, 'rooms', id);
  const label = `sim_assets/rooms/${id}`;
  const json = JSON.parse(await readFile(path.join(folder, 'room.json'), 'utf8')) as RoomJson;
  if (layout) Object.assign(json, layout);

  if (typeof json.name !== 'string' || !json.name.trim() || typeof json.level !== 'number' || !Number.isSafeInteger(json.level)) {
    throw new NavMapError(`${label}/room.json: needs "name" (non-empty text) and "level" (whole number).`);
  }
  const camera = readCamera(json.camera, `${label}/room.json`);
  if (json.cameraGroup !== undefined && (typeof json.cameraGroup !== 'string' || !json.cameraGroup.trim())) {
    throw new NavMapError(`${label}/room.json: "cameraGroup" needs a non-empty name.`);
  }
  if (json.roomType !== undefined && !isRoomType(json.roomType)) {
    throw new NavMapError(`${label}/room.json: "roomType" must be one of: ${Object.keys(ROOM_TYPES).join(', ')}.`);
  }
  for (const flag of ['containmentCell', 'restroom'] as const) {
    const value = json[flag];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new NavMapError(`${label}/room.json: "${flag}" must be true or false.`);
    }
  }
  let instances: RoomInstance[] | undefined;
  if (json.instances !== undefined) {
    if (json.exits !== undefined) {
      throw new NavMapError(`${label}/room.json: put "exits" on each instance, not on the template.`);
    }
    instances = readInstances(json.instances, `${label}/room.json`, { name: json.name, level: json.level });
  } else if (json.cameraGroup !== undefined) {
    throw new NavMapError(`${label}/room.json: "cameraGroup" requires "instances".`);
  }

  const room = await imageSize(path.join(folder, 'room.png'));
  const shape = await readShape(path.join(folder, 'room.png'));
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
  const foregroundDepths: Record<string, number> = {};
  if (json.foregroundDepths !== undefined) {
    if (!json.foregroundDepths || typeof json.foregroundDepths !== 'object' || Array.isArray(json.foregroundDepths)) {
      throw new NavMapError(`${label}/room.json: "foregroundDepths" must be an object mapping fg_*.png filenames to floor Y coordinates.`);
    }
    for (const [file, depth] of Object.entries(json.foregroundDepths)) {
      if (!foregrounds.includes(file)) {
        throw new NavMapError(`${label}/room.json: "foregroundDepths" mentions "${file}", but no matching fg_*.png layer exists.`);
      }
      if (typeof depth !== 'number' || !Number.isFinite(depth) || depth < 0 || depth > room.height) {
        throw new NavMapError(`${label}/room.json: "foregroundDepths" for "${file}" must be a finite floor Y between 0 and ${room.height}.`);
      }
      foregroundDepths[file] = depth;
    }
  }
  let paletteChoice: string | null;
  try {
    paletteChoice = roomPaletteChoice(json.palette, json.level, `${label}/room.json`);
  } catch (error) {
    throw new NavMapError(error instanceof Error ? error.message : String(error));
  }
  let palette: string | undefined;
  if (paletteChoice !== null && await hasKeyedArt(folder, paintableLayers({ foregrounds }), label)) {
    palette = requireRoomPalette(paletteChoice, `${label}/room.json`);
    for (const instance of instances ?? []) {
      const choice = json.palette === undefined ? levelPaletteName(instance.level) : palette;
      instance.palette = requireRoomPalette(choice, `${label}/room.json: instance "${instance.id}"`);
    }
  }
  const { data, info } = await sharp(path.join(folder, 'nav_map.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== room.width || info.height !== room.height) {
    throw new NavMapError(
      `${label}/nav_map.png is ${info.width}×${info.height} but room.png is ${room.width}×${room.height}. They must match pixel for pixel.`,
    );
  }
  if (json.disconnectedFloors !== undefined && typeof json.disconnectedFloors !== 'boolean') {
    throw new NavMapError(`${label}/room.json: "disconnectedFloors" must be true or false.`);
  }
  const nav = parseNavMap(data, info.width, info.height, `${label}/nav_map.png`, json.disconnectedFloors === true);

  const props: PlacedProp[] = [];
  const entries = Array.isArray(json.props) ? json.props : [];
  const known = entries.length ? await listPropTypes(assetsDir) : [];
  const propImages = new Map<string, PropSheetImage>();
  for (const [index, entry] of entries.entries()) {
    const { type, x, y, flip, on, broken, interactionSide, layer } = entry ?? {};
    if (typeof type !== 'string' || !known.includes(type)) {
      throw new NavMapError(
        `${label}/room.json: prop ${index + 1} has unknown type "${type}". ` +
        `Known: ${known.join(', ')} (any image in sim_assets/props/ can be placed).`,
      );
    }
    if (!Number.isInteger(x) || !Number.isInteger(y) || (flip !== undefined && typeof flip !== 'boolean')) {
      throw new NavMapError(`${label}/room.json: prop ${index + 1} (${type}) needs whole-number "x"/"y" and an optional boolean "flip".`);
    }
    if (layer !== undefined && !isPropLayer(layer)) {
      throw new NavMapError(`${label}/room.json: prop ${index + 1} (${type}) "layer" must be "scene" or "foreground".`);
    }
    if (interactionSide !== undefined && !isPropSide(interactionSide)) {
      throw new NavMapError(`${label}/room.json: prop ${index + 1} (${type}) "interactionSide" must be "top", "bottom", "left", or "right".`);
    }
    const baseKind = propTypeOf(type);
    if (interactionSide !== undefined && baseKind.seats?.length) {
      throw new NavMapError(`${label}/room.json: prop ${index + 1} (${type}) uses seat positions, not "interactionSide".`);
    }
    let image = propImages.get(baseKind.asset);
    if (!image) {
      image = await propImage(path.join(assetsDir, 'props', `${baseKind.asset}.png`));
      propImages.set(baseKind.asset, image);
    }
    const frame = propFrame(baseKind.asset, image);
    const kind = propTypeOf(type, image);
    const start: PlacedProp['start'] = {};
    if (on !== undefined) {
      if (typeof on !== 'boolean' || !kind.switchable) {
        throw new NavMapError(`${label}/room.json: prop ${index + 1} (${type}) can't have "on"; only switchable props like lights can, as true or false.`);
      }
      if (!on) start.on = false;
    }
    if (broken !== undefined) {
      if (typeof broken !== 'boolean' || !kind.breakable) {
        throw new NavMapError(`${label}/room.json: prop ${index + 1} (${type}) can't have "broken"; only breakable props can, as true or false.`);
      }
      if (broken) start.broken = true;
    }
    const { asset } = kind;
    props.push({
      type, asset, x, y, w: frame.w, h: frame.h, flip: flip === true,
      ...(layer === 'foreground' ? { layer } : {}),
      ...(interactionSide !== undefined ? { interactionSide } : {}),
      ...propSheetFeatures(type, image),
      ...(Object.keys(start).length ? { start } : {}),
    });
  }

  const items: PlacedItem[] = [];
  if (json.items !== undefined && !Array.isArray(json.items)) {
    throw new NavMapError(`${label}/room.json: "items" must be an array.`);
  }
  if (Array.isArray(json.items) && json.items.length) {
    const knownItems = (await readdir(path.join(assetsDir, 'items')))
      .filter((file) => file.endsWith('.png')).map((file) => file.slice(0, -4));
    for (const [index, entry] of json.items.entries()) {
      const { type, x, y, flip } = entry ?? {};
      if (typeof type !== 'string' || !knownItems.includes(itemAssetType(type))) {
        throw new NavMapError(`${label}/room.json: item ${index + 1} has unknown type "${type}". Known: ${knownItems.join(', ')}.`);
      }
      if (!Number.isInteger(x) || !Number.isInteger(y) || (flip !== undefined && typeof flip !== 'boolean')) {
        throw new NavMapError(`${label}/room.json: item ${index + 1} needs whole-number "x"/"y" and an optional boolean "flip".`);
      }
      const assetType = itemAssetType(type);
      const frame = itemFrame(assetType, await itemImage(path.join(assetsDir, 'items', `${assetType}.png`)));
      items.push({ type, asset: `item:${assetType}`, x, y, w: frame.w, h: frame.h, flip: flip === true });
    }
  }

  return {
    data: {
      id, name: json.name, level: json.level, camera, width: room.width, height: room.height,
      ...(shape ? { shape } : {}),
      ...(palette ? { palette } : {}),
      nav, props, items, links: {}, doors: readDoors(json.doors, id, nav), elevator: readElevator(json.elevators, id, nav),
      ...(foregrounds.length ? { foregrounds } : {}),
      ...(Object.keys(foregroundDepths).length ? { foregroundDepths } : {}),
      ...(typeof json.cameraGroup === 'string' ? { cameraGroup: json.cameraGroup } : {}),
      ...(json.containmentCell ? { containmentCell: true } : {}),
      ...(json.restroom ? { restroom: true } : {}),
      ...(json.roomType !== undefined ? { roomType: json.roomType } : {}),
    },
    exits: readExits(json.exits, `${label}/room.json`),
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
