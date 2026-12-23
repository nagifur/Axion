// Collision mode for the debug prop editor: draw, move and resize the floor areas a prop type
// blocks. Edits apply live to every prop of the type (see propCollisions.ts); navigation is rebuilt
// through onCommit once a change is dropped, like moving a prop.
//
// Gestures work in room pixels, which is what the pointer and screen directions use, and are
// converted to the unflipped frame only when written, so flipped props edit naturally.

import type { Prop } from '../props/prop.ts';
import { frameAreaOf, placeFrameArea } from '../props/propGeometry.ts';
import { PROP_COLLISIONS, sameCollisionAreas, type CollisionAreas } from '../props/propCollisions.ts';
import type { Rect } from '../rooms/navMap.ts';
import type { Point } from '../rooms/room.ts';

/** Which edges a resize handle drags, as screen directions: -1 left/top, 1 right/bottom, 0 neither. */
export interface Handle {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

export const COLLISION_PRESETS = ['base', 'artwork'] as const;
export type CollisionPreset = (typeof COLLISION_PRESETS)[number];
export const isCollisionPreset = (value: unknown): value is CollisionPreset =>
  COLLISION_PRESETS.some((preset) => preset === value);

export interface CollisionKey {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
}

const HANDLES: readonly Handle[] = [
  { x: -1, y: -1 }, { x: 0, y: -1 }, { x: 1, y: -1 },
  { x: -1, y: 0 }, { x: 1, y: 0 },
  { x: -1, y: 1 }, { x: 0, y: 1 }, { x: 1, y: 1 },
];

/** Half the size of a drawn resize handle, and its grab distance, in screen pixels. */
export const HANDLE_RADIUS_PX = 4;
/** Share of the artwork height the Base preset covers: the floor under a front-facing prop. */
const BASE_SHARE = 0.25;

const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};

function handleCursor({ x, y }: Handle): string {
  if (!x) return 'ns-resize';
  if (!y) return 'ew-resize';
  return x === y ? 'nwse-resize' : 'nesw-resize';
}

const contains = (rect: Rect, { x, y }: Point) => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The rectangle between two corners given in any order, at least one pixel each way. */
function spanning(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.max(1, Math.abs(b.x - a.x)), h: Math.max(1, Math.abs(b.y - a.y)) };
}

type Gesture =
  | { kind: 'draw'; start: Point; index: number | null }
  | { kind: 'move'; anchor: Point; origin: Rect; index: number }
  | { kind: 'resize'; handle: Handle; origin: Rect; index: number };

export class PropCollisionEditor {
  /** The prop being edited; its position and flip map the shared collision onto the screen. */
  readonly prop: Prop;
  /** Index of the selected area in the type's collision. */
  selected: number | null = null;
  /** Screen pixels per room pixel, updated as the overlay is drawn so handles keep their on-screen size. */
  viewScale = 1;
  private gesture: Gesture | null = null;
  /** The collision before the current gesture, for undo and Esc. */
  private before: CollisionAreas | null = null;
  private readonly undoStack: CollisionAreas[] = [];
  private readonly redoStack: CollisionAreas[] = [];
  private readonly onCommit: () => void;
  private readonly onChange: () => void;

  /** onCommit runs after each finished change (rebuild navigation); onChange after any visible change. */
  constructor(prop: Prop, onCommit: () => void, onChange: () => void) {
    this.prop = prop;
    this.onCommit = onCommit;
    this.onChange = onChange;
  }

  get type(): string {
    return this.prop.type;
  }

  /** The shared collision, relative to the unflipped frame, as saved. */
  get areas(): CollisionAreas {
    return PROP_COLLISIONS.of(this.type);
  }

  /** The collision on this prop, in room pixels. */
  get roomAreas(): Rect[] {
    return this.prop.blockedAreas;
  }

  /** The displayed frame in room pixels: areas must stay inside it. */
  get frame(): Rect {
    return placeFrameArea(this.prop, { x: 0, y: 0, w: this.prop.w, h: this.prop.h });
  }

  get selectedArea(): Readonly<Rect> | null {
    return this.selected === null ? null : this.areas[this.selected] ?? null;
  }

  get edited(): boolean {
    return PROP_COLLISIONS.isEdited(this.type);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Resize handles of the selected area, as room-pixel squares at a fixed on-screen size. */
  handles(): { handle: Handle; rect: Rect }[] {
    const area = this.selected === null ? null : this.roomAreas[this.selected];
    if (!area) return [];
    const radius = HANDLE_RADIUS_PX / this.viewScale;
    return HANDLES.map((handle) => ({
      handle,
      rect: {
        x: area.x + (handle.x + 1) / 2 * area.w - radius,
        y: area.y + (handle.y + 1) / 2 * area.h - radius,
        w: 2 * radius,
        h: 2 * radius,
      },
    }));
  }

  /** CSS cursor for the pointer position: resize over handles, move over areas, draw elsewhere. */
  cursorAt(point: Point): string {
    if (this.gesture?.kind === 'resize') return handleCursor(this.gesture.handle);
    if (this.gesture?.kind === 'move') return 'move';
    const handle = this.handleAt(point);
    if (handle) return handleCursor(handle);
    return this.areaAt(point) === null ? 'crosshair' : 'move';
  }

  pointerDown(point: Point) {
    this.before = this.areas;
    const handle = this.handleAt(point);
    if (handle && this.selected !== null) {
      this.gesture = { kind: 'resize', handle, origin: this.roomAreas[this.selected], index: this.selected };
    } else {
      const index = this.areaAt(point);
      this.selected = index;
      this.gesture = index === null
        ? { kind: 'draw', start: this.snap(point), index: null }
        : { kind: 'move', anchor: point, origin: this.roomAreas[index], index };
    }
    this.onChange();
  }

  pointerMove(point: Point) {
    const { gesture } = this;
    if (!gesture) return;
    if (gesture.kind === 'draw') {
      const end = this.snap(point);
      if (gesture.index === null && end.x === gesture.start.x && end.y === gesture.start.y) return;
      gesture.index ??= this.areas.length;
      this.selected = gesture.index;
      this.writeRoomArea(gesture.index, spanning(gesture.start, end));
    } else if (gesture.kind === 'move') {
      const { origin } = gesture;
      const dx = Math.round(point.x - gesture.anchor.x);
      const dy = Math.round(point.y - gesture.anchor.y);
      this.writeRoomArea(gesture.index, this.keptInside({ ...origin, x: origin.x + dx, y: origin.y + dy }));
    } else {
      this.writeRoomArea(gesture.index, this.resized(gesture.origin, gesture.handle, this.snap(point)));
    }
    this.onChange();
  }

  pointerUp() {
    const { gesture, before } = this;
    this.gesture = null;
    this.before = null;
    if (!gesture || !before) return;
    this.record(before);
  }

  /** Esc mid-gesture puts the collision back as it was. Returns whether there was a gesture. */
  cancelGesture(): boolean {
    if (!this.gesture || !this.before) return false;
    PROP_COLLISIONS.set(this.type, this.before);
    if (this.gesture.kind === 'draw') this.selected = null;
    this.gesture = null;
    this.before = null;
    this.onChange();
    return true;
  }

  /**
   * Collision-mode shortcuts. Returns whether the key was used; an unused Esc means "leave
   * collision mode", which is up to the caller.
   */
  key(event: CollisionKey): boolean {
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLowerCase();
      if (key === 'z') return event.shiftKey ? this.redo() : this.undo();
      if (key === 'y') return this.redo();
      return false;
    }
    const arrow = ARROWS[event.key];
    if (arrow) {
      const step = event.shiftKey ? 10 : 1;
      if (event.altKey) this.resizeSelected(arrow.x * step, arrow.y * step);
      else this.moveSelected(arrow.x * step, arrow.y * step);
      return this.selected !== null;
    }
    switch (event.key) {
      case 'Tab': return this.cycle(event.shiftKey ? -1 : 1);
      case 'Delete': case 'Backspace': this.deleteSelected(); return true;
      case 'Escape':
        if (this.cancelGesture()) return true;
        if (this.selected === null) return false;
        this.selected = null;
        this.onChange();
        return true;
      default: return false;
    }
  }

  /** Adds a starting area derived from the prop's visible artwork, and selects it. */
  addPreset(preset: CollisionPreset) {
    const art = this.prop.artBounds ?? { x: 0, y: 0, w: this.prop.w, h: this.prop.h };
    const h = preset === 'base' ? Math.max(1, Math.round(art.h * BASE_SHARE)) : art.h;
    const area = { x: art.x, y: art.y + art.h - h, w: art.w, h };
    this.change([...this.areas, area], this.areas.length);
  }

  deleteSelected() {
    const { selected } = this;
    if (selected === null) return;
    this.change(this.areas.filter((_, index) => index !== selected), null);
  }

  clear() {
    if (this.areas.length) this.change([], null);
  }

  /** Back to the collision in collisions.json; undoable like any other change. */
  revert() {
    this.change(PROP_COLLISIONS.savedOf(this.type), null);
  }

  undo(): boolean {
    return this.travel(this.undoStack, this.redoStack);
  }

  redo(): boolean {
    return this.travel(this.redoStack, this.undoStack);
  }

  private travel(from: CollisionAreas[], to: CollisionAreas[]): boolean {
    const collision = from.pop();
    if (!collision) return false;
    to.push(this.areas);
    PROP_COLLISIONS.set(this.type, collision);
    if (this.selected !== null && this.selected >= collision.length) this.selected = collision.length ? collision.length - 1 : null;
    this.onCommit();
    return true;
  }

  private moveSelected(dx: number, dy: number) {
    const area = this.selected === null ? null : this.roomAreas[this.selected];
    if (!area || this.selected === null) return;
    const before = this.areas;
    this.writeRoomArea(this.selected, this.keptInside({ ...area, x: area.x + dx, y: area.y + dy }));
    this.record(before);
  }

  /** Moves the right and bottom screen edges, so Alt+arrows feel the same on flipped props. */
  private resizeSelected(dx: number, dy: number) {
    const area = this.selected === null ? null : this.roomAreas[this.selected];
    if (!area || this.selected === null) return;
    const before = this.areas;
    const corner = { x: area.x + area.w + dx, y: area.y + area.h + dy };
    this.writeRoomArea(this.selected, this.resized(area, { x: dx ? 1 : 0, y: dy ? 1 : 0 }, this.insideFrame(corner)));
    this.record(before);
  }

  private cycle(direction: 1 | -1): boolean {
    const count = this.areas.length;
    if (!count) return false;
    this.selected = this.selected === null
      ? (direction > 0 ? 0 : count - 1)
      : (this.selected + direction + count) % count;
    this.onChange();
    return true;
  }

  /** Replaces the collision as one undoable step. */
  private change(areas: readonly Rect[], selected: number | null) {
    const before = this.areas;
    PROP_COLLISIONS.set(this.type, areas);
    this.selected = selected;
    this.record(before);
  }

  /** Makes a finished change undoable and rebuilds navigation; does nothing for a no-op. */
  private record(before: CollisionAreas) {
    if (sameCollisionAreas(before, this.areas)) {
      this.onChange();
      return;
    }
    this.undoStack.push(before);
    this.redoStack.length = 0;
    this.onCommit();
  }

  /** Writes a room-pixel area into the collision at `index`, appending if index is the length. */
  private writeRoomArea(index: number, area: Rect) {
    const areas = [...this.areas];
    areas[index] = frameAreaOf(this.prop, area);
    PROP_COLLISIONS.set(this.type, areas);
  }

  /** The area with the handle's edges moved to `point`; it can be dragged through itself. */
  private resized(origin: Rect, handle: Handle, point: Point): Rect {
    const left = handle.x < 0 ? point.x : origin.x;
    const right = handle.x > 0 ? point.x : origin.x + origin.w;
    const top = handle.y < 0 ? point.y : origin.y;
    const bottom = handle.y > 0 ? point.y : origin.y + origin.h;
    return spanning({ x: left, y: top }, { x: right, y: bottom });
  }

  /** The same-sized area moved back inside the frame. */
  private keptInside(area: Rect): Rect {
    const frame = this.frame;
    const w = Math.min(area.w, frame.w);
    const h = Math.min(area.h, frame.h);
    return {
      x: clamp(area.x, frame.x, frame.x + frame.w - w),
      y: clamp(area.y, frame.y, frame.y + frame.h - h),
      w, h,
    };
  }

  /** A whole-pixel edge position inside the frame. */
  private snap(point: Point): Point {
    return this.insideFrame({ x: Math.round(point.x), y: Math.round(point.y) });
  }

  private insideFrame(point: Point): Point {
    const frame = this.frame;
    return { x: clamp(point.x, frame.x, frame.x + frame.w), y: clamp(point.y, frame.y, frame.y + frame.h) };
  }

  private handleAt(point: Point): Handle | null {
    return this.handles().find(({ rect }) => contains(rect, point))?.handle ?? null;
  }

  /** The area under the point: the selected one first, then the most recently added. */
  private areaAt(point: Point): number | null {
    const areas = this.roomAreas;
    if (this.selected !== null && areas[this.selected] && contains(areas[this.selected], point)) return this.selected;
    for (let index = areas.length - 1; index >= 0; index--) if (contains(areas[index], point)) return index;
    return null;
  }
}
