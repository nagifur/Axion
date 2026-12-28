// Validators for the plain-data parts of a room.json: camera label, exits, doors, elevator and
// instances. They check shapes and values only, so no filesystem access. Each throws a NavMapError
// that names the file and the entry to fix.

import { NavMapError, type NavExit } from './navMap.ts';
import type { RoomData } from './room.ts';
import { DOOR_STYLES, isDoorStyle, type DoorConfig } from '../facility/door.ts';
import { roomJsonPath, type DeclaredExit } from './facilityLayout.ts';

/** One placement of a template room: a unique id and the fields it may override. */
export interface RoomInstance {
  id: string;
  name: string;
  level: number;
  camera?: string;
  palette?: string;
  exits: Map<string, DeclaredExit>;
}

const DOOR_KEYS = ['clearance', 'axionEntrance', 'big', 'style', 'cell', 'artSide', 'offset', 'panelOffset'];
const INSTANCE_KEYS = ['id', 'name', 'level', 'camera', 'exits'];

export function readCamera(raw: unknown, label: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new NavMapError(`${label}: "camera" needs a non-empty custom label, or omit it for automatic numbering.`);
  }
  return raw.trim();
}

export function readExits(raw: unknown, label: string): Map<string, DeclaredExit> {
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

/** An optional whole-number { x, y } nudge for a door or its panel. */
function readOffset(value: Record<string, unknown>, key: 'offset' | 'panelOffset', where: string) {
  const point = key in value ? value[key] : undefined;
  if (point === undefined) return undefined;
  if (!point || typeof point !== 'object' || Array.isArray(point) ||
    !('x' in point) || !('y' in point) || typeof point.x !== 'number' || typeof point.y !== 'number' ||
    !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y) ||
    Object.keys(point).some((name) => name !== 'x' && name !== 'y')) {
    throw new NavMapError(`${where} "${key}" needs whole-number "x" and "y".`);
  }
  return { x: point.x, y: point.y };
}

/** One entry of "doors": `where` names the file and door, `exit` is the painted passage it configures. */
function readDoor(value: Record<string, unknown>, exit: NavExit, where: string): DoorConfig {
  for (const key of Object.keys(value)) {
    if (!DOOR_KEYS.includes(key)) throw new NavMapError(`${where} has unknown property "${key}".`);
  }
  const clearance = 'clearance' in value ? value.clearance : undefined;
  if (typeof clearance !== 'number' || !Number.isSafeInteger(clearance) || clearance < 0) {
    throw new NavMapError(`${where} needs a non-negative whole-number "clearance".`);
  }
  const axionEntrance = 'axionEntrance' in value ? value.axionEntrance : undefined;
  if (axionEntrance !== undefined && typeof axionEntrance !== 'boolean') {
    throw new NavMapError(`${where} "axionEntrance" must be true or false.`);
  }
  const big = 'big' in value ? value.big : undefined;
  if (big !== undefined && typeof big !== 'boolean') {
    throw new NavMapError(`${where} "big" must be true or false.`);
  }
  const style: unknown = 'style' in value ? value.style : undefined;
  if (style !== undefined && !isDoorStyle(style)) {
    throw new NavMapError(`${where} "style" must be ${Object.keys(DOOR_STYLES).map((name) => `"${name}"`).join(' or ')}.`);
  }
  if (style !== undefined && (!DOOR_STYLES[style].sides.some((side) => side === exit.side) || big === true)) {
    throw new NavMapError(`${where} "${style}" style only supports ${DOOR_STYLES[style].sides.map((side) => `${side}-facing`).join(' or ')}, non-big doors.`);
  }
  const cell = 'cell' in value ? value.cell : undefined;
  if (cell !== undefined && typeof cell !== 'boolean') {
    throw new NavMapError(`${where} "cell" must be true or false.`);
  }
  const artSide = 'artSide' in value ? value.artSide : undefined;
  if (artSide !== undefined && ((artSide !== 'west' && artSide !== 'east') || (exit.side !== 'west' && exit.side !== 'east'))) {
    throw new NavMapError(`${where} "artSide" must be "west" or "east" on a side-wall door.`);
  }
  const offset = readOffset(value, 'offset', where);
  const panelOffset = readOffset(value, 'panelOffset', where);
  if (style && DOOR_STYLES[style].panel.integrated && panelOffset) {
    throw new NavMapError(`${where} has a built-in panel; use "offset" instead of "panelOffset".`);
  }
  return {
    clearance,
    ...(axionEntrance !== undefined ? { axionEntrance } : {}),
    ...(big !== undefined ? { big } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(cell !== undefined ? { cell } : {}),
    ...(artSide !== undefined ? { artSide } : {}),
    ...(offset ? { offset } : {}),
    ...(panelOffset ? { panelOffset } : {}),
  };
}

export function readDoors(raw: unknown, id: string, nav: RoomData['nav']): Record<string, DoorConfig> {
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
    doors[door] = readDoor(value, exit, `${roomJsonPath(id)}: door "${door}"`);
  }
  return doors;
}

/** The optional "elevators" entry: { "shaft": "main", "big": true }. */
export function readElevator(raw: unknown, id: string, nav: RoomData['nav']): RoomData['elevator'] {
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

function readInstance(entry: unknown, index: number, label: string, defaults: { name: string; level: number }): RoomInstance {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
    !('id' in entry) || typeof entry.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id)) {
    throw new NavMapError(`${label}: instance ${index + 1} needs a kebab-case "id".`);
  }
  const where = `${label}: instance ${index + 1}`;
  for (const key of Object.keys(entry)) {
    if (!INSTANCE_KEYS.includes(key)) throw new NavMapError(`${where} has unknown property "${key}".`);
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
}

/** The "instances" list: each entry places the template again under its own id. */
export function readInstances(raw: unknown, label: string, defaults: { name: string; level: number }): RoomInstance[] {
  if (!Array.isArray(raw) || !raw.length) {
    throw new NavMapError(`${label}: "instances" needs a non-empty array.`);
  }
  return raw.map((entry: unknown, index) => readInstance(entry, index, label, defaults));
}
