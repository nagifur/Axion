// Where a placed prop's frame, artwork and floor edge are in a room, once flipping is accounted for. Pure functions of the placement.
import type { Rect } from '../rooms/navMap.ts';
import { mirrorArea } from './propCollisions.ts';
import type { PlacedProp } from './prop.ts';
import { propTypeOf, type PropSide, type PropType } from './propTypes.ts';

/** A frame-relative area (authored on the unflipped artwork) in room coordinates. */
export function placeFrameArea(prop: PlacedProp, area: Rect): Rect {
  const placed = prop.flip ? mirrorArea(area, prop.w) : area;
  return { x: prop.x + placed.x, y: prop.y + placed.y, w: placed.w, h: placed.h };
}

/** Inverse of placeFrameArea: a room area as frame-relative, unflipped coordinates. */
export function frameAreaOf(prop: PlacedProp, area: Rect): Rect {
  const local = { x: area.x - prop.x, y: area.y - prop.y, w: area.w, h: area.h };
  return prop.flip ? mirrorArea(local, prop.w) : local;
}

/** Visible bounds in room coordinates, with frame padding and mirroring accounted for. */
export function propBounds(prop: PlacedProp): Rect {
  return placeFrameArea(prop, prop.artBounds ?? { x: 0, y: 0, w: prop.w, h: prop.h });
}

function depthLine(prop: PlacedProp): PropType['depthLine'] {
  const line = propTypeOf(prop.type).depthLine;
  if (line && ![line.from.x, line.from.y, line.to.x, line.to.y].every(Number.isFinite)) {
    throw new Error(`${prop.type}: depthLine endpoints must have finite coordinates.`);
  }
  if (line && line.from.x === line.to.x) {
    throw new Error(`${prop.type}: depthLine endpoints must have different x coordinates.`);
  }
  return line;
}

/** Frontmost depth used for seated occupants and emitted particles. */
export function propDepth(prop: PlacedProp): number {
  const bounds = propBounds(prop);
  const line = depthLine(prop);
  return line
    ? Math.max(bounds.y + bounds.h, prop.y + line.from.y, prop.y + line.to.y)
    : bounds.y + bounds.h;
}

/** Floor depth at a screen x coordinate; an angled edge is clamped at its endpoints. */
export function propDepthAt(prop: PlacedProp, x: number): number {
  const line = depthLine(prop);
  if (!line) return propDepth(prop);
  const fromX = prop.x + (prop.flip ? prop.w - line.from.x : line.from.x);
  const toX = prop.x + (prop.flip ? prop.w - line.to.x : line.to.x);
  const t = Math.max(0, Math.min(1, (x - fromX) / (toX - fromX)));
  return prop.y + line.from.y + (line.to.y - line.from.y) * t;
}

export function mirrorPropSide(side: PropSide): PropSide {
  return side === 'left' ? 'right' : side === 'right' ? 'left' : side;
}
