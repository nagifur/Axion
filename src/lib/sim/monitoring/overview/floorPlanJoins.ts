// How rooms and floors join for camera glides, apart from the overview's layout: two rooms docked
// doorway to doorway (`dockOffset`, `docksOf`) and floors stacked along a lift shaft (`stackFloors`).

import type { NavExit, Point, Rect } from '../../rooms/navMap.ts';
import type { RoomData } from '../../rooms/room.ts';
import { spanAt } from '../../rooms/roomShape.ts';
import { along, exitSide } from './floorPlanGeometry.ts';
import type { PlanDock } from './floorPlanTypes.ts';

type DockRoom = Pick<RoomData, 'width' | 'height' | 'shape'>;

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

export function docksOf(rooms: RoomData[], gap: number): PlanDock[] {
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
