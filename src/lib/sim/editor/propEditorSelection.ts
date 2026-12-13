// Which props and items the debug editor is working on, and the geometry shared by its tools.

import { Prop } from '../props/prop.ts';
import { Item } from '../items/item.ts';
import type { Rect } from '../rooms/navMap.ts';

/** Anything the editor can place, select, move and copy. */
export type EditorObject = Prop | Item;

/** The visible box an editor object is picked, outlined and marquee-selected by. */
export const editorBounds = (object: EditorObject): Rect => object instanceof Prop ? object.bounds : object;

/** The smallest box around every rect, or null for none. */
export function unionBounds(rects: Iterable<Rect>): Rect | null {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }
  return left === Infinity ? null : { x: left, y: top, w: right - left, h: bottom - top };
}

export const rectsOverlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** The editor's selected objects, kept in the order they were selected. */
export class EditorSelection implements Iterable<EditorObject> {
  private readonly objects = new Set<EditorObject>();

  get size() {
    return this.objects.size;
  }

  get isEmpty() {
    return this.objects.size === 0;
  }

  /** The selected object when exactly one is selected; single-object controls use this. */
  get single(): EditorObject | null {
    return this.objects.size === 1 ? this.objects.values().next().value ?? null : null;
  }

  get props(): Prop[] {
    return [...this.objects].filter((object) => object instanceof Prop);
  }

  get items(): Item[] {
    return [...this.objects].filter((object) => object instanceof Item);
  }

  get bounds(): Rect | null {
    return unionBounds([...this.objects].map(editorBounds));
  }

  has(object: EditorObject) {
    return this.objects.has(object);
  }

  /** Replaces the selection. */
  set(objects: Iterable<EditorObject>) {
    this.objects.clear();
    this.add(objects);
  }

  add(objects: Iterable<EditorObject>) {
    for (const object of objects) this.objects.add(object);
  }

  /** Adds or removes one object; returns whether it is now selected. */
  toggle(object: EditorObject): boolean {
    if (this.objects.delete(object)) return false;
    this.objects.add(object);
    return true;
  }

  clear() {
    this.objects.clear();
  }

  [Symbol.iterator]() {
    return this.objects.values();
  }
}
