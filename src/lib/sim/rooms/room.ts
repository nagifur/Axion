// A room the simulation runs in, built from its folder in src/sim_assets/rooms/:
// the nav map decides where feet can go and where the exits are, room.json places the props.

import type { DoorSide, NavExit, NavMapData, Point, Rect } from './navMap.ts';
import type { RoomShape } from './roomShape.ts';
import { segmentIntersectsRect } from './navMap.ts';
import { NavGrid } from './pathfinding.ts';
import { Prop, type PlacedProp } from '../props/prop.ts';
import { Item, type PlacedItem } from '../items/item.ts';
import type { Remains } from '../vore/remains.ts';
import type { Facing } from '../rendering/characterSprites.ts';
import { random } from '../random.ts';
import { doorAppearance, type DoorAppearance, type DoorConfig } from '../facility/door.ts';
import type { LevelPower } from '../events/levelState.ts';
import { roomTypeDefinition, type RoomType } from './roomTypes.ts';

export type { DoorSide, Point } from './navMap.ts';
export type { PlacedProp } from '../props/prop.ts';
export type { Facing } from '../rendering/characterSprites.ts';

/** Where a door leads: a door in another room. */
export interface ExitLink {
  room: string;
  door: string;
}

/** Shared art is keyed by source folder and, for painted art, the palette applied to it. */
export function roomArtId({ id, templateId, palette }: Pick<RoomData, 'id' | 'templateId' | 'palette'>): string {
  const folder = templateId ?? id;
  return palette ? `${folder}/${palette}` : folder;
}

/** Everything the browser needs to rebuild a room. Produced at build time by roomLoader.ts. */
export interface RoomData {
  id: string;
  /** Folder containing shared artwork and configuration, when this is a template instance. */
  templateId?: string;
  /** Camera group displayed separately from the floor-plan grid. */
  cameraGroup?: string;
  containmentCell?: boolean;
  /** Behavioral role; omitted rooms retain neutral corridor behavior. */
  roomType?: RoomType;
  /** A private restroom that characters can seek out. */
  restroom?: boolean;
  name: string;
  level: number;
  camera: string;
  width: number;
  height: number;
  /** Outline of room.png's painted art inside its void, when it has any; docked rooms meet here. */
  shape?: RoomShape;
  /** Palette (palettes.json) painted over the key colours of room.png and its foregrounds; absent when the art uses none. */
  palette?: string;
  /** Room-sized foreground PNG filenames; unconfigured layers draw above occupants. */
  foregrounds?: string[];
  /** Optional floor Y per foreground filename, for layers that share scene depth sorting. */
  foregroundDepths?: Record<string, number>;
  nav: NavMapData;
  props: PlacedProp[];
  items?: PlacedItem[];
  /** Doors that lead to another room, by door id. Doors not listed lead off camera. */
  links: Record<string, ExitLink>;
  /** Physical doors on passages, keyed by their nav-map ids. Unlisted passages stay open. */
  doors?: Record<string, DoorConfig>;
  /** Rooms on the same shaft are stops of one lift. */
  elevator?: { shaft?: string; big: boolean };
  /** Position on its level's camera map (north is row 0). Set when the whole facility is loaded. */
  map?: { col: number; row: number };
}

export interface Spot extends Point {
  id: string;
  /** Prop type the spot belongs to, e.g. "bench" or "chair". */
  kind: string;
  /** The prop the spot is on. Nobody uses spots on broken props. */
  prop: Prop;
  facing: Facing;
  /** Bottom edge of the seat's prop, used to draw an occupant in front of it. */
  propDepth: number;
}

export interface Door {
  id: string;
  /** Wall the door is in. */
  side: DoorSide;
  /** Standing spot just inside the room. */
  inside: Point;
  /** Point inside the doorway where characters fade out. */
  outside: Point;
  /** Set when the door leads to another room on camera; other non-cell doors lead off camera. */
  to?: ExitLink;
  /** An unlinked containment cell is not an entrance to or exit from the facility. */
  cell?: boolean;
  /** Room configuration allows new facility arrivals to use this door. */
  axionEntrance?: boolean;
  /** Optional door and panel artwork for this view of the passage. */
  appearance?: DoorAppearance;
}

export interface ElevatorOpening extends Rect {
  /** Name shared by every stop of the same lift, if it is connected to other rooms on camera. */
  shaft?: string;
  big: boolean;
  /** Where people wait for, and step out of, the elevator. */
  front: Point;
  /** Feet position of someone standing inside the car. */
  inside: Point;
  /** Characters with feet above this line are drawn behind the room (inside the car). */
  thresholdY: number;
}

/** Pixels kept free between feet and the edge of the floor, so bodies don't clip into walls. */
const EDGE_MARGIN = { x: 8, y: 3 };
const GRID_CELL = 4;
/** Distance in pixels between the floor checks along a straight walk (see lineClear). */
const LINE_CHECK_SPACING = 2;
/** Where an escorted follower stands relative to the leader's feet. */
const ESCORT_OFFSET = { x: 14, y: 2 };
/** Offsets from the bottom edge of an elevator opening: feet inside the car, the layer-switch line, and the waiting spot. */
const ELEVATOR_OFFSET = { inside: -2, threshold: 2, front: 12 };

export type Direction = 'up' | 'down';
/** Deeper levels have higher numbers, so going to a higher level number is going down. */
export const directionTo = (from: Room, to: Room): Direction => (to.level > from.level ? 'down' : 'up');

/** Seconds a room has to be empty before its lights switch off. */
export const LIGHTS_OFF_SECONDS = 20;

/** How far people walk past a back-wall or front-edge door's threshold while fading in or out. */
const DOORWAY_DEPTH = { north: 14, south: 30 };

/**
 * Where people disappear when going through a door. Side doors use the bottom of the doorway;
 * back-wall doors are walked into a little way; front-edge doors are walked out of the picture.
 */
function doorwayPoint(side: DoorSide, inside: Point, base: Point): Point {
  if (side === 'north') return { x: inside.x, y: inside.y - DOORWAY_DEPTH.north };
  if (side === 'south') return { x: inside.x, y: Math.max(base.y, inside.y) + DOORWAY_DEPTH.south };
  return base;
}
const contains = (rect: Rect, point: Point) =>
  point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h;

export class Room {
  power: LevelPower = 'normal';
  readonly id: string;
  readonly templateId?: string;
  readonly palette?: string;
  /** Assigned per session; stays reserved while a shapeshifter is away. */
  readonly cell?: { creatureId: string | null };
  readonly restroom: boolean;
  readonly roomType: RoomType;
  readonly personal: boolean;
  private roomOwnerId: string | null = null;
  readonly name: string;
  readonly level: number;
  readonly camera: string;
  readonly width: number;
  readonly height: number;
  readonly shape?: RoomShape;
  readonly foregrounds: readonly string[];
  readonly foregroundDepths: Readonly<Record<string, number>>;
  props: Prop[] = [];
  private readonly propsChanged = new Set<() => void>();
  items: Item[] = [];
  /** Items placed by room data, kept separate from runtime drops and inventory changes. */
  readonly authoredItems = new Set<Item>();
  /** Piles that predators left on the floor; see remains.ts. */
  remains: Remains[] = [];
  readonly spots: Spot[] = [];
  readonly doors: readonly Door[];
  readonly elevator?: ElevatorOpening;
  private readonly floor: number[][];
  private readonly floorAreas?: number[][][];
  private readonly blocked: Rect[] = [];
  private grid!: NavGrid;
  private openCells: number[] = [];
  private occupied = false;
  /** Seconds since the last person left the room. */
  private emptyFor = 0;

  constructor(data: RoomData) {
    this.id = data.id;
    this.templateId = data.templateId;
    this.palette = data.palette;
    if (data.containmentCell) this.cell = { creatureId: null };
    this.roomType = data.roomType ?? (data.restroom ? 'restroom' : 'corridor');
    this.personal = roomTypeDefinition(this).personal === true;
    this.restroom = roomTypeDefinition(this).restroom === true || data.restroom === true;
    this.name = data.name;
    this.level = data.level;
    this.camera = data.camera;
    this.width = data.width;
    this.height = data.height;
    if (data.shape) this.shape = data.shape;
    this.foregrounds = data.foregrounds ?? [];
    this.foregroundDepths = data.foregroundDepths ?? {};
    this.floor = data.nav.floor;
    this.floorAreas = data.nav.floorAreas;
    this.setProps(data.props);
    this.items = (data.items ?? []).map((item) => new Item(item));
    this.items.forEach((item) => this.authoredItems.add(item));

    const doors: Door[] = [];
    for (const exit of data.nav.exits) {
      if (exit.kind === 'door') doors.push(this.buildDoor(exit, data));
      else this.elevator = this.buildElevator(exit, data.elevator);
    }
    this.doors = doors;
  }

  private buildDoor(exit: NavExit, data: RoomData): Door {
    const side = exit.side ?? 'west';
    const inside = this.nearestWalkable(exit.threshold);
    const config = data.doors?.[exit.id];
    return {
      id: exit.id, side, inside, outside: doorwayPoint(side, inside, exit.base), to: data.links?.[exit.id],
      ...(config?.cell ? { cell: true } : {}),
      ...(config?.axionEntrance ? { axionEntrance: true } : {}),
      ...(config ? { appearance: doorAppearance(side, exit.bounds, config) } : {}),
    };
  }

  private buildElevator(exit: NavExit, config: RoomData['elevator']): ElevatorOpening {
    const { x, y, w, h } = exit.bounds;
    const centerX = Math.round(x + w / 2);
    return {
      x, y, w, h,
      shaft: config?.shaft,
      big: config?.big ?? false,
      inside: { x: centerX, y: y + h + ELEVATOR_OFFSET.inside },
      thresholdY: y + h + ELEVATOR_OFFSET.threshold,
      front: this.nearestWalkable({ x: centerX, y: y + h + ELEVATOR_OFFSET.front }, exit.threshold),
    };
  }

  get label() {
    return `Level ${this.level}`;
  }

  /** Stable character ID; runtime ownership is independent for every room instance. */
  get ownerId(): string | null {
    return this.roomOwnerId;
  }

  /** Assigns, transfers, or clears ownership; acquisition rules belong to the caller. */
  assignOwner(characterId: string | null) {
    if (!this.personal) throw new Error(`${this.id} is not a personal room.`);
    if (characterId !== null && (typeof characterId !== 'string' || !characterId.trim())) {
      throw new Error(`Room ${this.id} needs a non-empty owner character ID or null.`);
    }
    this.roomOwnerId = characterId;
  }

  allowsEntry(characterId: string): boolean {
    return !this.personal || this.ownerId === characterId;
  }

  /**
   * Places the room's props and works out their seats and the floor they block.
   * Also used by the debug prop editor to apply changes live; props that are already
   * Prop objects keep their current state.
   */
  setProps(props: PlacedProp[]) {
    const previousSpots = new Map<Prop, Spot[]>();
    for (const spot of this.spots) {
      const spots = previousSpots.get(spot.prop) ?? [];
      spots.push(spot);
      previousSpots.set(spot.prop, spots);
    }
    this.props = props.map((prop) => (prop instanceof Prop ? prop : new Prop(prop)));
    this.spots.length = 0;
    this.blocked.length = 0;
    this.props.forEach((prop, propIndex) => {
      prop.setPowerSource(() => this.power);
      this.blocked.push(...prop.blockedAreas);
      prop.seats.forEach((seat, seatIndex) => {
        const spot = previousSpots.get(prop)?.[seatIndex] ?? {
          id: `${prop.type}-${propIndex}-${seatIndex}`,
          kind: prop.type,
          prop,
          x: 0,
          y: 0,
          facing: seat.facing,
          propDepth: 0,
        };
        spot.id = `${prop.type}-${propIndex}-${seatIndex}`;
        spot.kind = prop.type;
        spot.prop = prop;
        spot.x = seat.x;
        spot.y = seat.y;
        spot.facing = seat.facing;
        spot.propDepth = prop.depth;
        this.spots.push(spot);
      });
    });
    this.grid = new NavGrid(this.width, this.height, GRID_CELL, (point) => this.isWalkable(point),
      (from, to) => this.sameFloorArea(from, to) && this.lineClear(from, to));
    this.openCells = this.grid.openCells();
    for (const listener of this.propsChanged) listener();
  }

  onPropsChanged(listener: () => void) {
    this.propsChanged.add(listener);
  }

  /** Floor areas under props that people walk around. */
  get blockedAreas(): readonly Rect[] {
    return this.blocked;
  }

  /** Props that can be switched on and off, like lights. */
  get switchables(): Prop[] {
    return this.props.filter((prop) => prop.switchable);
  }

  /** 0 in daylight or with a working light; 1 in an unlit underground room. */
  get darkness(): number {
    return this.level === 0 || this.props.some((prop) => prop.type === 'light' && prop.lit) ? 0 : 1;
  }

  /** Darkness as drawn right now: a flicker can momentarily black out the camera without changing gameplay `darkness`. */
  get visualDarkness(): number {
    return this.level === 0 || this.props.some((prop) => prop.type === 'light' && prop.lit && !prop.flickerOff)
      ? this.darkness
      : 1;
  }

  /**
   * Occupancy-controlled power for opted-in props (only lights by default).
   */
  updateLights(occupied: boolean, dt: number) {
    if (this.power !== 'normal') return;
    const entered = occupied && !this.occupied;
    this.occupied = occupied;
    if (occupied) {
      this.emptyFor = 0;
      if (entered) {
        for (const prop of this.switchables) if (prop.automaticPowerOff) prop.setOn(true);
      }
      return;
    }
    const before = this.emptyFor;
    this.emptyFor += Math.max(0, dt);
    if (before < LIGHTS_OFF_SECONDS && this.emptyFor >= LIGHTS_OFF_SECONDS) {
      for (const prop of this.switchables) if (prop.automaticPowerOff) prop.setOn(false);
    }
  }

  /** Painted floor per row, as [start, end) pairs (see NavMapData.floor). */
  get floorSpans(): readonly number[][] {
    return this.floor;
  }

  /** Doors that lead off camera to the rest of the facility, excluding unlinked cells. */
  get outerDoors() {
    return this.doors.filter((door) => !door.to && !door.cell);
  }

  /** Doors that lead to another room on camera. */
  get linkedDoors() {
    return this.doors.filter((door) => door.to);
  }

  /** Whether people can enter or leave the facility from this room. */
  get hasOuterExit() {
    return !!this.elevator || this.outerDoors.length > 0;
  }

  /** Painted green on the nav map. */
  isFloor(x: number, y: number): boolean {
    const spans = this.floor[Math.round(y)];
    if (!spans) return false;
    const px = Math.round(x);
    for (let i = 0; i < spans.length; i += 2) {
      if (px >= spans[i] && px < spans[i + 1]) return true;
    }
    return false;
  }

  /** Floor with some room to spare around the feet, and not under furniture. */
  isWalkable(point: Point): boolean {
    const { x, y } = point;
    const { x: mx, y: my } = EDGE_MARGIN;
    if (!this.isFloor(x, y)) return false;
    if (!this.isFloor(x - mx, y) || !this.isFloor(x + mx, y) || !this.isFloor(x, y - my) || !this.isFloor(x, y + my)) return false;
    return !this.blocked.some((rect) => contains(rect, point));
  }

  nearestWalkable(point: Point, areaFrom: Point = point): Point {
    const area = this.floorArea(areaFrom);
    if (this.isWalkable(point) && (area < 0 || this.floorArea(point) === area)) {
      return { x: Math.round(point.x), y: Math.round(point.y) };
    }
    const cell = this.grid.nearest(point, (candidate) => area < 0 || this.floorArea(candidate) === area);
    if (cell < 0 && this.floorAreas && area >= 0) {
      throw new Error(`${this.id}: floor area ${area + 1} has no walkable standing point.`);
    }
    if (cell < 0) throw new Error(`${this.id}: no walkable standing point.`);
    return this.grid.center(cell);
  }

  /** Closest walkable point near a target, restricted to the same floor and an optional side. */
  nearbyWalkable(point: Point, distance: number, accepts: (candidate: Point) => boolean): Point | null {
    const area = this.floorArea(point);
    const allowed = (candidate: Point) => Math.hypot(candidate.x - point.x, candidate.y - point.y) <= distance &&
      (area < 0 || this.floorArea(candidate) === area) && accepts(candidate);
    const rounded = { x: Math.round(point.x), y: Math.round(point.y) };
    if (this.isWalkable(rounded) && allowed(rounded)) return rounded;
    let best: Point | null = null;
    let bestDistance = Infinity;
    for (const cell of this.openCells) {
      const candidate = this.grid.center(cell);
      if (!allowed(candidate)) continue;
      const d = Math.hypot(candidate.x - point.x, candidate.y - point.y);
      if (d < bestDistance) { best = candidate; bestDistance = d; }
    }
    return best;
  }

  randomFloorPoint(rand: () => number = random, from?: Point): Point {
    if (!this.openCells.length) throw new Error(`${this.id}: no walkable standing point.`);
    const cells = from
      ? this.grid.reachableCells(this.isWalkable(from) ? from : this.nearestWalkable(from))
      : this.openCells;
    if (!cells.length) throw new Error(`${this.id}: no reachable walkable cells from (${from?.x}, ${from?.y}).`);
    const center = this.grid.center(cells[Math.floor(rand() * cells.length)]);
    const jittered = {
      x: center.x + Math.round((rand() - 0.5) * GRID_CELL),
      y: center.y + Math.round((rand() - 0.5) * GRID_CELL),
    };
    return this.isWalkable(jittered) && this.sameFloorArea(center, jittered) &&
      (!from || this.lineClear(center, jittered)) ? jittered : center;
  }

  /** Painted area containing feet; -1 means outside the floor. */
  floorArea(point: Point): number {
    if (!this.floorAreas) return 0;
    const x = Math.round(point.x);
    const y = Math.round(point.y);
    return this.floorAreas.findIndex((area) => {
      const spans = area[y] ?? [];
      for (let i = 0; i < spans.length; i += 2) {
        if (x >= spans[i] && x < spans[i + 1]) return true;
      }
      return false;
    });
  }

  sameFloorArea(from: Point, to: Point): boolean {
    const area = this.floorArea(from);
    return area >= 0 && area === this.floorArea(to);
  }

  /** Where an escorted follower stands: beside `leader` on open floor, else on the leader (thresholds, elevator cars). */
  escortSpot(leader: Point & { alpha: number; layer: string }): Point {
    const beside = { x: leader.x - ESCORT_OFFSET.x, y: leader.y + ESCORT_OFFSET.y };
    return leader.layer === 'room' && leader.alpha === 1 && this.isWalkable(beside) &&
      this.sameFloorArea(leader, beside) ? beside : leader;
  }

  /** Top edge of the floor in a column: where the back wall meets the floor. */
  topFloorY(x: number): number | null {
    for (let y = 0; y < this.height; y++) {
      if (this.isFloor(x, y)) return y;
    }
    return null;
  }

  /** Direct foot travel only; unlike canReach, this never searches for a detour. */
  lineClear(from: Point, to: Point): boolean {
    if (!this.isWalkable(from) || !this.isWalkable(to)) return false;
    if (this.blocked.some((rect) => segmentIntersectsRect(from, to, rect))) return false;
    const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / LINE_CHECK_SPACING);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (!this.isWalkable({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t })) return false;
    }
    return true;
  }

  /** Whether a task can reach its standing point without crossing solid floor boundaries. */
  canReach(from: Point, to: Point, ghost = false): boolean {
    if (!this.isWalkable(to)) return false;
    if (ghost) return true;
    if (!this.sameFloorArea(from, to)) return false;
    const start = this.isWalkable(from) ? from : this.nearestWalkable(from);
    return this.lineClear(start, to) || this.grid.connected(start, to);
  }

  private routeEndpoints(from: Point, to: Point) {
    const seat = this.spots.some((spot) => spot === to);
    if ((!seat && !this.isWalkable(to)) || !this.sameFloorArea(from, to)) return null;
    // Falls and interrupted arrivals can start outside standing clearance; first return to floor.
    const start = this.isWalkable(from) ? from : this.nearestWalkable(from);
    const goal = seat ? this.nearestWalkable(to) : to;
    return { start, goal, seat };
  }

  /** Whether route would succeed, including seat approaches and unrestricted ghost travel. */
  canRoute(from: Point, to: Point, ghost = false): boolean {
    if (ghost) return true;
    const endpoints = this.routeEndpoints(from, to);
    if (!endpoints) return false;
    const { start, goal } = endpoints;
    return this.lineClear(start, goal) || this.grid.connected(start, goal);
  }

  /** Waypoints around walls and furniture; a seat's final step enters its prop. Ghosts go straight. */
  route(from: Point, to: Point, ghost = false): Point[] | null {
    if (ghost) return [to];
    const endpoints = this.routeEndpoints(from, to);
    if (!endpoints) return null;
    const { start, goal, seat } = endpoints;
    const finish = seat ? [goal, to] : [to];
    const path: Point[] = start === from ? [] : [start];
    if (this.lineClear(start, goal)) return [...path, ...finish];
    const cells = this.grid.findPath(start, goal);
    if (!cells) return null;

    // Skip every waypoint that can be reached in a straight line, so paths don't zigzag.
    const points = [...cells, goal];
    let current = start;
    let i = 0;
    while (i < points.length) {
      let j = points.length - 1;
      while (j > i && !this.lineClear(current, points[j])) j--;
      if (!this.lineClear(current, points[j])) return null;
      path.push(points[j]);
      current = points[j];
      i = j + 1;
    }
    if (seat) path.push(to);
    return path;
  }
}
