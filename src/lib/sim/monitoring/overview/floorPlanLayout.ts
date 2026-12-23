// The floor plan's layout engine. Starting from the best-connected room, every room is placed next to
// the one its door leads out of, in a channel wide enough for its connectors. Leaf rooms (one door, no
// way on) that hang off the same wall are stacked together as a rigid "bank", with two lanes when their
// doors sit on two depths. Nothing here is hand-placed, and the result never depends on iteration order.

import type { DoorSide, NavExit, Point, Rect } from '../../rooms/navMap.ts';
import type { RoomData } from '../../rooms/room.ts';
import {
  NORMAL, OPPOSITE, SIDES, across, along, alongStart, boundsOf, center, depth, edge, exitSide, horizontal, length,
  portPosition, resolvePlacement, shift, simplify,
} from './floorPlanGeometry.ts';
import type { FloorPlanStyle, PlanBank, PlanLink } from './floorPlanTypes.ts';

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

/** One room of a bank in wall coordinates: `u` runs along the parent's wall, `v` away from it. */
interface BankItem {
  edge: Edge;
  lane: number;
  u: number;
  v: number;
  rect: Rect;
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

/** Lays a bank's lanes out in wall coordinates, each lane centred on the bank and `gap` behind the last. */
function bankItems(lanes: Edge[][], side: DoorSide, gap: number): BankItem[] {
  const items: BankItem[] = [];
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
  return items;
}

/** Puts a bank's items on the plane: it starts at `wall` and is centred on `middle` along the parent's wall. */
function bankRects(items: BankItem[], side: DoorSide, wall: number, middle: number): Rect[] {
  const n = NORMAL[side];
  return items.map((item) => {
    const d = depth(side, item.rect);
    const out = n.x + n.y < 0 ? wall - item.v - d : wall + item.v;
    const position = Math.round(middle + item.u);
    return horizontal(side)
      ? { x: out, y: position, w: item.rect.w, h: item.rect.h }
      : { x: position, y: out, w: item.rect.w, h: item.rect.h };
  });
}

export class LevelLayout {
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

  private neighbours(room: RoomData) {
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
      const edges = this.childEdges(parent);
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

  /** The doors of `parent` that lead to rooms not placed yet, one edge per room. */
  private childEdges(parent: RoomData): Edge[] {
    const edges: Edge[] = [];
    for (const { door, link, other } of this.neighbours(parent)) {
      if (this.rects.has(other.id) || edges.some((edge) => edge.child === other)) continue;
      const parentExit = parent.nav.exits.find((exit) => exit.id === door);
      const childExit = other.nav.exits.find((exit) => exit.id === link.door);
      if (!parentExit || !childExit) continue;
      edges.push({ parent, child: other, side: exitSide(parentExit), parentExit, childExit });
    }
    return edges;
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
    const items = bankItems(lanes, side, this.style.spacing);

    // Centre the bank on its doors, so it sits opposite the stretch of wall they're in.
    const anchors = edges.map((edge) => alongStart(side, parentRect) + along(side, center(edge.parentExit.bounds)));
    const middle = (Math.min(...anchors) + Math.max(...anchors)) / 2;
    const n = NORMAL[side];
    const rects = bankRects(items, side, edge(side, parentRect) + channel * (n.x + n.y), middle);

    const offset = this.resolve(boundsOf(rects), side);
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
    this.connectBank(items, placed, side, parentRect, channel);
  }

  /** Rooms in outer lanes route through a gap in every nearer lane, jogging across in front of their own. */
  private connectBank(items: BankItem[], placed: Rect[], side: DoorSide, parentRect: Rect, channel: number) {
    const facing = OPPOSITE[side];
    const n = NORMAL[side];
    const gap = this.style.spacing;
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
    const groups = new Map<string, Connector[]>();
    for (const connector of this.connectors) {
      const key = `${connector.parent.id}:${connector.side}`;
      groups.set(key, [...(groups.get(key) ?? []), connector]);
    }
    return [...groups.values()].flatMap((group) => this.routeChannel(group));
  }

  /** Routes the connectors leaving one wall of one room. */
  private routeChannel(group: Connector[]): PlanLink[] {
    const { parent, side, channel } = group[0];
    const parentRect = this.rects.get(parent.id)!;
    const n = NORMAL[side];
    const sign = n.x + n.y;
    const wall = edge(side, parentRect);
    const toPoint = (u: number, v: number): Point => (horizontal(side) ? { x: wall + v * sign, y: u } : { x: u, y: wall + v * sign });
    const facing = OPPOSITE[side];

    const ports = this.fanPorts(group, parentRect, side);
    const legs = group.map((connector, i) => {
      const childRect = this.rects.get(connector.child.id)!;
      const childPort = portPosition(childRect, facing, connector.childExit, this.style.portInset);
      const childV = (edge(facing, childRect) - wall) * sign;
      const leave = connector.crossing?.gapAlong ?? childPort;
      return { connector, parentPort: ports[i], childPort, childV, leave };
    });
    // The connector travelling furthest along the channel takes the track nearest the parent, so tracks nest instead of crossing.
    const tracks = legs.map((_, i) => i)
      .sort((a, b) => Math.abs(legs[b].leave - legs[b].parentPort) - Math.abs(legs[a].leave - legs[a].parentPort) ||
        legs[a].parentPort - legs[b].parentPort);
    return tracks.map((legIndex, rank) => {
      const leg = legs[legIndex];
      const track = (channel * (rank + 1)) / (tracks.length + 1);
      const points = [toPoint(leg.parentPort, 0), toPoint(leg.parentPort, track), toPoint(leg.leave, track)];
      if (leg.connector.crossing) {
        points.push(toPoint(leg.leave, leg.connector.crossing.v), toPoint(leg.childPort, leg.connector.crossing.v));
      }
      points.push(toPoint(leg.childPort, leg.childV));
      return {
        from: { room: parent.id, door: leg.connector.parentExit.id },
        to: { room: leg.connector.child.id, door: leg.connector.childExit.id },
        points: simplify(points),
      };
    });
  }

  /** Where each connector meets the parent's wall. Doors close together along it would share a port, so they fan out around their centre. */
  private fanPorts(group: Connector[], parentRect: Rect, side: DoorSide): number[] {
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
    return ports;
  }
}
