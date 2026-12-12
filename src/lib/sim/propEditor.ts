// Debug-only tool for placing props and items, then saving them into room.json. Its collision mode
// (propCollisionEditor.ts) draws the floor each prop type blocks, saved in props/collisions.json.

import { drawItemSprite, drawPropSprite, PropPicker, type Assets } from './render.ts';
import { Prop, mirrorPropSide, propBounds, type PlacedProp, type PropLayer } from './prop.ts';
import { Item, type PlacedItem } from './item.ts';
import type { Door, Point, Room } from './room.ts';
import type { Rect } from './navMap.ts';
import { itemFrame, propFrame, propSheetFeatures, propTypeOf, type PropSide } from './sprites.ts';
import { passagePartBounds, type PassageDoor, type PassagePart } from './door.ts';
import { EditorSelection, editorBounds, rectsOverlap, type EditorObject } from './propEditorSelection.ts';
import { EditorClipboard } from './propEditorClipboard.ts';
import { PropCollisionEditor } from './propCollisionEditor.ts';

/** A passage door or its panel. Their damage is live only; room.json can't start them broken. */
export interface DoorSelection {
  door: Door;
  part: PassagePart;
  state: PassageDoor;
}

type Outlined = Rect & { type: string };

export const ROOM_LAYOUT_SAVE_PATH = '/__axion/room-layout';

export interface EditorLayoutSnapshot {
  room: Room;
  props: Prop[];
  items: Map<Item, Item>;
  layout: {
    props: ReturnType<typeof authoredProp>[];
    items: ReturnType<typeof authoredItem>[];
  };
}

/** What the pointer is doing between pointerDown and pointerUp. */
type Gesture =
  | {
    kind: 'move';
    /** Where the pointer went down; objects move by the distance from here. */
    anchor: Point;
    origins: Map<EditorObject, Point>;
    moved: boolean;
    /** A plain click on part of a group selects just that object, unless it is dragged. */
    collapseTo: EditorObject | null;
  }
  | {
    kind: 'marquee';
    start: Point;
    end: Point;
    /** Selection kept from before a Shift-drag; empty for a plain drag. */
    base: EditorObject[];
    dragging: boolean;
  };

export interface PointerModifiers {
  /** Shift: toggle clicked objects and add marquee hits to the current selection. */
  additive?: boolean;
}

/** Room pixels the pointer must travel before a press on empty floor becomes a marquee. */
const MARQUEE_THRESHOLD = 2;

const COLORS = {
  floor: 'rgba(5, 255, 0, 0.12)',
  blocked: 'rgba(255, 60, 60, 0.4)',
  seat: '#7ef5ff',
  outline: 'rgba(255, 255, 255, 0.45)',
  selected: '#f5d970',
  ghost: '#33ff99',
  marquee: 'rgba(245, 217, 112, 0.12)',
  interaction: '#7ef5ff',
  unavailable: '#ff6060',
  collision: 'rgba(255, 60, 60, 0.35)',
  collisionEdge: '#ff8a8a',
  frame: 'rgba(255, 255, 255, 0.7)',
  handle: '#ffffff',
  handleEdge: 'rgba(5, 8, 13, 0.9)',
};

/** Prop shortcuts that stay available in collision mode; the rest edit the collision instead. */
const COLLISION_MODE_PROP_KEYS = new Set(['f', 'b', 'o']);

/** Fresh copies in their starting state. */
const clone = (props: PlacedProp[]) => props.map((prop) => new Prop(prop));

function authoredItem({ type, x, y, flip }: PlacedItem) {
  return { type, x, y, ...(flip ? { flip: true } : {}) };
}

function authoredProp(prop: PlacedProp) {
  return {
    ...authoredItem(prop),
    ...(prop.layer === 'foreground' ? { layer: prop.layer } : {}),
    ...(prop.interactionSide ? { interactionSide: prop.interactionSide } : {}),
    ...(prop.start?.on === false ? { on: false } : {}),
    ...(prop.start?.broken ? { broken: true } : {}),
  };
}

/** One layout entry per line, for copying into room.json. */
function layoutSnippet(key: 'props' | 'items', entries: readonly object[]): string {
  if (!entries.length) return `"${key}": []`;
  const lines = entries.map((entry) => `  { ${Object.entries(entry)
    .map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`).join(', ')} }`);
  return `"${key}": [\n${lines.join(',\n')}\n]`;
}

export function propsSnippet(props: PlacedProp[]): string {
  return layoutSnippet('props', props.map(authoredProp));
}

export function itemsSnippet(items: PlacedItem[]): string {
  return layoutSnippet('items', items.map(authoredItem));
}

export class PropEditor {
  active = false;
  room: Room;
  readonly selection = new EditorSelection();
  readonly clipboard = new EditorClipboard();
  selectedDoor: DoorSelection | null = null;
  /** Prop type or item:<type> waiting to be placed with the next click. */
  placing: string | null = null;
  placingSide?: PropSide;
  placingLayer: PropLayer = 'scene';
  cursor: Point | null = null;
  private gesture: Gesture | null = null;
  private readonly picker: PropPicker;
  /** Original room layouts, for change detection and reset. */
  private readonly original = new Map<Room, Prop[]>();
  private readonly originalItems = new Map<Room, Map<Item, Item>>();
  private readonly authoredItems = new Map<Room, Map<Item, PlacedItem>>();
  private readonly assets: Assets;
  private readonly onChange: () => void;
  private readonly doorState: (door: Door) => PassageDoor | undefined;
  /** Every room whose navigation depends on shared collisions, including ones not on screen. */
  private readonly rooms: () => Iterable<Room>;
  private collisionMode: PropCollisionEditor | null = null;

  constructor(
    assets: Assets, room: Room, onChange: () => void,
    doorState: (door: Door) => PassageDoor | undefined = () => undefined,
    rooms: () => Iterable<Room> = () => [this.room],
  ) {
    this.assets = assets;
    this.picker = new PropPicker(assets);
    this.onChange = onChange;
    this.doorState = doorState;
    this.rooms = rooms;
    this.room = room;
    this.setRoom(room);
  }

  /**
   * Collision mode for the selected prop, if on. It ends by itself once that prop is no longer the
   * only one selected (deselected, deleted, another room shown, a new prop being placed).
   */
  get collision(): PropCollisionEditor | null {
    const mode = this.collisionMode;
    if (mode && (this.selected !== mode.prop || !this.room.props.includes(mode.prop))) this.collisionMode = null;
    return this.collisionMode;
  }

  /** Turns collision mode on for the selected prop, or off. Returns whether it is now on. */
  toggleCollision(): boolean {
    if (this.collision) {
      this.collision.cancelGesture();
      this.collisionMode = null;
    } else if (this.selected instanceof Prop) {
      const type = this.selected.type;
      this.collisionMode = new PropCollisionEditor(this.selected, () => {
        this.rebuildLayouts(type);
        this.onChange();
      }, this.onChange);
    }
    this.onChange();
    return !!this.collision;
  }

  /** CSS cursor for the feed while the editor is open. */
  cursorAt(point: Point): string {
    return this.collision?.cursorAt(point) ?? '';
  }

  /** The selected object when exactly one is selected; single-object controls act on it. */
  get selected(): EditorObject | null {
    return this.selection.single;
  }

  set selected(object: EditorObject | null) {
    this.selection.set(object ? [object] : []);
  }

  setRoom(room: Room) {
    if (!this.original.has(room)) this.original.set(room, clone(room.props));
    if (!this.originalItems.has(room)) {
      const originalItems = new Map([...room.authoredItems].map((item) => [item, new Item(item.toData())]));
      this.originalItems.set(room, originalItems);
      this.authoredItems.set(room, new Map([...originalItems.keys()].map((item) => [item, item.toData()])));
    }
    this.room = room;
    this.deselect();
    this.onChange();
  }

  isEdited(room = this.room) {
    const original = this.original.get(room);
    const items = this.originalItems.get(room);
    const authoredItems = this.authoredItems.get(room);
    return !!original && (JSON.stringify(original.map(authoredProp)) !== JSON.stringify(room.props.map(authoredProp)) ||
      JSON.stringify([...(items?.values() ?? [])].map(authoredItem)) !==
        JSON.stringify([...(authoredItems?.values() ?? [])].map(authoredItem)));
  }

  snippet() {
    const authoredItems = this.authoredItems.get(this.room);
    return `${propsSnippet(this.room.props)},\n${itemsSnippet([...(authoredItems?.values() ?? [])])}`;
  }

  /** Capture the authored layout, not runtime pickups or drops, before an asynchronous save. */
  snapshot(): EditorLayoutSnapshot {
    const props = clone(this.room.props);
    const items = new Map([...(this.authoredItems.get(this.room) ?? [])].map(([item, data]) => [item, new Item(data)]));
    return {
      room: this.room,
      props,
      items,
      layout: { props: props.map(authoredProp), items: [...items.values()].map(authoredItem) },
    };
  }

  /** Reset and change detection now use exactly the layout that reached disk. */
  markSaved(snapshot: EditorLayoutSnapshot) {
    this.original.set(snapshot.room, snapshot.props);
    this.originalItems.set(snapshot.room, snapshot.items);
    this.onChange();
  }

  /** Puts the room back the way room.json has it. */
  reset() {
    const original = this.original.get(this.room);
    if (!original) return;
    this.room.setProps(clone(original));
    const originalItems = this.originalItems.get(this.room) ?? new Map();
    const authoredItems = this.authoredItems.get(this.room) ?? new Map();
    const currentItems = this.room.items;
    const runtimeItems = currentItems.filter((item) => !authoredItems.has(item));
    const originalOnFloor: Item[] = [];
    const restoredItems: Item[] = [];
    const restoredAuthoredItems = new Map<Item, PlacedItem>();
    for (const [item, originalItem] of originalItems) {
      const data = originalItem.toData();
      if (authoredItems.has(item)) {
        Object.assign(item, { x: data.x, y: data.y, flip: data.flip });
        if (currentItems.includes(item)) originalOnFloor.push(item);
        restoredAuthoredItems.set(item, data);
      } else {
        const restored = new Item(data);
        restoredItems.push(restored);
        restoredAuthoredItems.set(restored, data);
      }
    }
    this.room.items = [...runtimeItems, ...originalOnFloor, ...restoredItems];
    this.room.authoredItems.clear();
    for (const item of restoredAuthoredItems.keys()) this.room.authoredItems.add(item);
    this.authoredItems.set(this.room, restoredAuthoredItems);
    this.deselect();
    this.onChange();
  }

  /** Starts placing a new prop: it follows the cursor until the next click. */
  add(type: string) {
    this.placing = this.placing === type ? null : type;
    this.placingSide = undefined;
    this.placingLayer = 'scene';
    this.selection.clear();
    this.selectedDoor = null;
    this.onChange();
  }

  /** Mirrors every selected object in place. */
  flip() {
    if (this.selection.isEmpty) return;
    for (const object of this.selection) object.flip = !object.flip;
    this.commit();
  }

  setLayer(layer: PropLayer) {
    if (this.placing && !this.placing.startsWith('item:')) {
      this.placingLayer = layer;
    } else {
      for (const prop of this.selection.props) prop.layer = layer;
    }
    this.onChange();
  }

  /** Sets the screen-facing side for the selected or as-yet-unplaced prop. */
  setInteractionSide(side?: PropSide) {
    if (this.placing && !this.placing.startsWith('item:') && !propTypeOf(this.placing).seats?.length) {
      this.placingSide = side;
      this.onChange();
    } else if (this.selected instanceof Prop && !this.selected.kind.seats?.length) {
      this.selected.interactionSide = side && this.selected.flip ? mirrorPropSide(side) : side;
      this.commit();
    }
  }

  /**
   * Whether the selected props start broken, or breaks/repairs the selected door part right away.
   * A mixed selection is made all broken first, like a tri-state checkbox.
   */
  toggleBroken() {
    if (this.selectedDoor) {
      const { state, part } = this.selectedDoor;
      state.setBroken(part, !state.isBroken(part));
      this.onChange();
      return;
    }
    const props = this.selection.props.filter((prop) => prop.breakable);
    if (!props.length) return;
    const broken = !props.every((prop) => prop.start?.broken);
    for (const prop of props) prop.setStart({ broken });
    this.commit();
  }

  /** Whether the selected switchable props start switched off; a mixed selection is switched off first. */
  toggleOff() {
    const props = this.selection.props.filter((prop) => prop.switchable);
    if (!props.length) return;
    const on = props.every((prop) => prop.start?.on === false);
    for (const prop of props) prop.setStart({ on });
    this.commit();
  }

  remove() {
    if (this.selection.isEmpty) return;
    const { props, items } = this.selection;
    this.selection.clear();
    if (items.length) {
      this.room.items = this.room.items.filter((item) => !items.includes(item));
      for (const item of items) {
        this.authoredItems.get(this.room)?.delete(item);
        this.room.authoredItems.delete(item);
      }
    }
    if (props.length) this.room.setProps(this.room.props.filter((prop) => !props.includes(prop)));
    this.onChange();
  }

  nudge(dx: number, dy: number) {
    if (this.selection.isEmpty) return;
    for (const object of this.selection) {
      object.x += dx;
      object.y += dy;
    }
    this.commit();
  }

  /** Copies the selection to the editor clipboard; returns whether anything was copied. */
  copy(): boolean {
    if (this.selection.isEmpty) return false;
    this.clipboard.copy(this.selection);
    this.onChange();
    return true;
  }

  /** Pastes the clipboard onto the cursor (or beside the originals) and selects the copies. */
  paste(): boolean {
    const pasted = this.clipboard.paste(this.cursor);
    if (!pasted.length) return false;
    this.deselect();
    for (const object of pasted) this.insert(object);
    this.selection.set(pasted);
    this.commit();
    return true;
  }

  selectAll() {
    this.deselect();
    this.selection.set([...this.room.props, ...this.room.items]);
    this.onChange();
  }

  pointerDown(point: Point, time = 0, { additive = false }: PointerModifiers = {}) {
    if (this.placing) {
      // Same whole-pixel position as the preview that followed the cursor.
      const data = this.ghost(this.placing, { x: Math.floor(point.x), y: Math.floor(point.y) });
      const object = this.placing.startsWith('item:') ? new Item(data) : new Prop(data);
      this.deselect();
      this.insert(object);
      this.selection.set([object]);
      this.commit();
      return;
    }
    const collision = this.collision;
    if (collision) {
      collision.pointerDown(point);
      return;
    }
    const hit = this.picker.atLayout(this.room, point, time);
    if (hit) {
      this.selectedDoor = null;
      let collapseTo: EditorObject | null = null;
      if (additive) {
        if (!this.selection.toggle(hit)) {
          this.onChange();
          return;
        }
      } else if (this.selection.has(hit) && this.selection.size > 1) {
        collapseTo = hit;
      } else {
        this.selection.set([hit]);
      }
      const origins = new Map([...this.selection].map((object) => [object, { x: object.x, y: object.y }]));
      this.gesture = { kind: 'move', anchor: point, origins, moved: false, collapseTo };
      this.onChange();
      return;
    }
    // Empty floor: a click picks the door under it (drawn behind every prop), a drag draws a marquee.
    const base = additive ? [...this.selection] : [];
    if (!additive) {
      this.selection.clear();
      this.selectedDoor = this.doorAt(point);
    }
    this.gesture = { kind: 'marquee', start: point, end: point, base, dragging: false };
    this.onChange();
  }

  pointerMove(point: Point) {
    this.cursor = { x: Math.floor(point.x), y: Math.floor(point.y) };
    const { gesture } = this;
    if (this.collision) this.collision.pointerMove(point);
    else if (gesture?.kind === 'move') this.moveSelection(gesture, point);
    else if (gesture?.kind === 'marquee') this.dragMarquee(gesture, point);
  }

  pointerUp() {
    const { gesture } = this;
    this.gesture = null;
    this.collision?.pointerUp();
    if (gesture?.kind === 'move') {
      // Seats and blocked floor are only worked out again once the props are dropped.
      if (gesture.moved) this.commit();
      else if (gesture.collapseTo) {
        this.selection.set([gesture.collapseTo]);
        this.onChange();
      }
    } else if (gesture?.kind === 'marquee' && gesture.dragging) {
      this.onChange();
    }
  }

  pointerLeave() {
    this.cursor = null;
  }

  /** The marquee being dragged, in room pixels. */
  get marquee(): Rect | null {
    const { gesture } = this;
    if (gesture?.kind !== 'marquee' || !gesture.dragging) return null;
    const { start, end } = gesture;
    return {
      x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y),
    };
  }

  /** Handles editor shortcuts. Returns true if the key was used. */
  key(event: KeyboardEvent): boolean {
    const collision = this.collision;
    if (collision) {
      if (collision.key(event)) return true;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (event.key === 'Escape' || (plain && event.key.toLowerCase() === 'c')) {
        this.toggleCollision();
        return true;
      }
      if (!plain || !COLLISION_MODE_PROP_KEYS.has(event.key.toLowerCase())) return false;
    }
    // Cmd on macOS, Ctrl elsewhere; other browser shortcuts (Cmd+F, Ctrl+R…) pass through.
    if (event.metaKey || event.ctrlKey) {
      switch (event.key.toLowerCase()) {
        case 'c': return this.copy();
        case 'v': return this.paste();
        case 'a': this.selectAll(); return true;
        default: return false;
      }
    }
    const step = event.shiftKey ? 10 : 1;
    const selected = !this.selection.isEmpty;
    switch (event.key) {
      case 'ArrowLeft': this.nudge(-step, 0); return selected;
      case 'ArrowRight': this.nudge(step, 0); return selected;
      case 'ArrowUp': this.nudge(0, -step); return selected;
      case 'ArrowDown': this.nudge(0, step); return selected;
      case 'f': case 'F': this.flip(); return selected;
      case 'b': case 'B': this.toggleBroken(); return selected || !!this.selectedDoor;
      case 'o': case 'O': this.toggleOff(); return selected;
      case 'c': case 'C': return this.toggleCollision();
      case 'Delete': case 'Backspace': this.remove(); return true;
      case 'Escape':
        if (this.gesture) this.cancelGesture();
        else this.deselect();
        this.onChange();
        return true;
      default: return false;
    }
  }

  /** Clears the selection, any pending placement and any gesture in progress. */
  private deselect() {
    this.selection.clear();
    this.selectedDoor = null;
    this.placing = null;
    this.placingSide = undefined;
    this.placingLayer = 'scene';
    this.gesture = null;
  }

  /** Adds a new object to the room's authored layout; call commit() afterwards. */
  private insert(object: EditorObject) {
    if (object instanceof Item) {
      this.room.items.push(object);
      this.authoredItems.get(this.room)?.set(object, object.toData());
      this.room.authoredItems.add(object);
    } else {
      this.room.props = [...this.room.props, object];
    }
  }

  private moveSelection(gesture: Extract<Gesture, { kind: 'move' }>, point: Point) {
    const dx = Math.round(point.x - gesture.anchor.x);
    const dy = Math.round(point.y - gesture.anchor.y);
    let changed = false;
    for (const [object, origin] of gesture.origins) {
      if (object.x === origin.x + dx && object.y === origin.y + dy) continue;
      object.x = origin.x + dx;
      object.y = origin.y + dy;
      changed = true;
    }
    if (!changed) return;
    gesture.moved = true;
    this.onChange();
  }

  private dragMarquee(gesture: Extract<Gesture, { kind: 'marquee' }>, point: Point) {
    gesture.end = point;
    if (!gesture.dragging &&
      Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < MARQUEE_THRESHOLD) return;
    gesture.dragging = true;
    this.selectedDoor = null;
    const area = this.marquee!;
    const hits = [...this.room.props, ...this.room.items].filter((object) => rectsOverlap(editorBounds(object), area));
    this.selection.set(gesture.base);
    this.selection.add(hits);
    this.onChange();
  }

  /** Esc mid-gesture: dragged objects go back where they were, a marquee restores the old selection. */
  private cancelGesture() {
    const { gesture } = this;
    this.gesture = null;
    if (gesture?.kind === 'move') {
      for (const [object, origin] of gesture.origins) Object.assign(object, origin);
    } else if (gesture?.kind === 'marquee') {
      this.selection.set(gesture.base);
    }
  }

  /** Items don't affect navigation, so only prop edits rebuild the room layout (which resets plans). */
  private commit() {
    for (const item of this.selection.items) this.authoredItems.get(this.room)?.set(item, item.toData());
    if (this.selection.props.length) this.room.setProps(this.room.props);
    this.onChange();
  }

  /** A collision is shared by its whole type, so every room with one of those props re-plans its floor. */
  private rebuildLayouts(type: string) {
    for (const room of new Set([this.room, ...this.rooms()])) {
      if (room.props.some((prop) => prop.type === type)) room.setProps(room.props);
    }
  }

  /** A new prop of `type` centred on the cursor, standing on it. */
  private ghost(type: string, at: Point): PlacedProp | PlacedItem {
    if (type.startsWith('item:')) {
      const image = this.assets[type];
      if (!image) throw new Error(`Missing item asset "${type}".`);
      const frame = itemFrame(type.slice(5), image);
      return {
        type: type.slice(5), asset: type, w: frame.w, h: frame.h, flip: false,
        x: Math.round(at.x - frame.w / 2), y: Math.round(at.y - frame.h),
      };
    }
    const { asset } = propTypeOf(type);
    const image = this.assets[asset];
    if (!image) throw new Error(`Missing prop asset "${asset}".`);
    const frame = propFrame(asset, image);
    const features = propSheetFeatures(type, image);
    const bounds = features.artBounds ?? { x: 0, y: 0, w: frame.w, h: frame.h };
    return {
      type, asset, flip: false, w: frame.w, h: frame.h,
      x: Math.round(at.x - bounds.x - bounds.w / 2), y: Math.round(at.y - bounds.y - bounds.h),
      ...(this.placingSide ? { interactionSide: this.placingSide } : {}),
      ...(this.placingLayer === 'foreground' ? { layer: this.placingLayer } : {}),
      ...features,
    };
  }

  /** Every passage door and panel in the room, with their room-pixel boxes. */
  doorParts(): (DoorSelection & { bounds: Rect })[] {
    return this.room.doors.flatMap((door) => {
      const state = door.appearance && this.doorState(door);
      if (!door.appearance || !state) return [];
      const bounds = passagePartBounds(door.side, door.appearance, state.open);
      return (['panel', 'door'] as const)
        .filter((part) => bounds[part].w > 0)
        .map((part) => ({ door, part, state, bounds: bounds[part] }));
    });
  }

  /** The door or panel under the point; panels win where they overlap their door. */
  doorAt(point: Point): DoorSelection | null {
    const hit = this.doorParts().find(({ bounds: b }) =>
      point.x >= b.x && point.x < b.x + b.w && point.y >= b.y && point.y < b.y + b.h);
    return hit ? { door: hit.door, part: hit.part, state: hit.state } : null;
  }

  /** The frontmost prop under the point, preferring its visible pixels over its box. */
  propAt(point: Point, time = 0): Prop | null {
    return this.picker.at(this.room, point, time);
  }

  /** Floor, blocked areas, seats and prop outlines, drawn over the room in room pixels. */
  draw(ctx: CanvasRenderingContext2D, scale: number, time = 0) {
    const { room } = this;
    const line = 1 / scale;
    ctx.save();

    ctx.fillStyle = COLORS.floor;
    room.floorSpans.forEach((spans, y) => {
      for (let i = 0; i < spans.length; i += 2) ctx.fillRect(spans[i], y, spans[i + 1] - spans[i], 1);
    });
    ctx.fillStyle = COLORS.blocked;
    for (const prop of room.props) {
      for (const rect of prop.blockedAreas) ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    ctx.fillStyle = COLORS.seat;
    for (const prop of room.props) {
      for (const seat of prop.seats) ctx.fillRect(seat.x - 1, seat.y - 1, 3, 3);
    }

    ctx.lineWidth = line;
    ctx.setLineDash([3 * line, 2 * line]);
    ctx.strokeStyle = COLORS.outline;
    for (const prop of [...room.props, ...room.items]) {
      const bounds = editorBounds(prop);
      if (!this.selection.has(prop)) ctx.strokeRect(bounds.x + line / 2, bounds.y + line / 2, bounds.w - line, bounds.h - line);
    }
    let door: Outlined | null = null;
    for (const { door: passage, part, bounds } of this.doorParts()) {
      if (passage === this.selectedDoor?.door && part === this.selectedDoor.part) {
        door = { ...bounds, type: `${passage.id} ${part}` };
      } else {
        ctx.strokeRect(bounds.x + line / 2, bounds.y + line / 2, bounds.w - line, bounds.h - line);
      }
    }
    ctx.setLineDash([]);

    const { selected } = this;
    const collision = this.collision;
    if (collision) {
      this.drawCollision(ctx, collision, scale);
    } else if (selected) {
      const { type, x, y } = selected;
      this.outline(ctx, { ...editorBounds(selected), type }, COLORS.selected, scale, `${type} ${x}, ${y}`);
      if (selected instanceof Prop) this.drawInteractions(ctx, selected, scale);
    } else if (this.selection.size > 1) {
      this.drawGroup(ctx, scale);
    }
    if (door) this.outline(ctx, door, COLORS.selected, scale, door.type);

    const marquee = this.marquee;
    if (marquee) {
      ctx.fillStyle = COLORS.marquee;
      ctx.fillRect(marquee.x, marquee.y, marquee.w, marquee.h);
      ctx.strokeStyle = COLORS.selected;
      ctx.lineWidth = line;
      ctx.setLineDash([3 * line, 2 * line]);
      ctx.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h);
      ctx.setLineDash([]);
    }

    const ghost = this.placing && this.cursor ? this.ghost(this.placing, this.cursor) : null;
    if (ghost) {
      ctx.globalAlpha = 0.65;
      if (ghost.asset.startsWith('item:')) drawItemSprite(ctx, this.assets[ghost.asset], ghost);
      else drawPropSprite(ctx, this.assets[ghost.asset], ghost.asset, ghost.x, ghost.y, ghost.flip, time, undefined, this.assets['missing-texture']);
      ctx.globalAlpha = 1;
      const bounds = ghost.asset.startsWith('item:') ? ghost : propBounds(ghost);
      this.outline(ctx, { ...bounds, type: ghost.type }, COLORS.ghost, scale, `${ghost.type} ${ghost.x}, ${ghost.y}`);
      if (!ghost.asset.startsWith('item:')) {
        const prop = new Prop(ghost);
        ctx.fillStyle = COLORS.blocked;
        for (const blocked of prop.blockedAreas) ctx.fillRect(blocked.x, blocked.y, blocked.w, blocked.h);
        this.drawInteractions(ctx, prop, scale);
      }
    }
    ctx.restore();
  }

  /** Each selected object outlined, plus one labelled box around the whole group. */
  private drawGroup(ctx: CanvasRenderingContext2D, scale: number) {
    const line = 1 / scale;
    ctx.strokeStyle = COLORS.selected;
    ctx.lineWidth = line;
    for (const object of this.selection) {
      const { x, y, w, h } = editorBounds(object);
      ctx.strokeRect(x - line / 2, y - line / 2, w + line, h + line);
    }
    const bounds = this.selection.bounds;
    if (!bounds) return;
    const padding = 3 * line;
    const box = { x: bounds.x - padding, y: bounds.y - padding, w: bounds.w + 2 * padding, h: bounds.h + 2 * padding };
    ctx.setLineDash([4 * line, 3 * line]);
    this.outline(ctx, { ...box, type: 'group' }, COLORS.selected, scale,
      `${this.selection.size} selected ${Math.round(bounds.x)}, ${Math.round(bounds.y)}`);
    ctx.setLineDash([]);
  }

  /**
   * Collision mode: the frame areas must stay inside, every area of the shared collision, and the
   * selected area's handles and saved (frame-relative) size. Seat and Use markers stay visible so
   * blocking a prop's own standing point shows up straight away.
   */
  private drawCollision(ctx: CanvasRenderingContext2D, collision: PropCollisionEditor, scale: number) {
    collision.viewScale = scale;
    const line = 1 / scale;
    const { frame, roomAreas, selected } = collision;
    const count = roomAreas.length;
    this.outline(ctx, { ...frame, type: collision.type }, COLORS.collisionEdge, scale,
      `Collision: ${collision.type} · ${count ? `${count} area${count === 1 ? '' : 's'}` : 'drag to draw'}`);
    ctx.lineWidth = line;
    ctx.setLineDash([2 * line, 2 * line]);
    ctx.strokeStyle = COLORS.frame;
    ctx.strokeRect(frame.x, frame.y, frame.w, frame.h);
    ctx.setLineDash([]);
    roomAreas.forEach((area, index) => {
      if (index === selected) return;
      ctx.fillStyle = COLORS.collision;
      ctx.fillRect(area.x, area.y, area.w, area.h);
      ctx.strokeStyle = COLORS.collisionEdge;
      ctx.strokeRect(area.x + line / 2, area.y + line / 2, area.w - line, area.h - line);
    });
    const labels: Rect[] = [];
    const area = selected === null ? null : roomAreas[selected];
    const saved = collision.selectedArea;
    if (area && saved && selected !== null) {
      ctx.fillStyle = COLORS.collision;
      ctx.fillRect(area.x, area.y, area.w, area.h);
      ctx.strokeStyle = COLORS.selected;
      ctx.strokeRect(area.x + line / 2, area.y + line / 2, area.w - line, area.h - line);
      for (const { rect } of collision.handles()) {
        ctx.fillStyle = COLORS.handle;
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
        ctx.strokeStyle = COLORS.handleEdge;
        ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      }
      this.drawInteractionLabel(ctx, { x: area.x, y: area.y + area.h + 18 * line },
        `#${selected + 1} ${saved.w}×${saved.h} at ${saved.x}, ${saved.y}`, COLORS.selected, scale, labels);
    }
    this.drawInteractions(ctx, collision.prop, scale, { collision: false, labels });
  }

  private drawInteractions(ctx: CanvasRenderingContext2D, prop: Prop, scale: number,
    { collision = true, labels = [] }: { collision?: boolean; labels?: Rect[] } = {}) {
    const blocked = collision ? prop.blockedAreas : [];
    ctx.strokeStyle = COLORS.unavailable;
    ctx.lineWidth = 1 / scale;
    for (const rect of blocked) ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    const lowest = blocked.reduce<Rect | null>((low, rect) => !low || rect.y + rect.h > low.y + low.h ? rect : low, null);
    if (lowest) {
      this.drawInteractionLabel(ctx, { x: lowest.x, y: lowest.y + lowest.h + 14 / scale }, 'Collision', COLORS.unavailable, scale, labels);
    }
    const seats = prop.seats;
    if (seats.length) {
      for (const seat of seats) this.drawInteractionMarker(ctx, seat, `Sit: ${seat.facing}`, COLORS.seat, scale, labels);
    } else {
      const stand = prop.standPoint(this.room);
      this.drawInteractionMarker(ctx, stand ?? prop.interactionPoint,
        stand ? `Use: ${prop.side}` : `No floor: ${prop.side}`,
        stand ? COLORS.interaction : COLORS.unavailable, scale, labels);
    }
  }

  private drawInteractionMarker(ctx: CanvasRenderingContext2D, point: Point, label: string, color: string, scale: number, labels: Rect[]) {
    const line = 1 / scale;
    const x = Math.max(2 * line, Math.min(this.room.width - 2 * line, point.x));
    const y = Math.max(2 * line, Math.min(this.room.height - 2 * line, point.y));
    ctx.fillStyle = color;
    ctx.fillRect(x - 2 * line, y - 2 * line, 4 * line, 4 * line);
    this.drawInteractionLabel(ctx, { x: x + 4 * line, y }, label, color, scale, labels);
  }

  private drawInteractionLabel(ctx: CanvasRenderingContext2D, point: Point, label: string, color: string, scale: number, labels: Rect[]) {
    const line = 1 / scale;
    ctx.font = `${10 * line}px ui-monospace, monospace`;
    const width = ctx.measureText(label).width + 4 * line;
    const labelX = Math.max(0, Math.min(this.room.width - width, point.x));
    const preferredY = Math.max(0, Math.min(this.room.height - 12 * line, point.y - 12 * line));
    let labelY = preferredY;
    const overlaps = (y: number) => labels.some((rect) =>
      labelX < rect.x + rect.w && labelX + width > rect.x &&
      y < rect.y + rect.h && y + 12 * line > rect.y);
    for (let row = 1; overlaps(labelY) && row <= labels.length; row++) {
      const above = preferredY - row * 14 * line;
      const below = preferredY + row * 14 * line;
      if (above >= 0 && !overlaps(above)) labelY = above;
      else if (below + 12 * line <= this.room.height && !overlaps(below)) labelY = below;
    }
    labels.push({ x: labelX, y: labelY, w: width, h: 12 * line });
    ctx.fillStyle = 'rgba(5, 8, 13, 0.85)';
    ctx.fillRect(labelX, labelY, width, 12 * line);
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, labelX + 2 * line, labelY + 6 * line);
  }

  private outline(ctx: CanvasRenderingContext2D, prop: Outlined, color: string, scale: number, label = `${prop.type} ${prop.x}, ${prop.y}`) {
    const line = 1 / scale;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 * line;
    ctx.strokeRect(prop.x - line, prop.y - line, prop.w + 2 * line, prop.h + 2 * line);

    // Label just above the prop, at a fixed on-screen size.
    ctx.font = `${11 * line}px ui-monospace, monospace`;
    const width = ctx.measureText(label).width + 6 * line;
    const height = 14 * line;
    const x = Math.min(Math.max(0, prop.x), this.room.width - width);
    const y = prop.y - height - 2 * line < 0 ? prop.y + prop.h + 2 * line : prop.y - height - 2 * line;
    ctx.fillStyle = 'rgba(5, 8, 13, 0.85)';
    ctx.fillRect(x, y, width, height);
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 3 * line, y + height / 2);
  }
}
