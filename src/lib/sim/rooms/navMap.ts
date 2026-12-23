// Shared 2D geometry (points, rectangles, segment tests) and the reader of a room's nav map: a
// pixel-exact copy of the room image painted with flat colours that tell the simulation where feet
// can go. Parsing runs at build time. It takes raw RGBA pixels instead of a file so it stays free
// of image libraries and can be unit tested.

export interface Point {
  x: number;
  y: number;
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function distanceToRect(point: Point, rect: Rect): number {
  return Math.hypot(
    Math.max(rect.x - point.x, 0, point.x - rect.x - rect.w),
    Math.max(rect.y - point.y, 0, point.y - rect.y - rect.h),
  );
}

function segmentRectInterval(from: Point, to: Point, rect: Rect): readonly [number, number] | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let enter = 0;
  let exit = 1;
  for (const [start, delta, min, max] of [
    [from.x, dx, rect.x, rect.x + rect.w],
    [from.y, dy, rect.y, rect.y + rect.h],
  ]) {
    if (delta === 0) {
      if (start < min || start > max) return null;
    } else {
      const a = (min - start) / delta;
      const b = (max - start) / delta;
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
    }
    if (enter > exit) return null;
  }
  return [enter, exit];
}

/** Intersects the same half-open bounds used for furniture occupancy. */
export function segmentIntersectsRect(from: Point, to: Point, rect: Rect): boolean {
  const interval = segmentRectInterval(from, to, rect);
  if (!interval) return false;
  const t = (interval[0] + interval[1]) / 2;
  const x = from.x + (to.x - from.x) * t;
  const y = from.y + (to.y - from.y) * t;
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

/** Includes the swept path, so a long simulation frame cannot skip a nearby hazard. */
export function segmentDistanceToRect(from: Point, to: Point, rect: Rect): number {
  if (segmentRectInterval(from, to, rect)) return 0;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let distance = Math.min(distanceToRect(from, rect), distanceToRect(to, rect));
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return distance;
  for (const x of [rect.x, rect.x + rect.w]) {
    for (const y of [rect.y, rect.y + rect.h]) {
      const t = Math.max(0, Math.min(1, ((x - from.x) * dx + (y - from.y) * dy) / lengthSquared));
      distance = Math.min(distance, Math.hypot(x - from.x - t * dx, y - from.y - t * dy));
    }
  }
  return distance;
}

type NavKind = 'floor' | 'door' | 'elevator' | 'blocked';

/** Colours a nav map may use. Fully transparent pixels are blocked too. */
export const NAV_COLORS: { kind: NavKind; name: string; rgb: [number, number, number] }[] = [
  { kind: 'floor', name: 'green', rgb: [5, 255, 0] },
  { kind: 'door', name: 'blue', rgb: [0, 116, 255] },
  { kind: 'elevator', name: 'pink', rgb: [255, 0, 231] },
  { kind: 'blocked', name: 'red', rgb: [255, 0, 0] },
];
// Per-channel slack so a hand-picked pure colour (e.g. #00FF00 for green) still counts.
const COLOR_TOLERANCE = 40;
/** How many of an exit's lowest pixel rows count as its "ground" (where feet go through). */
const EXIT_BASE_ROWS = 6;

/**
 * Which wall a door is in, worked out from where the floor touches it:
 * side walls touch the floor sideways, the back wall (north) has floor below it,
 * and the front edge (south) has floor above it.
 */
export type DoorSide = 'west' | 'east' | 'north' | 'south';

type TouchSide = 'left' | 'right' | 'above' | 'below';
/** Directions from which floor on the room side of a door touches it. */
const ROOM_FACING: Record<DoorSide, TouchSide[]> = {
  west: ['right', 'below'],
  east: ['left', 'below'],
  north: ['below'],
  south: ['above'],
};

export interface NavExit {
  /** Doors: their side ("west", "north", ...), numbered when a side has several ("west-1"). Elevators: "elevator". */
  id: string;
  kind: 'door' | 'elevator';
  /** Wall the door is in (doors only). */
  side?: DoorSide;
  bounds: Rect;
  /** Average position of the floor pixels touching the exit. */
  threshold: Point;
  /** Average position of the exit's lowest pixels, where feet end up when walking through it. */
  base: Point;
}

export interface NavMapData {
  width: number;
  height: number;
  /** Walkable floor per row, as flat [start, end) pairs: floor[y] = [x0, x1, x0, x1, ...]. */
  floor: number[][];
  /** Separate painted floor areas, present only for rooms that opt into disconnected floors. */
  floorAreas?: number[][][];
  exits: NavExit[];
}

export class NavMapError extends Error {}

const hex = (rgb: ArrayLike<number>) =>
  `#${Array.from(rgb).slice(0, 3).map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

function classify(pixels: ArrayLike<number>, index: number, x: number, y: number, file: string): NavKind {
  const alpha = pixels[index + 3];
  if (alpha === 0) return 'blocked';
  if (alpha !== 255) {
    throw new NavMapError(`${file}: semi-transparent pixel at (${x}, ${y}). Paint the nav map at 100% opacity with anti-aliasing off.`);
  }
  const match = NAV_COLORS.find(({ rgb }) => rgb.every((value, channel) => Math.abs(pixels[index + channel] - value) <= COLOR_TOLERANCE));
  if (match) return match.kind;

  const allowed = NAV_COLORS.map(({ name, rgb }) => `${name} ${hex(rgb)}`).join(', ');
  const found = hex([pixels[index], pixels[index + 1], pixels[index + 2]]);
  throw new NavMapError(`${file}: unexpected colour ${found} at (${x}, ${y}). Allowed: ${allowed}, or transparent.`);
}

/** Groups same-kind pixels that touch (up/down/left/right) into separate areas. */
function regions(kinds: NavKind[], width: number, height: number, kind: NavKind): number[][] {
  const seen = new Uint8Array(kinds.length);
  const found: number[][] = [];
  for (let start = 0; start < kinds.length; start++) {
    if (seen[start] || kinds[start] !== kind) continue;
    const region: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const index = stack.pop()!;
      region.push(index);
      const x = index % width;
      const y = (index - x) / width;
      const neighbours = [
        x > 0 ? index - 1 : -1,
        x < width - 1 ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y < height - 1 ? index + width : -1,
      ];
      for (const next of neighbours) {
        if (next >= 0 && !seen[next] && kinds[next] === kind) {
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    found.push(region);
  }
  return found;
}

/** A nav map after its pixels were read: what each pixel is, and where it came from for error messages. */
interface PaintedMap {
  kinds: NavKind[];
  width: number;
  height: number;
  file: string;
}

/** A floor pixel next to an exit, and the directions the exit touches it from. */
interface FloorContact extends Point {
  from: Set<TouchSide>;
}

function classifyPixels(pixels: ArrayLike<number>, width: number, height: number, file: string): NavKind[] {
  const kinds: NavKind[] = new Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      kinds[index] = classify(pixels, index * 4, x, y, file);
    }
  }
  return kinds;
}

function average(points: Point[]): Point {
  const sum = points.reduce((total, point) => ({ x: total.x + point.x, y: total.y + point.y }), { x: 0, y: 0 });
  return { x: Math.round(sum.x / points.length), y: Math.round(sum.y / points.length) };
}

function boundsOf(points: Point[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x + 1, h: Math.max(...ys) - y + 1 };
}

/** Separate green areas; more than one is only allowed for rooms that opt into disconnected floors. */
function findFloorAreas({ kinds, width, height, file }: PaintedMap, disconnectedFloors: boolean): number[][] {
  const floorAreas = regions(kinds, width, height, 'floor');
  if (!floorAreas.length) throw new NavMapError(`${file}: no green floor painted.`);
  if (floorAreas.length > 1 && !disconnectedFloors) {
    const stray = floorAreas.sort((a, b) => b.length - a.length)[1][0];
    throw new NavMapError(
      `${file}: the floor is split into ${floorAreas.length} separate areas, so some of it can't be reached. ` +
      `Look for stray green near (${stray % width}, ${Math.floor(stray / width)}). ` +
      `For intentional separate areas, set "disconnectedFloors": true in room.json.`,
    );
  }
  return floorAreas;
}

/** The floor of every row as flat [start, end) pairs. */
function floorSpans({ kinds, width, height }: PaintedMap): number[][] {
  const floor: number[][] = [];
  for (let y = 0; y < height; y++) {
    const spans: number[] = [];
    for (let x = 0; x < width; x++) {
      if (kinds[y * width + x] !== 'floor') continue;
      const start = x;
      while (x < width && kinds[y * width + x] === 'floor') x++;
      spans.push(start, x);
    }
    floor.push(spans);
  }
  return floor;
}

/** Each floor area's spans, in the same flat [start, end) form as the combined floor. */
function areaSpans(floorAreas: number[][], width: number, height: number): number[][][] {
  return floorAreas.map((area) => {
    const rows: number[][] = Array.from({ length: height }, () => []);
    for (const index of area) rows[Math.floor(index / width)].push(index % width);
    return rows.map((xs) => {
      xs.sort((a, b) => a - b);
      const spans: number[] = [];
      for (let i = 0; i < xs.length; i++) {
        const start = xs[i];
        while (i + 1 < xs.length && xs[i + 1] === xs[i] + 1) i++;
        spans.push(start, xs[i] + 1);
      }
      return spans;
    });
  });
}

/** The floor pixels next to an exit, and how many exit pixels touch floor from each direction. */
function floorContacts({ kinds, width, height }: PaintedMap, points: Point[]) {
  const contact = new Map<number, FloorContact>();
  const touch: Record<TouchSide, number> = { left: 0, right: 0, above: 0, below: 0 };
  const isFloor = (nx: number, ny: number) => nx >= 0 && ny >= 0 && nx < width && ny < height && kinds[ny * width + nx] === 'floor';
  for (const { x, y } of points) {
    for (const [nx, ny, from] of [[x - 1, y, 'left'], [x + 1, y, 'right'], [x, y - 1, 'above'], [x, y + 1, 'below']] as const) {
      if (!isFloor(nx, ny)) continue;
      const index = ny * width + nx;
      const known = contact.get(index);
      if (known) known.from.add(from);
      else contact.set(index, { x: nx, y: ny, from: new Set([from]) });
      touch[from]++;
    }
  }
  return { contact, touch };
}

/** The wall a door is in; side-wall doors on the slanted walls touch the floor sideways about as much as from below. */
function wallSide(touch: Record<TouchSide, number>): DoorSide {
  const sideways = Math.max(touch.left, touch.right);
  return sideways * 2 >= Math.max(touch.above, touch.below)
    ? (touch.right >= touch.left ? 'west' : 'east')
    : (touch.above > touch.below ? 'south' : 'north');
}

/** Where people stand to use an exit: the middle of the floor touching it, or the touching pixel nearest that middle. */
function exitThreshold(approach: FloorContact[], multipleAreas: boolean): Point {
  const center = average(approach);
  return multipleAreas
    ? approach.reduce((best, point) => distance(point, center) < distance(best, center) ? point : best)
    : center;
}

/** Turns one painted door or elevator region into an exit, and finds the floor area it serves. */
function readExit(map: PaintedMap, kind: 'door' | 'elevator', region: number[], areaOf: Int32Array, multipleAreas: boolean) {
  const { width, file } = map;
  const points = region.map((index) => ({ x: index % width, y: Math.floor(index / width) }));
  const bounds = boundsOf(points);
  const { contact, touch } = floorContacts(map, points);
  if (!contact.size) {
    throw new NavMapError(
      `${file}: the ${kind} at (${bounds.x}, ${bounds.y}) doesn't touch the green floor, so nobody can walk through it.`,
    );
  }
  const touchingAreas = new Set([...contact.keys()].map((index) => areaOf[index]));
  if (touchingAreas.size > 1) {
    throw new NavMapError(`${file}: the ${kind} at (${bounds.x}, ${bounds.y}) touches multiple separate floor areas. Each exit must serve just one area.`);
  }

  const side = wallSide(touch);
  const baseY = bounds.y + bounds.h - EXIT_BASE_ROWS;
  // Free-standing door art can have floor on both sides; stand on the side the room is on.
  const roomFacing = kind === 'door' ? ROOM_FACING[side] : undefined;
  const facing = [...contact.values()].filter((point) => !roomFacing || roomFacing.some((from) => point.from.has(from)));
  const approach = facing.length ? facing : [...contact.values()];
  const exit: NavExit = {
    id: kind,
    kind,
    side: kind === 'door' ? side : undefined,
    bounds,
    threshold: exitThreshold(approach, multipleAreas),
    base: average(points.filter((point) => point.y >= baseY)),
  };
  return { exit, area: [...touchingAreas][0] };
}

/** Sorts doors left to right and names them by wall, numbered when a wall has several. */
function nameDoors(exits: NavExit[]): NavExit[] {
  const doors = exits.filter((exit) => exit.kind === 'door').sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  for (const door of doors) {
    const sameSide = doors.filter((other) => other.side === door.side);
    door.id = sameSide.length > 1 ? `${door.side}-${sameSide.indexOf(door) + 1}` : `${door.side}`;
  }
  return doors;
}

export function parseNavMap(pixels: ArrayLike<number>, width: number, height: number, file = 'nav_map.png', disconnectedFloors = false): NavMapData {
  if (pixels.length !== width * height * 4) {
    throw new NavMapError(`${file}: expected ${width}×${height} RGBA pixels.`);
  }

  const map: PaintedMap = { kinds: classifyPixels(pixels, width, height, file), width, height, file };
  const floorAreas = findFloorAreas(map, disconnectedFloors);
  const multipleAreas = floorAreas.length > 1;
  const areaOf = new Int32Array(map.kinds.length).fill(-1);
  floorAreas.forEach((area, id) => area.forEach((index) => { areaOf[index] = id; }));
  const accessibleAreas = new Set<number>();

  const exits: NavExit[] = [];
  for (const kind of ['door', 'elevator'] as const) {
    for (const region of regions(map.kinds, width, height, kind)) {
      const { exit, area } = readExit(map, kind, region, areaOf, multipleAreas);
      accessibleAreas.add(area);
      exits.push(exit);
    }
  }

  const elevators = exits.filter((exit) => exit.kind === 'elevator');
  if (elevators.length > 1) throw new NavMapError(`${file}: only one elevator per room is supported (found ${elevators.length}).`);
  const doors = nameDoors(exits);

  if (multipleAreas) {
    for (const [id, area] of floorAreas.entries()) {
      if (accessibleAreas.has(id)) continue;
      const index = area[0];
      throw new NavMapError(`${file}: separate floor area near (${index % width}, ${Math.floor(index / width)}) has no door or elevator.`);
    }
  }

  return {
    width,
    height,
    floor: floorSpans(map),
    ...(multipleAreas ? { floorAreas: areaSpans(floorAreas, width, height) } : {}),
    exits: [...doors, ...elevators],
  };
}
