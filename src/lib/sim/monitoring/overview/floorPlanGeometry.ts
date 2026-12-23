// The geometry a floor plan is built from: rects, walls and their coordinates, door ports, polylines
// and the placement search that keeps rooms apart. Pure maths, with no knowledge of rooms' doors or links.

import type { DoorSide, NavExit, Point, Rect } from '../../rooms/navMap.ts';
import { FLOOR_PLAN_STYLE } from './floorPlanTypes.ts';

export const SIDES: DoorSide[] = ['north', 'east', 'south', 'west'];
export const OPPOSITE: Record<DoorSide, DoorSide> = { north: 'south', south: 'north', east: 'west', west: 'east' };
/** Outward direction of each wall. */
export const NORMAL: Record<DoorSide, Point> = { north: { x: 0, y: -1 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 }, east: { x: 1, y: 0 } };
export const horizontal = (side: DoorSide) => side === 'east' || side === 'west';

export function exitSide(exit: NavExit): DoorSide {
  if (exit.side) return exit.side;
  const prefix = exit.id.split('-')[0] as DoorSide;
  return SIDES.includes(prefix) ? prefix : 'south';
}

export const center = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
/** Coordinate running along a wall on this side. */
export const along = (side: DoorSide, point: Point) => (horizontal(side) ? point.y : point.x);
/** Coordinate running across a wall on this side. */
export const across = (side: DoorSide, point: Point) => (horizontal(side) ? point.x : point.y);
/** Size of a rect along a wall on this side, and out from it. */
export const length = (side: DoorSide, rect: Rect) => (horizontal(side) ? rect.h : rect.w);
export const depth = (side: DoorSide, rect: Rect) => (horizontal(side) ? rect.w : rect.h);
export const alongStart = (side: DoorSide, rect: Rect) => (horizontal(side) ? rect.y : rect.x);
/** Coordinate of a rect's wall on this side. */
export const edge = (side: DoorSide, rect: Rect) =>
  side === 'north' ? rect.y : side === 'south' ? rect.y + rect.h : side === 'west' ? rect.x : rect.x + rect.w;

export const overlaps = (a: Rect, b: Rect, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

const inflate = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, w: rect.w + by * 2, h: rect.h + by * 2 });
export const shift = (rect: Rect, dx: number, dy: number): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });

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
export function wallPoint(rect: Rect, side: DoorSide, position: number, out = 0): Point {
  const n = NORMAL[side];
  const base = edge(side, rect) + out * (n.x + n.y);
  return horizontal(side) ? { x: base, y: position } : { x: position, y: base };
}

/** Where a door's connector meets its room's wall: the door's centre, pushed onto the wall. */
export function portPosition(rect: Rect, side: DoorSide, exit: NavExit, inset: number) {
  const start = alongStart(side, rect);
  const position = start + along(side, center(exit.bounds));
  return Math.min(start + length(side, rect) - inset, Math.max(start + inset, position));
}

/** Drops repeated and collinear points. */
export function simplify(points: Point[]): Point[] {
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
