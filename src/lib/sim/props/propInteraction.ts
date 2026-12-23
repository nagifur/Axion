// Where someone stands to use a prop: a point along its interaction side, snapped to walkable floor.
import type { Point, Room } from '../rooms/room.ts';
import type { Prop } from './prop.ts';

/** Pixels between the prop's artwork and the point someone stands at. */
const INTERACTION_GAP = 4;
const INTERACTION_SNAP_DISTANCE = 16;

/** `position` (0 to 1) runs along the interaction side; mirrored props count from the other end. */
export function interactionPointAt(prop: Prop, position: number): Point {
  if (!Number.isFinite(position) || position < 0 || position > 1) {
    throw new Error(`${prop.type}: interaction position must be between 0 and 1.`);
  }
  const bounds = prop.bounds;
  const center = {
    x: bounds.x + bounds.w * (prop.flip ? 1 - position : position),
    y: bounds.y + bounds.h * position,
  };
  switch (prop.side) {
    case 'top': return { x: center.x, y: bounds.y - INTERACTION_GAP };
    case 'bottom': return { x: center.x, y: bounds.y + bounds.h + INTERACTION_GAP };
    case 'left': return { x: bounds.x - INTERACTION_GAP, y: center.y };
    case 'right': return { x: bounds.x + bounds.w + INTERACTION_GAP, y: center.y };
  }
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
