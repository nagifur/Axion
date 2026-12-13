// Lays a whole level out as one floor plan for the monitor's overview: every camera's room drawn at
// its real pixel size, placed next to the rooms its doors lead to, never overlapping, with the
// passages between them routed as orthogonal connectors. Pure geometry over RoomData, so the layout
// is deterministic and testable without a browser. Nothing here is hand-placed: rows of identical
// rooms (cells, personal rooms) are recognised from their doors and stacked as rigid "banks", and a
// bank with doors on two depths (a front and a back row of cells) becomes a bank with two lanes.

import type { DoorSide, NavExit, Point, Rect } from '../../rooms/navMap.ts';
import type { RoomData } from '../../rooms/room.ts';
import { spanAt } from '../../rooms/roomShape.ts';

/** Every tunable of the layout, in room pixels. */
export const FLOOR_PLAN_STYLE = {
  /** Smallest gap between two rooms. */
  spacing: 48,
  /** Distance between parallel connectors sharing a channel. */
  track: 14,
  /** Door anchors within this distance of each other (across the wall) are in the same row. */
  laneTolerance: 24,
  /** Sliding a room sideways costs this much less than pushing it further out. */
  pushWeight: 2,
  /** Doors closer than this along an edge are fanned apart so their connectors stay distinct. */
  portSpread: 10,
  /** Ports stay at least this far from a room's corners. */
  portInset: 6,
  /** Length of the stub drawn for a door that leads off camera. */
  stub: 26,
  /** Gap between parts of a level that no door connects. */
  componentGap: 160,
  /** Empty border around the whole plan. */
  padding: 72,
  /** Gap between two rooms docked door to door for a camera glide (0: the doorways touch). */
  dockGap: 0,
};

export type FloorPlanStyle = typeof FLOOR_PLAN_STYLE;
type DockRoom = Pick<RoomData, 'width' | 'height' | 'shape'>;

export interface PlanRoom extends Rect {
  id: string;
  /** Bank this room was stacked in, if any. */
  bank?: string;
  /** Lane within the bank, 0 being nearest the room the bank hangs off. */
  lane?: number;
  /** The room has a lift stop. */
  elevator: boolean;
}

export interface PlanDoor {
  room: string;
  door: string;
}

export interface PlanLink {
  from: PlanDoor;
  to: PlanDoor;
  /** Orthogonal polyline from the `from` room's edge to the `to` room's edge. */
  points: Point[];
}

/** A door that leads off camera, drawn as a short stub pointing out of its wall. */
export interface PlanStub extends PlanDoor {
  side: DoorSide;
  points: [Point, Point];
}

/** A rigid block of sibling rooms hanging off one wall of a parent room. */
export interface PlanBank extends Rect {
  id: string;
  parent: string;
  side: DoorSide;
  lanes: number;
  /** The camera group shared by every room in the bank. */
  label?: string;
}

/**
 * Two rooms joined straight through one door, ignoring the rest of the plan: where the `to` room's
 * top-left sits relative to the `from` room's when the doorways meet, floor lined up with floor.
 * Camera glides use this so walking through a door reads as one space, whatever the overview did to fit.
 */
export interface PlanDock {
  from: PlanDoor;
  to: PlanDoor;
  /** Wall of the `from` room the door is in, which is also the direction of travel. */
  side: DoorSide;
  offset: Point;
}

export interface FloorPlan {
  level: number;
  width: number;
  height: number;
  rooms: PlanRoom[];
  links: PlanLink[];
  stubs: PlanStub[];
  banks: PlanBank[];
  /** One per door between two rooms on the level, in both directions. */
  docks: PlanDock[];
}

const SIDES: DoorSide[] = ['north', 'east', 'south', 'west'];
const OPPOSITE: Record<DoorSide, DoorSide> = { north: 'south', south: 'north', east: 'west', west: 'east' };
/** Outward direction of each wall. */
const NORMAL: Record<DoorSide, Point> = { north: { x: 0, y: -1 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 }, east: { x: 1, y: 0 } };
const horizontal = (side: DoorSide) => side === 'east' || side === 'west';

export function exitSide(exit: NavExit): DoorSide {
  if (exit.side) return exit.side;
  const prefix = exit.id.split('-')[0] as DoorSide;
  return SIDES.includes(prefix) ? prefix : 'south';
}

const center = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
/** Coordinate running along a wall on this side. */
const along = (side: DoorSide, point: Point) => (horizontal(side) ? point.y : point.x);
/** Coordinate running across a wall on this side. */
const across = (side: DoorSide, point: Point) => (horizontal(side) ? point.x : point.y);
/** Size of a rect along a wall on this side, and out from it. */
const length = (side: DoorSide, rect: Rect) => (horizontal(side) ? rect.h : rect.w);
const depth = (side: DoorSide, rect: Rect) => (horizontal(side) ? rect.w : rect.h);
const alongStart = (side: DoorSide, rect: Rect) => (horizontal(side) ? rect.y : rect.x);
/** Coordinate of a rect's wall on this side. */
const edge = (side: DoorSide, rect: Rect) =>
  side === 'north' ? rect.y : side === 'south' ? rect.y + rect.h : side === 'west' ? rect.x : rect.x + rect.w;

export const overlaps = (a: Rect, b: Rect, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

const inflate = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, w: rect.w + by * 2, h: rect.h + by * 2 });
const shift = (rect: Rect, dx: number, dy: number): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });

export function boundsOf(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    x, y,
    w: Math.max(...rects.map((rect) => rect.x + rect.w)) - x,
    h: Math.max(...rects.map((rect) => rect.y + rect.h)) - y,
  };
}

/** A point `out` away from a wall at `position` along it (both measured on the wall's side). */
function wallPoint(rect: Rect, side: DoorSide, position: number, out = 0): Point {
  const n = NORMAL[side];
  const base = edge(side, rect) + out * (n.x + n.y);
  return horizontal(side) ? { x: base, y: position } : { x: position, y: base };
}

/** Where a door's connector meets its room's wall: the door's centre, pushed onto the wall. */
function portPosition(rect: Rect, side: DoorSide, exit: NavExit, inset: number) {
  const start = alongStart(side, rect);
  const position = start + along(side, center(exit.bounds));
  return Math.min(start + length(side, rect) - inset, Math.max(start + inset, position));
}

/**
 * Moves `ideal` the least it can so it clears every placed rect by `gap`: sliding along `side`'s
 * wall costs 1 per pixel, pushing further out costs `pushWeight` per pixel. Pushing beyond every
 * obstacle always works, so this never fails. `keepOut` areas (connector channels) only have to be
 * avoided, not cleared by `gap`.
 */
export function resolvePlacement(
  ideal: Rect, side: DoorSide, placed: Rect[], gap: number, pushWeight = FLOOR_PLAN_STYLE.pushWeight, keepOut: Rect[] = [],
): Point {
  const obstacles = [...placed.map((rect) => inflate(rect, gap)), ...keepOut];
  const free = (dx: number, dy: number) => obstacles.every((rect) => !overlaps(shift(ideal, dx, dy), rect));
  if (free(0, 0)) return { x: 0, y: 0 };

  const n = NORMAL[side];
  const outward = n.x + n.y;
  const slides = new Set([0]);
  const pushes = new Set([0]);
  for (const rect of obstacles) {
    slides.add(alongStart(side, rect) - (alongStart(side, ideal) + length(side, ideal)));
    slides.add(alongStart(side, rect) + length(side, rect) - alongStart(side, ideal));
    const beyond = outward > 0
      ? (horizontal(side) ? rect.x + rect.w - ideal.x : rect.y + rect.h - ideal.y)
      : (horizontal(side) ? ideal.x + ideal.w - rect.x : ideal.y + ideal.h - rect.y);
    if (beyond > 0) pushes.add(beyond);
  }

  const candidates: { slide: number; push: number; cost: number }[] = [];
  for (const slide of slides) for (const push of pushes) {
    candidates.push({ slide, push, cost: Math.abs(slide) + pushWeight * push });
  }
  // Cheapest first; ties go to the smaller push, then south/east, so the result never depends on Set order.
  candidates.sort((a, b) => a.cost - b.cost || a.push - b.push || b.slide - a.slide);
  for (const { slide, push } of candidates) {
    const dx = (horizontal(side) ? push * outward : slide) || 0;
    const dy = (horizontal(side) ? slide : push * outward) || 0;
    if (free(dx, dy)) return { x: dx, y: dy };
  }
  throw new Error('unreachable: pushing past every obstacle is always free');
}

interface Edge {
  parent: RoomData;
  child: RoomData;
  side: DoorSide;
  parentExit: NavExit;
  childExit: NavExit;
}

interface Connector extends Edge {
  /** Width of the channel between the parent wall and the first row of children. */
  channel: number;
  /** Set when the connector has to cross nearer lanes of a bank: the jog channel and gap to cross. */
  crossing?: { v: number; gapAlong: number };
}

/** Rooms are grouped into one bank per parent wall; anchors decide how many lanes it has. */
function splitLanes(edges: Edge[], side: DoorSide, tolerance: number): Edge[][] {
  const acrossOf = (edge: Edge) => across(side, center(edge.parentExit.bounds));
  const sorted = [...edges].sort((a, b) => acrossOf(a) - acrossOf(b));
  const tiers: Edge[][] = [];
  for (const edge of sorted) {
    const tier = tiers.at(-1);
    if (tier && acrossOf(edge) - acrossOf(tier.at(-1)!) <= tolerance) tier.push(edge);
    else tiers.push([edge]);
  }
  // Only clean rows make lanes; a diagonal run of doors (every door its own "row") is one lane.
  const lanes = tiers.length > 1 && tiers.every((tier) => tier.length > 1) ? tiers : [sorted];
  // Lane 0 is the row nearest the wall the bank hangs off, i.e. furthest into the parent room.
  if (NORMAL[side].x + NORMAL[side].y < 0) lanes.reverse();
  const alongOf = (edge: Edge) => along(side, center(edge.parentExit.bounds));
  return lanes.map((lane) => [...lane].sort((a, b) => alongOf(a) - alongOf(b) || a.child.id.localeCompare(b.child.id)));
}

class LevelLayout {
  readonly rects = new Map<string, Rect>();
  readonly banks: PlanBank[] = [];
  readonly connectors: Connector[] = [];
  readonly bankOf = new Map<string, { bank: string; lane: number }>();
  /** Channels connectors will run through; later rooms must not be put on top of them. */
  readonly keepOut: Rect[] = [];
  private readonly style: FloorPlanStyle;
  private readonly byId: Map<string, RoomData>;

  constructor(rooms: RoomData[], style: FloorPlanStyle) {
    this.style = style;
    this.byId = new Map(rooms.map((room) => [room.id, room]));
  }

  neighbours(room: RoomData) {
    return Object.entries(room.links)
      .map(([door, link]) => ({ door, link, other: this.byId.get(link.room) }))
      .filter((entry): entry is { door: string; link: { room: string; door: string }; other: RoomData } => !!entry.other)
      .sort((a, b) => a.door.localeCompare(b.door, undefined, { numeric: true }));
  }

  degree(room: RoomData) {
    return this.neighbours(room).length;
  }

  place(root: RoomData) {
    this.rects.set(root.id, { x: 0, y: 0, w: root.width, h: root.height });
    const queue = [root];
    while (queue.length) {
      const parent = queue.shift()!;
      const edges: Edge[] = [];
      for (const { door, link, other } of this.neighbours(parent)) {
        if (this.rects.has(other.id) || edges.some((edge) => edge.child === other)) continue;
        const parentExit = parent.nav.exits.find((exit) => exit.id === door);
        const childExit = other.nav.exits.find((exit) => exit.id === link.door);
        if (!parentExit || !childExit) continue;
        edges.push({ parent, child: other, side: exitSide(parentExit), parentExit, childExit });
      }

      const singles: { edge: Edge; channel: number }[] = [];
      for (const side of SIDES) {
        const onSide = edges.filter((edge) => edge.side === side);
        if (!onSide.length) continue;
        const channel = Math.max(this.style.spacing, (onSide.length + 1) * this.style.track);
        const leaves = onSide.filter((edge) => this.degree(edge.child) === 1);
        if (leaves.length > 1) this.placeBank(parent, side, leaves, channel);
        for (const edge of onSide) if (!leaves.includes(edge) || leaves.length === 1) singles.push({ edge, channel });
      }
      // Banks claim their space first; single rooms then fit around them.
      for (const { edge, channel } of singles) {
        this.placeSingle(edge, channel);
        if (this.degree(edge.child) > 1) queue.push(edge.child);
      }
    }
  }

  private placeSingle(edge: Edge, channel: number) {
    const { parent, child, side, parentExit, childExit } = edge;
    const parentRect = this.rects.get(parent.id)!;
    const facing = OPPOSITE[side];
    // Line the two doors up across the gap, then step the child off the parent's wall.
    const parentAt = alongStart(side, parentRect) + along(side, center(parentExit.bounds));
    const childAlong = parentAt - along(facing, center(childExit.bounds));
    const w = child.width, h = child.height;
    const lineUp = Math.round(childAlong);
    const ideal: Rect = side === 'north' ? { x: lineUp, y: parentRect.y - channel - h, w, h }
      : side === 'south' ? { x: lineUp, y: parentRect.y + parentRect.h + channel, w, h }
      : side === 'west' ? { x: parentRect.x - channel - w, y: lineUp, w, h }
      : { x: parentRect.x + parentRect.w + channel, y: lineUp, w, h };
    const offset = this.resolve(ideal, side);
    const rect = shift(ideal, offset.x, offset.y);
    this.rects.set(child.id, rect);
    this.connectors.push({ ...edge, channel });
    const childAt = alongStart(facing, rect) + along(facing, center(childExit.bounds));
    this.reserve(parentRect, side, [parentAt, childAt], rect);
  }

  private resolve(ideal: Rect, side: DoorSide) {
    return resolvePlacement(ideal, side, [...this.rects.values()], this.style.spacing, this.style.pushWeight, this.keepOut);
  }

  /** Keeps the strip between a parent's wall and its children clear, across every port it connects. */
  private reserve(parentRect: Rect, side: DoorSide, ports: number[], ...children: Rect[]) {
    const wall = edge(side, parentRect);
    const far = children.map((rect) => edge(OPPOSITE[side], rect));
    const reach = NORMAL[side].x + NORMAL[side].y < 0 ? Math.max(...far) : Math.min(...far);
    const spans = [...ports, ...children.flatMap((rect) => [alongStart(side, rect), alongStart(side, rect) + length(side, rect)])];
    const start = Math.min(...spans), end = Math.max(...spans);
    const near = Math.min(wall, reach), outer = Math.max(wall, reach);
    if (outer <= near) return;
    this.keepOut.push(horizontal(side)
      ? { x: near, y: start, w: outer - near, h: end - start }
      : { x: start, y: near, w: end - start, h: outer - near });
  }

  private placeBank(parent: RoomData, side: DoorSide, edges: Edge[], channel: number) {
    const parentRect = this.rects.get(parent.id)!;
    const lanes = splitLanes(edges, side, this.style.laneTolerance);
    const id = `${parent.id}:${side}`;
    const gap = this.style.spacing;
    const facing = OPPOSITE[side];

    // Lay the bank out in wall coordinates: u runs along the parent's wall, v away from it.
    const items: { edge: Edge; lane: number; u: number; v: number; rect: Rect }[] = [];
    let v = 0;
    lanes.forEach((lane, index) => {
      const sizes = lane.map((edge) => ({ w: edge.child.width, h: edge.child.height }));
      const total = sizes.reduce((sum, size) => sum + length(side, { x: 0, y: 0, ...size }), 0) + gap * (lane.length - 1);
      let u = -total / 2;
      lane.forEach((edge, i) => {
        const rect = { x: 0, y: 0, ...sizes[i] };
        items.push({ edge, lane: index, u, v, rect });
        u += length(side, rect) + gap;
      });
      v += Math.max(...sizes.map((size) => depth(side, { x: 0, y: 0, ...size }))) + gap;
    });

    // Centre the bank on its doors, so it sits opposite the stretch of wall they're in.
    const anchors = edges.map((edge) => alongStart(side, parentRect) + along(side, center(edge.parentExit.bounds)));
    const middle = (Math.min(...anchors) + Math.max(...anchors)) / 2;
    const n = NORMAL[side];
    const wall = edge(side, parentRect) + channel * (n.x + n.y);
    const rects = items.map((item) => {
      const d = depth(side, item.rect);
      const out = n.x + n.y < 0 ? wall - item.v - d : wall + item.v;
      const position = Math.round(middle + item.u);
      return horizontal(side)
        ? { x: out, y: position, w: item.rect.w, h: item.rect.h }
        : { x: position, y: out, w: item.rect.w, h: item.rect.h };
    });

    const block = boundsOf(rects);
    const offset = this.resolve(block, side);
    const labels = new Set(edges.map((edge) => edge.child.cameraGroup));
    const placed = rects.map((rect) => shift(rect, offset.x, offset.y));
    items.forEach((item, i) => {
      this.rects.set(item.edge.child.id, placed[i]);
      this.bankOf.set(item.edge.child.id, { bank: id, lane: item.lane });
    });
    const bounds = boundsOf(placed);
    this.reserve(parentRect, side, anchors, ...placed);
    this.banks.push({
      id, parent: parent.id, side, lanes: lanes.length, ...bounds,
      ...(labels.size === 1 && [...labels][0] ? { label: [...labels][0] } : {}),
    });

    // Rooms in outer lanes route through a gap in every nearer lane, jogging across in front of their own.
    items.forEach((item, i) => {
      if (item.lane === 0) {
        this.connectors.push({ ...item.edge, channel });
        return;
      }
      const portAlong = portPosition(placed[i], facing, item.edge.childExit, this.style.portInset);
      const nearer = items.map((other, j) => ({ other, rect: placed[j] })).filter(({ other }) => other.lane < item.lane);
      const gapAlong = this.gapThrough(nearer.map(({ rect }) => rect), side, portAlong);
      const jog = edge(facing, placed[i]) - (n.x + n.y) * gap / 2;
      this.connectors.push({ ...item.edge, channel, crossing: { v: (jog - edge(side, parentRect)) * (n.x + n.y), gapAlong } });
    });
  }

  /** The opening between rooms nearest `target`, that crosses every given rect's lane. */
  private gapThrough(rects: Rect[], side: DoorSide, target: number) {
    const spans = rects.map((rect) => [alongStart(side, rect), alongStart(side, rect) + length(side, rect)] as const)
      .sort((a, b) => a[0] - b[0]);
    const candidates = [spans[0][0] - this.style.spacing / 2, spans.at(-1)![1] + this.style.spacing / 2];
    for (let i = 1; i < spans.length; i++) candidates.push((spans[i - 1][1] + spans[i][0]) / 2);
    const clear = candidates.filter((at) => spans.every(([start, end]) => at <= start || at >= end));
    return clear.sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)[0];
  }

  /** Turns every connector into a polyline, giving connectors that share a channel their own track. */
  route(): PlanLink[] {
    const links: PlanLink[] = [];
    const groups = new Map<string, Connector[]>();
    for (const connector of this.connectors) {
      const key = `${connector.parent.id}:${connector.side}`;
      groups.set(key, [...(groups.get(key) ?? []), connector]);
    }

    for (const group of groups.values()) {
      const { parent, side, channel } = group[0];
      const parentRect = this.rects.get(parent.id)!;
      const n = NORMAL[side];
      const sign = n.x + n.y;
      const wall = edge(side, parentRect);
      const toPoint = (u: number, v: number): Point => (horizontal(side) ? { x: wall + v * sign, y: u } : { x: u, y: wall + v * sign });

      // Doors close together along the wall would share a port; fan them out around their centre.
      const ports = group.map((connector) => portPosition(parentRect, side, connector.parentExit, this.style.portInset));
      const order = ports.map((_, i) => i).sort((a, b) => ports[a] - ports[b] || group[a].child.id.localeCompare(group[b].child.id));
      for (let start = 0; start < order.length;) {
        let end = start + 1;
        while (end < order.length && ports[order[end]] - ports[order[end - 1]] < this.style.portSpread) end++;
        const cluster = order.slice(start, end);
        const middle = cluster.reduce((sum, i) => sum + ports[i], 0) / cluster.length;
        cluster.forEach((i, k) => { ports[i] = middle + (k - (cluster.length - 1) / 2) * this.style.portSpread; });
        start = end;
      }

      const legs = group.map((connector, i) => {
        const childRect = this.rects.get(connector.child.id)!;
        const facing = OPPOSITE[side];
        const childPort = portPosition(childRect, facing, connector.childExit, this.style.portInset);
        const childV = (edge(facing, childRect) - wall) * sign;
        const leave = connector.crossing?.gapAlong ?? childPort;
        return { connector, parentPort: ports[i], childPort, childV, leave };
      });
      // The connector travelling furthest along the channel takes the track nearest the parent, so tracks nest instead of crossing.
      const tracks = legs.map((_, i) => i)
        .sort((a, b) => Math.abs(legs[b].leave - legs[b].parentPort) - Math.abs(legs[a].leave - legs[a].parentPort) ||
          legs[a].parentPort - legs[b].parentPort);
      tracks.forEach((legIndex, rank) => {
        const leg = legs[legIndex];
        const track = (channel * (rank + 1)) / (tracks.length + 1);
        const points = [toPoint(leg.parentPort, 0), toPoint(leg.parentPort, track), toPoint(leg.leave, track)];
        if (leg.connector.crossing) {
          points.push(toPoint(leg.leave, leg.connector.crossing.v), toPoint(leg.childPort, leg.connector.crossing.v));
        }
        points.push(toPoint(leg.childPort, leg.childV));
        links.push({
          from: { room: parent.id, door: leg.connector.parentExit.id },
          to: { room: leg.connector.child.id, door: leg.connector.childExit.id },
          points: simplify(points),
        });
      });
    }
    return links;
  }
}

/** Drops repeated and collinear points. */
function simplify(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const point of points) {
    const last = out.at(-1);
    if (last && last.x === point.x && last.y === point.y) continue;
    const before = out.at(-2);
    if (before && last && ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y))) out.pop();
    out.push(point);
  }
  return out;
}

/** Splits a level into groups of rooms joined by doors. */
function components(rooms: RoomData[]): RoomData[][] {
  const byId = new Map(rooms.map((room) => [room.id, room]));
  const seen = new Set<string>();
  const groups: RoomData[][] = [];
  for (const start of [...rooms].sort((a, b) => a.id.localeCompare(b.id))) {
    if (seen.has(start.id)) continue;
    const group: RoomData[] = [];
    const queue = [start];
    seen.add(start.id);
    while (queue.length) {
      const room = queue.shift()!;
      group.push(room);
      for (const link of Object.values(room.links)) {
        const other = byId.get(link.room);
        if (other && !seen.has(other.id)) {
          seen.add(other.id);
          queue.push(other);
        }
      }
    }
    groups.push(group);
  }
  // Keep the camera map's west-to-east order between unconnected parts.
  const column = (group: RoomData[]) => Math.min(...group.map((room) => room.map?.col ?? Infinity));
  return groups.sort((a, b) => column(a) - column(b) || a[0].id.localeCompare(b[0].id));
}

/** The room every other room is laid out around: the best-connected one, then the biggest. */
function rootOf(group: RoomData[], degree: (room: RoomData) => number) {
  return [...group].sort((a, b) => degree(b) - degree(a) || b.width * b.height - a.width * a.height || a.id.localeCompare(b.id))[0];
}

/**
 * Where `to` sits relative to `from` when `toExit` meets `fromExit`: the doors' floor points (`base`,
 * where feet cross) line up along the door's wall, and across it the rooms are pressed together until
 * their painted art (see roomShape.ts) is `gap` apart, so rooms drawn inside a void still meet.
 */
export function dockOffset(from: DockRoom, fromExit: NavExit, to: DockRoom, toExit: NavExit, gap: number): Point {
  const side = exitSide(fromExit);
  const lineUp = along(side, fromExit.base) - along(side, toExit.base);
  const vertical = side === 'north' || side === 'south';
  const axis = vertical ? 'cols' : 'rows';
  const forward = side === 'south' || side === 'east';
  // How far `to` must sit across the wall for each shared row (or column) to clear `from`'s art.
  let across = forward ? -Infinity : Infinity;
  for (let at = 0; at < (vertical ? from.width : from.height); at++) {
    const a = spanAt(from, axis, at), b = spanAt(to, axis, at - lineUp);
    if (!a || !b) continue;
    across = forward ? Math.max(across, a[1] - b[0] + gap) : Math.min(across, a[0] - b[1] - gap);
  }
  if (!Number.isFinite(across)) {
    across = forward ? (vertical ? from.height : from.width) + gap : -gap - (vertical ? to.height : to.width);
  }
  return vertical ? { x: lineUp, y: across } : { x: across, y: lineUp };
}

function docksOf(rooms: RoomData[], gap: number): PlanDock[] {
  const byId = new Map(rooms.map((room) => [room.id, room]));
  const docks: PlanDock[] = [];
  for (const room of rooms) {
    for (const [door, link] of Object.entries(room.links)) {
      const other = byId.get(link.room);
      const exit = room.nav.exits.find((candidate) => candidate.id === door && candidate.kind === 'door');
      const otherExit = other?.nav.exits.find((candidate) => candidate.id === link.door && candidate.kind === 'door');
      if (!other || other === room || !exit || !otherExit) continue;
      docks.push({
        from: { room: room.id, door }, to: { room: other.id, door: link.door }, side: exitSide(exit),
        offset: dockOffset(room, exit, other, otherExit, gap),
      });
    }
  }
  const key = (dock: PlanDock) => `${dock.from.room}\u0000${dock.from.door}`;
  return docks.sort((a, b) => key(a).localeCompare(key(b)));
}

/** Lays out every room on one level. Rooms on other levels are ignored, as are links leading to them. */
export function planFloor(allRooms: RoomData[], level: number, style: FloorPlanStyle = FLOOR_PLAN_STYLE): FloorPlan {
  const rooms = allRooms.filter((room) => room.level === level);
  const parts = components(rooms).map((group) => {
    const layout = new LevelLayout(group, style);
    layout.place(rootOf(group, (room) => layout.degree(room)));
    const links = layout.route();
    const placed = group.map((room) => ({ room, rect: layout.rects.get(room.id)! }));
    const stubs: PlanStub[] = placed.flatMap(({ room, rect }) => room.nav.exits
      .filter((exit) => exit.kind === 'door' && !(room.links[exit.id] && layout.rects.has(room.links[exit.id].room)))
      .map((exit) => {
        const side = exitSide(exit);
        const position = portPosition(rect, side, exit, style.portInset);
        return { room: room.id, door: exit.id, side, points: [wallPoint(rect, side, position), wallPoint(rect, side, position, style.stub)] as [Point, Point] };
      }));
    return { layout, placed, links, stubs, bounds: boundsOf(placed.map(({ rect }) => rect)) };
  });

  // Unconnected parts sit side by side, centred on a shared horizon.
  const height = Math.max(0, ...parts.map((part) => part.bounds.h));
  const plan: FloorPlan = { level, width: 0, height: 0, rooms: [], links: [], stubs: [], banks: [], docks: docksOf(rooms, style.dockGap) };
  let x = style.padding;
  for (const part of parts) {
    const dx = x - part.bounds.x;
    const dy = style.padding + (height - part.bounds.h) / 2 - part.bounds.y;
    const move = (point: Point) => ({ x: point.x + dx, y: point.y + dy });
    for (const { room, rect } of part.placed) {
      const bank = part.layout.bankOf.get(room.id);
      plan.rooms.push({
        id: room.id, ...shift(rect, dx, dy),
        elevator: room.nav.exits.some((exit) => exit.kind === 'elevator'),
        ...(bank ? { bank: bank.bank, lane: bank.lane } : {}),
      });
    }
    plan.links.push(...part.links.map((link) => ({ ...link, points: link.points.map(move) })));
    plan.stubs.push(...part.stubs.map((stub) => ({ ...stub, points: stub.points.map(move) as [Point, Point] })));
    plan.banks.push(...part.layout.banks.map((bank) => ({ ...bank, ...shift(bank, dx, dy) })));
    x += part.bounds.w + style.componentGap;
  }
  plan.width = Math.max(0, x - style.componentGap + style.padding);
  plan.height = height + style.padding * 2;
  return plan;
}

/** Every level's floor plan, keyed by level. */
export function planFacility(rooms: RoomData[], style: FloorPlanStyle = FLOOR_PLAN_STYLE): Map<number, FloorPlan> {
  const levels = [...new Set(rooms.map((room) => room.level))].sort((a, b) => a - b);
  return new Map(levels.map((level) => [level, planFloor(rooms, level, style)]));
}

/** One floor of a lift ride: the part of its plan on show (may be empty), and where the shaft runs through it. */
export interface StackFloor {
  level: number;
  bounds: Rect;
  /** Plan x of the lift shaft on this floor. */
  shaft: number;
}

/**
 * Stacks floors into one building for a lift ride, the way docks join rooms at a door: every floor's
 * shaft lines up with `home`'s, and floors sit in level order (deeper levels, with higher numbers,
 * below), `gap` apart for each level between them. Returns where each floor's plan origin sits
 * relative to `home`'s.
 */
export function stackFloors(floors: readonly StackFloor[], home: number, gap: number): Map<number, Point> {
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  const start = sorted.findIndex((floor) => floor.level === home);
  const offsets = new Map<number, Point>();
  if (start < 0) return offsets;
  const shaft = sorted[start].shaft;
  offsets.set(home, { x: 0, y: 0 });
  for (const step of [-1, 1]) {
    let previous = sorted[start];
    for (let i = start + step; i >= 0 && i < sorted.length; i += step) {
      const floor = sorted[i];
      const above = previous.bounds.y + offsets.get(previous.level)!.y;
      const space = gap * Math.abs(floor.level - previous.level);
      const y = step < 0
        ? above - space - (floor.bounds.y + floor.bounds.h)
        : above + previous.bounds.h + space - floor.bounds.y;
      offsets.set(floor.level, { x: shaft - floor.shaft, y });
      previous = floor;
    }
  }
  return offsets;
}
