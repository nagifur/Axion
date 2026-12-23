// Copy and paste for the debug editor: snapshots of props and items, pasted as fresh objects.

import { Prop, type PlacedProp } from '../props/prop.ts';
import { propBounds } from '../props/propGeometry.ts';
import { Item, type PlacedItem } from '../items/item.ts';
import type { Point } from '../rooms/room.ts';
import { unionBounds, type EditorObject } from './propEditorSelection.ts';

/** How far each paste without a cursor shifts from the copied objects, in room pixels. */
export const PASTE_OFFSET = 10;

type Snapshot = { kind: 'prop'; data: PlacedProp } | { kind: 'item'; data: PlacedItem };

const snapshotBounds = ({ kind, data }: Snapshot) => kind === 'prop' ? propBounds(data) : data;

/**
 * Holds what was copied as plain placement data, so later edits to (or deletion of) the
 * originals don't change what gets pasted. Lives on the editor, so it survives camera switches.
 */
export class EditorClipboard {
  private snapshots: Snapshot[] = [];
  /** Pastes without a cursor since the last copy; each one steps further from the originals. */
  private cascade = 0;

  get isEmpty() {
    return this.snapshots.length === 0;
  }

  get size() {
    return this.snapshots.length;
  }

  /** Replaces the clipboard with the objects' current placement and starting state. */
  copy(objects: Iterable<EditorObject>) {
    this.snapshots = [...objects].map((object): Snapshot => object instanceof Prop
      ? { kind: 'prop', data: object.toData() }
      : { kind: 'item', data: object.toData() });
    this.cascade = 0;
  }

  /**
   * New objects with the copied layout. With a point the group stands on it, like a newly
   * placed prop; otherwise each paste is offset a little further from the originals.
   */
  paste(at: Point | null): EditorObject[] {
    const bounds = unionBounds(this.snapshots.map(snapshotBounds));
    if (!bounds) return [];
    const step = at ? 0 : PASTE_OFFSET * ++this.cascade;
    const offset = at
      ? { x: Math.round(at.x - bounds.x - bounds.w / 2), y: Math.round(at.y - bounds.y - bounds.h) }
      : { x: step, y: step };
    return this.snapshots.map((snapshot) => {
      const position = { x: snapshot.data.x + offset.x, y: snapshot.data.y + offset.y };
      return snapshot.kind === 'prop'
        ? new Prop({ ...snapshot.data, ...position })
        : new Item({ ...snapshot.data, ...position });
    });
  }
}
