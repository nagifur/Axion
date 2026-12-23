// Lays a whole level out as one floor plan for the monitor's overview: every camera's room drawn at
// its real pixel size, placed next to the rooms its doors lead to, never overlapping, with the
// passages between them routed as orthogonal connectors. Pure geometry over RoomData, so the layout
// is deterministic and testable without a browser. Nothing here is hand-placed: rows of identical
// rooms (cells, personal rooms) are recognised from their doors and stacked as rigid "banks", and a
// bank with doors on two depths (a front and a back row of cells) becomes a bank with two lanes.
// This is the entry point; the plan's shapes and tuning are in floorPlanTypes.ts, the engine in
// floorPlanLayout.ts, its geometry in floorPlanGeometry.ts and the glide joins in floorPlanJoins.ts.

import type { Point, Rect } from '../../rooms/navMap.ts';
import type { RoomData } from '../../rooms/room.ts';
import { LevelLayout } from './floorPlanLayout.ts';
import { boundsOf, exitSide, portPosition, shift, wallPoint } from './floorPlanGeometry.ts';
import { docksOf } from './floorPlanJoins.ts';
import { FLOOR_PLAN_STYLE, type FloorPlan, type FloorPlanStyle, type PlanLink, type PlanStub } from './floorPlanTypes.ts';

export { exitSide, overlaps, resolvePlacement } from './floorPlanGeometry.ts';
export { dockOffset, stackFloors, type StackFloor } from './floorPlanJoins.ts';
export { FLOOR_PLAN_STYLE, type FloorPlan, type PlanDock, type PlanDoor, type PlanRoom } from './floorPlanTypes.ts';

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

/** One group of connected rooms laid out on its own, before it is placed beside the level's other parts. */
interface PlanPart {
  layout: LevelLayout;
  placed: { room: RoomData; rect: Rect }[];
  links: PlanLink[];
  stubs: PlanStub[];
  bounds: Rect;
}

function layoutPart(group: RoomData[], style: FloorPlanStyle): PlanPart {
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
}

/** Adds a part to the plan, moved by (`dx`, `dy`). */
function addPart(plan: FloorPlan, part: PlanPart, dx: number, dy: number) {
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
}

/** Lays out every room on one level. Rooms on other levels are ignored, as are links leading to them. */
export function planFloor(allRooms: RoomData[], level: number, style: FloorPlanStyle = FLOOR_PLAN_STYLE): FloorPlan {
  const rooms = allRooms.filter((room) => room.level === level);
  const parts = components(rooms).map((group) => layoutPart(group, style));

  // Unconnected parts sit side by side, centred on a shared horizon.
  const height = Math.max(0, ...parts.map((part) => part.bounds.h));
  const plan: FloorPlan = { level, width: 0, height: 0, rooms: [], links: [], stubs: [], banks: [], docks: docksOf(rooms, style.dockGap) };
  let x = style.padding;
  for (const part of parts) {
    addPart(plan, part, x - part.bounds.x, style.padding + (height - part.bounds.h) / 2 - part.bounds.y);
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
