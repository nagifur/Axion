// Where someone stands to use a prop: a point along its interaction side, snapped to walkable floor.
import type { Point, Room } from '../rooms/room.ts';
import type { Prop } from './prop.ts';
import type { PropSide } from './propTypes.ts';

/** Pixels between the prop's artwork and the point someone stands at. */
const INTERACTION_GAP = 4;
const INTERACTION_SNAP_DISTANCE = 16;

/**
 * A point `gap` pixels off one side of the prop's artwork. `side` is in room coordinates; `position` (0 to 1)
 * runs along it, and mirrored props count horizontal sides from the other end.
 */
export function pointBeside(prop: Prop, side: PropSide, position: number, gap = INTERACTION_GAP): Point {
  if (!Number.isFinite(position) || position < 0 || position > 1) {
    throw new Error(`${prop.type}: interaction position must be between 0 and 1.`);
  }
  const bounds = prop.bounds;
  const center = {
    x: bounds.x + bounds.w * (prop.flip ? 1 - position : position),
    y: bounds.y + bounds.h * position,
  };
  switch (side) {
    case 'top': return { x: center.x, y: bounds.y - gap };
    case 'bottom': return { x: center.x, y: bounds.y + bounds.h + gap };
    case 'left': return { x: bounds.x - gap, y: center.y };
    case 'right': return { x: bounds.x + bounds.w + gap, y: center.y };
  }
}

/** Preferred standing point on the prop's interaction side, before snapping to the walkable floor. */
export function interactionPointAt(prop: Prop, position: number): Point {
  return pointBeside(prop, prop.side, position);
}

/** Where someone stands to use or repair the prop, or null if its configured side is inaccessible. */
export function standPointAt(prop: Prop, room: Room, position: number): Point | null {
  const point = interactionPointAt(prop, position);
  if (!prop.interactionSide && !prop.kind.interactionSide) return room.nearestWalkable(point);
  const bounds = prop.bounds;
  const onSide = (candidate: Point) => {
    switch (prop.side) {
      case 'top': return candidate.y <= bounds.y;
      case 'bottom': return candidate.y >= bounds.y + bounds.h;
      case 'left': return candidate.x <= bounds.x;
      case 'right': return candidate.x >= bounds.x + bounds.w;
    }
  };
  return room.nearbyWalkable(point, INTERACTION_SNAP_DISTANCE, onSide);
}
