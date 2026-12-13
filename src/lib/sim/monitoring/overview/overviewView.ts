// Camera math and draw scheduling for the floor overview, kept free of the DOM so it can be tested.
// A view maps plan pixels to screen pixels: screen = plan * scale + (x, y).

import type { Point, Rect } from '../../rooms/navMap.ts';

export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** How far the overview may zoom, relative to the scale that fits the whole floor. */
export const OVERVIEW_ZOOM = {
  /** Never smaller than this fraction of the fit. */
  minOfFit: 0.85,
  /** Never larger than this many screen pixels per room pixel. */
  max: 3,
  /** One wheel notch or +/- press. */
  step: 1.35,
  /** Screen pixels kept around the floor when fitting it. */
  margin: 18,
  /** Part of the screen that must keep showing the plan while panning. */
  keepVisible: 0.25,
};

export const toScreen = (view: View, point: Point): Point => ({ x: point.x * view.scale + view.x, y: point.y * view.scale + view.y });
export const toPlan = (view: View, point: Point): Point => ({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale });
export const screenRect = (view: View, rect: Rect): Rect => ({
  x: rect.x * view.scale + view.x, y: rect.y * view.scale + view.y, w: rect.w * view.scale, h: rect.h * view.scale,
});

/**
 * Shows the whole plan, centred, as large as fits. `top` keeps a band at the top of the screen clear,
 * and `right` one down the right-hand side.
 */
export function fitView(plan: Size, screen: Size, margin = OVERVIEW_ZOOM.margin, top = 0, right = 0): View {
  const width = screen.width - right;
  const height = screen.height - top;
  const scale = Math.min((width - margin * 2) / plan.width, (height - margin * 2) / plan.height);
  return { scale, x: (width - plan.width * scale) / 2, y: top + (height - plan.height * scale) / 2 };
}

/** The view that puts plan rect `from` exactly on screen rect `to` (same aspect assumed; width wins). */
export function frameView(from: Rect, to: Rect): View {
  const scale = to.w / from.w;
  return { scale, x: to.x - from.x * scale, y: to.y - from.y * scale };
}

/** Keeps enough of the plan on screen that it can't be lost by panning. */
export function clampView(view: View, plan: Size, screen: Size, keep = OVERVIEW_ZOOM.keepVisible): View {
  const axis = (offset: number, size: number, available: number) => {
    const visible = Math.min(size, available) * keep;
    return Math.min(available - visible, Math.max(visible - size, offset));
  };
  return { scale: view.scale, x: axis(view.x, plan.width * view.scale, screen.width), y: axis(view.y, plan.height * view.scale, screen.height) };
}

export function zoomLimits(plan: Size, screen: Size) {
  const fit = fitView(plan, screen).scale;
  return { min: fit * OVERVIEW_ZOOM.minOfFit, max: Math.max(fit, OVERVIEW_ZOOM.max), fit };
}

/** Zooms by `factor`, keeping the plan point under `anchor` (screen pixels) fixed. */
export function zoomAbout(view: View, factor: number, anchor: Point, limits: { min: number; max: number }): View {
  const scale = Math.min(limits.max, Math.max(limits.min, view.scale * factor));
  const ratio = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Between two views: the scale changes geometrically (so zooming feels even) while `focus` (a plan
 * point) glides in a straight line on screen, which keeps the room being zoomed to steady.
 */
export function interpolateView(from: View, to: View, t: number, focus: Point): View {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const scale = from.scale * (to.scale / from.scale) ** t;
  const start = toScreen(from, focus);
  const end = toScreen(to, focus);
  const screen = { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
  return { scale, x: screen.x - focus.x * scale, y: screen.y - focus.y * scale };
}

/** Feel of a camera gliding across the floor plan from one room to another. Durations in milliseconds. */
export const CAMERA_GLIDE = {
  /** How much the camera pulls back to travel: higher pulls back further and pans less up close. */
  rho: 1.25,
  /** Duration per unit of path length (roughly, per screen-width travelled at the zoom in use). */
  msPerUnit: 300,
  min: 420,
  max: 1150,
  /** Before landing, the other rooms fade out over this long, so the hand-off to the live feed is clean. */
  fade: 240,
  /**
   * Through a door the rooms are docked side by side and the camera slides straight across instead
   * of flying. It eases back this fraction mid-slide for a touch of depth (0 keeps the zoom level).
   */
  slidePullBack: 0.06,
};

export interface GlidePath {
  /** The view `t` (0..1) of the way along; exact at both ends. */
  at(t: number): View;
  /** Path length in van Wijk's units: log-zoom and screen-widths of travel together. */
  length: number;
}

/**
 * The smooth zoom-and-pan path between two views (van Wijk & Nuij, "Smooth and efficient zooming
 * and panning"): it pulls back just enough to bring the destination into sight, travels, and settles
 * in, so a short hop barely zooms and a long one flies over the floor. Views keep `screen`'s aspect.
 */
export function glidePath(from: View, to: View, screen: Size, rho = CAMERA_GLIDE.rho): GlidePath {
  const middle = { x: screen.width / 2, y: screen.height / 2 };
  const c0 = toPlan(from, middle), c1 = toPlan(to, middle);
  const w0 = screen.width / from.scale, w1 = screen.width / to.scale;
  const dx = c1.x - c0.x, dy = c1.y - c0.y;
  const d = Math.hypot(dx, dy);
  const viewAt = (cx: number, cy: number, width: number): View => {
    const scale = screen.width / width;
    return { scale, x: middle.x - cx * scale, y: middle.y - cy * scale };
  };
  const ends = (inner: (t: number) => View) => (t: number) => (t <= 0 ? from : t >= 1 ? to : inner(t));
  const rho2 = rho * rho;

  // Same centre: a pure zoom, even in log-scale.
  if (d < 1e-6 * Math.max(w0, w1)) {
    const S = Math.log(w1 / w0) / rho;
    return { length: Math.abs(S), at: ends((t) => viewAt(c0.x + dx * t, c0.y + dy * t, w0 * Math.exp(rho * S * t))) };
  }
  const b0 = (w1 * w1 - w0 * w0 + rho2 * rho2 * d * d) / (2 * w0 * rho2 * d);
  const b1 = (w1 * w1 - w0 * w0 - rho2 * rho2 * d * d) / (2 * w1 * rho2 * d);
  const r = (bi: number) => Math.log(Math.sqrt(bi * bi + 1) - bi);
  const r0 = r(b0), r1 = r(b1);
  const S = (r1 - r0) / rho;
  const cosh0 = Math.cosh(r0), sinh0 = Math.sinh(r0);
  return {
    length: S,
    at: ends((t) => {
      const s = t * S;
      const u = (w0 / (rho2 * d)) * (cosh0 * Math.tanh(rho * s + r0) - sinh0);
      return viewAt(c0.x + u * dx, c0.y + u * dy, (w0 * cosh0) / Math.cosh(rho * s + r0));
    }),
  };
}

/** How long a glide along a path of `length` takes. */
export const glideDuration = (length: number) =>
  Math.min(CAMERA_GLIDE.max, Math.max(CAMERA_GLIDE.min, CAMERA_GLIDE.min * 0.5 + length * CAMERA_GLIDE.msPerUnit));

/**
 * A straight dolly from one view to another: the centre moves in a line, the zoom changes evenly in
 * log-scale and dips by `pullBack` mid-way. Its length is in the same units as `glidePath`'s.
 */
export function slidePath(from: View, to: View, screen: Size, pullBack = CAMERA_GLIDE.slidePullBack): GlidePath {
  const middle = { x: screen.width / 2, y: screen.height / 2 };
  const c0 = toPlan(from, middle), c1 = toPlan(to, middle);
  const w0 = screen.width / from.scale, w1 = screen.width / to.scale;
  const zoom = Math.log(w1 / w0);
  const at = (t: number): View => {
    if (t <= 0) return from;
    if (t >= 1) return to;
    const scale = screen.width / (w0 * Math.exp(zoom * t) * (1 + pullBack * Math.sin(Math.PI * t)));
    return { scale, x: middle.x - (c0.x + (c1.x - c0.x) * t) * scale, y: middle.y - (c0.y + (c1.y - c0.y) * t) * scale };
  };
  return { at, length: Math.hypot(c1.x - c0.x, c1.y - c0.y) / Math.sqrt(w0 * w1) + Math.abs(zoom) };
}

/**
 * Feel of riding the lift between floors. Floors are stacked along the shaft (see stackFloors in
 * floorPlan.ts) and the camera dollies straight along it, past every floor in between.
 */
export const LIFT_RIDE = {
  /** Plan pixels of open shaft between two stacked floors, per level apart. */
  gap: 260,
  /** How far the camera eases back mid-ride, so the shaft and the floors going past come into view. */
  pullBack: 0.32,
  /** Milliseconds: a base, plus a stretch per level travelled, capped. */
  base: 650,
  perLevel: 320,
  max: 2000,
  /** Width of the shaft drawn beside a room that has no lift of its own (plan pixels). */
  shaftWidth: 120,
};

/** The camera's path along the shaft: a straight dolly with a deeper pull-back than a door slide. */
export const liftPath = (from: View, to: View, screen: Size) => slidePath(from, to, screen, LIFT_RIDE.pullBack);

/** How long a ride across `levels` floors takes. */
export const liftDuration = (levels: number) => Math.min(LIFT_RIDE.max, LIFT_RIDE.base + LIFT_RIDE.perLevel * Math.abs(levels));

/**
 * Which floor the camera is at, as a fraction between floors: `floors` gives where each floor sits on
 * the axis of travel (any order), and `y` is the camera's position on that axis.
 */
export function levelAt(floors: readonly { level: number; y: number }[], y: number): number {
  const sorted = [...floors].sort((a, b) => a.y - b.y);
  if (!sorted.length) return 0;
  if (y <= sorted[0].y) return sorted[0].level;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (y <= b.y) return a.level + (b.level - a.level) * ((y - a.y) / (b.y - a.y || 1));
  }
  return sorted[sorted.length - 1].level;
}

export const sameView = (a: View, b: View) =>
  Math.abs(a.scale - b.scale) < 1e-6 && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;

export interface TileDemand {
  id: string;
  /** Milliseconds since the tile was last drawn (Infinity if never). */
  age: number;
  /** On screen at all; off-screen tiles are skipped. */
  visible: boolean;
  /** Relative importance: watched, hovered, busy rooms refresh more often. */
  weight: number;
}

/**
 * Orders feeds by how overdue they are, so a frame budget is spent where it shows. Never-drawn
 * visible tiles come first, then the largest weighted age; ties go by id so the order is stable.
 */
export function scheduleTiles(tiles: readonly TileDemand[]): string[] {
  return tiles.filter((tile) => tile.visible)
    .map((tile) => ({ id: tile.id, score: tile.age === Infinity ? Infinity : tile.age * tile.weight }))
    .sort((a, b) => (b.score === a.score ? a.id.localeCompare(b.id) : b.score - a.score))
    .map((tile) => tile.id);
}

/**
 * Adapts how many milliseconds of each frame go to drawing feeds: backs off when frames run long,
 * creeps back up while they're comfortably fast.
 */
export class DrawBudget {
  ms: number;
  private readonly min: number;
  private readonly max: number;

  constructor(start = 6, min = 2, max = 10) {
    this.ms = start;
    this.min = min;
    this.max = max;
  }

  /** Feeds the length of the last whole frame, in milliseconds. */
  frame(elapsed: number) {
    if (elapsed > 24) this.ms = Math.max(this.min, this.ms * 0.8);
    else if (elapsed < 18) this.ms = Math.min(this.max, this.ms + 0.25);
  }
}

/** What the overview needs to know about a passage door to colour the connector through it. */
export interface DoorLike {
  readonly broken: boolean;
  readonly powered: boolean;
  readonly passable: boolean;
}

/**
 * How connectors show the door they pass through, most urgent first: the first state whose test
 * matches wins. Doorways without a door are open. Colours live in the page CSS by id.
 */
export const LINK_STATES = [
  { id: 'broken', label: 'Broken door', test: (door: DoorLike) => door.broken },
  { id: 'unpowered', label: 'No power', test: (door: DoorLike) => !door.powered },
  { id: 'open', label: 'Open', test: (door: DoorLike) => door.passable },
  { id: 'closed', label: 'Closed', test: () => true },
] as const;

export type LinkState = (typeof LINK_STATES)[number]['id'];

export function linkState(door: DoorLike | undefined): LinkState {
  if (!door) return 'open';
  return LINK_STATES.find((state) => state.test(door))!.id;
}

export function polylineLength(points: readonly Point[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return length;
}

/** The point `t` (0..1) of the way along a polyline, by distance. */
export function pointAlong(points: readonly Point[], t: number): Point {
  if (points.length === 1 || t <= 0) return points[0];
  let remaining = Math.min(1, t) * polylineLength(points);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const segment = Math.hypot(b.x - a.x, b.y - a.y);
    if (remaining <= segment && segment > 0) {
      const k = remaining / segment;
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
    remaining -= segment;
  }
  return points[points.length - 1];
}
