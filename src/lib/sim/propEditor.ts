// Debug-only tool for placing props and items, then copying them into room.json.

import { drawItemSprite, drawPropSprite, PropPicker, type Assets } from './render.ts';
import { Prop, mirrorPropSide, propBounds, type PlacedProp } from './prop.ts';
import { Item, type PlacedItem } from './item.ts';
import type { Door, Point, Room } from './room.ts';
import type { Rect } from './navMap.ts';
import { itemFrame, propFrame, propSheetFeatures, propTypeOf, type PropSide } from './sprites.ts';
import { passagePartBounds, type PassageDoor, type PassagePart } from './door.ts';

/** A passage door or its panel. Their damage is live only; room.json can't start them broken. */
export interface DoorSelection {
  door: Door;
  part: PassagePart;
  state: PassageDoor;
}

type Outlined = Rect & { type: string };

interface Drag {
  prop: Prop | Item;
  offset: Point;
  moved: boolean;
}

const COLORS = {
  floor: 'rgba(5, 255, 0, 0.12)',
  blocked: 'rgba(255, 60, 60, 0.4)',
  seat: '#7ef5ff',
  outline: 'rgba(255, 255, 255, 0.45)',
  selected: '#f5d970',
  ghost: '#33ff99',
  interaction: '#7ef5ff',
  unavailable: '#ff6060',
};

/** Fresh copies in their starting state. */
const clone = (props: PlacedProp[]) => props.map((prop) => new Prop(prop));

/** Same layout as the existing room.json files: one prop per line. */
export function propsSnippet(props: PlacedProp[]): string {
  if (!props.length) return '"props": []';
  const lines = props.map((prop) =>
    `  { "type": ${JSON.stringify(prop.type)}, "x": ${prop.x}, "y": ${prop.y}${prop.flip ? ', "flip": true' : ''}` +
    `${prop.interactionSide ? `, "interactionSide": ${JSON.stringify(prop.interactionSide)}` : ''}` +
    `${prop.start?.on === false ? ', "on": false' : ''}${prop.start?.broken ? ', "broken": true' : ''} }`);
  return `"props": [\n${lines.join(',\n')}\n]`;
}

export function itemsSnippet(items: PlacedItem[]): string {
  if (!items.length) return '"items": []';
  return `"items": [\n${items.map((item) =>
    `  { "type": ${JSON.stringify(item.type)}, "x": ${item.x}, "y": ${item.y}${item.flip ? ', "flip": true' : ''} }`).join(',\n')}\n]`;
}

export class PropEditor {
  active = false;
  room: Room;
  selected: Prop | Item | null = null;
  selectedDoor: DoorSelection | null = null;
  /** Prop type or item:<type> waiting to be placed with the next click. */
  placing: string | null = null;
  placingSide?: PropSide;
  cursor: Point | null = null;
  private drag: Drag | null = null;
  private readonly picker: PropPicker;
  /** Original room layouts, for change detection and reset. */
  private readonly original = new Map<Room, Prop[]>();
  private readonly originalItems = new Map<Room, Map<Item, Item>>();
  private readonly authoredItems = new Map<Room, Map<Item, PlacedItem>>();
  private readonly assets: Assets;
  private readonly onChange: () => void;
  private readonly doorState: (door: Door) => PassageDoor | undefined;

  constructor(assets: Assets, room: Room, onChange: () => void, doorState: (door: Door) => PassageDoor | undefined = () => undefined) {
    this.assets = assets;
    this.picker = new PropPicker(assets);
    this.onChange = onChange;
    this.doorState = doorState;
    this.room = room;
    this.setRoom(room);
  }

  setRoom(room: Room) {
    if (!this.original.has(room)) this.original.set(room, clone(room.props));
    if (!this.originalItems.has(room)) {
      const originalItems = new Map([...room.authoredItems].map((item) => [item, new Item(item.toData())]));
      this.originalItems.set(room, originalItems);
      this.authoredItems.set(room, new Map([...originalItems.keys()].map((item) => [item, item.toData()])));
    }
    this.room = room;
    this.selected = null;
    this.selectedDoor = null;
    this.placing = null;
    this.placingSide = undefined;
    this.drag = null;
    this.onChange();
  }

  isEdited(room = this.room) {
    const original = this.original.get(room);
    const items = this.originalItems.get(room);
    const authoredItems = this.authoredItems.get(room);
    return !!original && (propsSnippet(original) !== propsSnippet(room.props) ||
      itemsSnippet([...(items?.values() ?? [])]) !== itemsSnippet([...(authoredItems?.values() ?? [])]));
  }

  snippet() {
    const authoredItems = this.authoredItems.get(this.room);
    return `${propsSnippet(this.room.props)},\n${itemsSnippet([...(authoredItems?.values() ?? [])])}`;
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
    this.selected = null;
    this.selectedDoor = null;
    this.placing = null;
    this.placingSide = undefined;
    this.drag = null;
    this.onChange();
  }

  /** Starts placing a new prop: it follows the cursor until the next click. */
  add(type: string) {
    this.placing = this.placing === type ? null : type;
    this.placingSide = undefined;
    this.selected = null;
    this.selectedDoor = null;
    this.onChange();
  }

  flip() {
    if (!this.selected) return;
    this.selected.flip = !this.selected.flip;
    this.commit();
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

  /** Whether the selected prop starts broken, or breaks/repairs the selected door part right away. */
  toggleBroken() {
    if (this.selectedDoor) {
      const { state, part } = this.selectedDoor;
      state.setBroken(part, !state.isBroken(part));
      this.onChange();
      return;
    }
    if (!(this.selected instanceof Prop) || !this.selected.breakable) return;
    this.selected.setStart({ broken: !this.selected.start?.broken });
    this.commit();
  }

  /** Whether the selected prop starts switched off. */
  toggleOff() {
    if (!(this.selected instanceof Prop) || !this.selected.switchable) return;
    this.selected.setStart({ on: this.selected.start?.on === false });
    this.commit();
  }

  remove() {
    const removed = this.selected;
    if (!removed) return;
    this.selected = null;
    if (removed instanceof Item) {
      this.room.items = this.room.items.filter((item) => item !== removed);
      this.authoredItems.get(this.room)?.delete(removed);
      this.room.authoredItems.delete(removed);
      this.onChange();
      return;
    }
    this.room.props = this.room.props.filter((prop) => prop !== removed);
    this.commit();
  }

  nudge(dx: number, dy: number) {
    if (!this.selected) return;
    this.selected.x += dx;
    this.selected.y += dy;
    this.commit();
  }

  pointerDown(point: Point, time = 0) {
    if (this.placing) {
      // Same whole-pixel position as the preview that followed the cursor.
      const data = this.ghost(this.placing, { x: Math.floor(point.x), y: Math.floor(point.y) });
      const prop = this.placing.startsWith('item:') ? new Item(data) : new Prop(data);
      if (prop instanceof Item) {
        this.room.items.push(prop);
        this.authoredItems.get(this.room)?.set(prop, prop.toData());
        this.room.authoredItems.add(prop);
      }
      else this.room.props = [...this.room.props, prop];
      this.selected = prop;
      this.selectedDoor = null;
      this.placing = null;
      this.placingSide = undefined;
      this.commit();
      return;
    }
    const prop = this.picker.atLayout(this.room, point, time);
    this.selected = prop;
    // Passage doors are drawn behind every prop.
    this.selectedDoor = prop ? null : this.doorAt(point);
    this.drag = prop ? { prop, offset: { x: point.x - prop.x, y: point.y - prop.y }, moved: false } : null;
    this.onChange();
  }

  pointerMove(point: Point) {
    this.cursor = { x: Math.floor(point.x), y: Math.floor(point.y) };
    if (!this.drag) return;
    const x = Math.round(point.x - this.drag.offset.x);
    const y = Math.round(point.y - this.drag.offset.y);
    if (x === this.drag.prop.x && y === this.drag.prop.y) return;
    this.drag.prop.x = x;
    this.drag.prop.y = y;
    this.drag.moved = true;
    this.onChange();
  }

  pointerUp() {
    // Seats and blocked floor are only worked out again once the prop is dropped.
    if (this.drag?.moved) this.commit();
    this.drag = null;
  }

  pointerLeave() {
    this.cursor = null;
  }

  /** Handles editor shortcuts. Returns true if the key was used. */
  key(event: KeyboardEvent): boolean {
    const step = event.shiftKey ? 10 : 1;
    switch (event.key) {
      case 'ArrowLeft': this.nudge(-step, 0); return !!this.selected;
      case 'ArrowRight': this.nudge(step, 0); return !!this.selected;
      case 'ArrowUp': this.nudge(0, -step); return !!this.selected;
      case 'ArrowDown': this.nudge(0, step); return !!this.selected;
      case 'f': case 'F': this.flip(); return !!this.selected;
      case 'b': case 'B': this.toggleBroken(); return !!this.selected || !!this.selectedDoor;
      case 'o': case 'O': this.toggleOff(); return !!this.selected;
      case 'Delete': case 'Backspace': this.remove(); return true;
      case 'Escape':
        this.placing = null;
        this.placingSide = undefined;
        this.selected = null;
        this.selectedDoor = null;
        this.onChange();
        return true;
      default: return false;
    }
  }

  /** Items don't affect navigation, so only prop edits rebuild the room layout (which resets plans). */
  private commit() {
    if (this.selected instanceof Item) this.authoredItems.get(this.room)?.set(this.selected, this.selected.toData());
    else this.room.setProps(this.room.props);
    this.onChange();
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
      const rect = prop.blockedBounds;
      if (rect) ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    ctx.fillStyle = COLORS.seat;
    for (const prop of room.props) {
      for (const seat of prop.seats) ctx.fillRect(seat.x - 1, seat.y - 1, 3, 3);
    }

    ctx.lineWidth = line;
    ctx.setLineDash([3 * line, 2 * line]);
    ctx.strokeStyle = COLORS.outline;
    for (const prop of [...room.props, ...room.items]) {
      const bounds = prop instanceof Prop ? prop.bounds : prop;
      if (prop !== this.selected) ctx.strokeRect(bounds.x + line / 2, bounds.y + line / 2, bounds.w - line, bounds.h - line);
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

    if (this.selected) {
      const { type, x, y } = this.selected;
      const bounds = this.selected instanceof Prop ? this.selected.bounds : this.selected;
      this.outline(ctx, { ...bounds, type }, COLORS.selected, scale, `${type} ${x}, ${y}`);
      if (this.selected instanceof Prop) this.drawInteractions(ctx, this.selected, scale);
    }
    if (door) this.outline(ctx, door, COLORS.selected, scale, door.type);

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
        const blocked = prop.blockedBounds;
        if (blocked) {
          ctx.fillStyle = COLORS.blocked;
          ctx.fillRect(blocked.x, blocked.y, blocked.w, blocked.h);
        }
        this.drawInteractions(ctx, prop, scale);
      }
    }
    ctx.restore();
  }

  private drawInteractions(ctx: CanvasRenderingContext2D, prop: Prop, scale: number) {
    const labels: Rect[] = [];
    const blocked = prop.blockedBounds;
    if (blocked) {
      ctx.strokeStyle = COLORS.unavailable;
      ctx.lineWidth = 1 / scale;
      ctx.strokeRect(blocked.x, blocked.y, blocked.w, blocked.h);
      this.drawInteractionLabel(ctx, { x: blocked.x, y: blocked.y + blocked.h + 14 / scale }, 'Collision', COLORS.unavailable, scale, labels);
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
