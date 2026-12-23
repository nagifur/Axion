import { passagePartBounds } from '../facility/door.ts';
import { el, type EventListeners } from './monitorDom.ts';
import { distanceToRect, type Point, type Rect } from '../rooms/navMap.ts';
import type { Door, DoorSide, Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';
import type { World } from '../world.ts';

/** Room pixels from a door within which its arrow appears under the pointer. */
const REVEAL_DISTANCE = 36;
/** Screen pixels from an arrow within which it appears under the pointer. */
const ARROW_REACH = 48;
/** Room pixels an arrow keeps clear of the room's edges. */
const ARROW_EDGE_MARGIN = 16;
/** Screen pixels a door button keeps inside the feed, so it never hangs off the edge. */
const BUTTON_EDGE_PX = 18;
/** Room pixels between the threshold and the arrow's centre, straight into the room. */
const INWARD: Record<DoorSide, Point> = {
  north: { x: 0, y: 16 },
  south: { x: 0, y: -16 },
  west: { x: 14, y: 0 },
  east: { x: -14, y: 0 },
};
/** Where a door without artwork is hit, around its outside point (room pixels). */
const BARE_DOOR_REACH = { left: 12, top: 20, size: 24 };

/**
 * Sprites are drawn for a north door and a west door on a west-sloping wall. Each points through
 * its wall, sheared to the floor, so the opposite side mirrors horizontally (or vertically for
 * north/south) and a wall drawn with the other slope mirrors vertically.
 */
export interface DoorArrowStyle {
  sprite: 'straight' | 'side';
  flipX: boolean;
  flipY: boolean;
}

export function doorArrowStyle(door: Door): DoorArrowStyle {
  if (door.side === 'north' || door.side === 'south') {
    return { sprite: 'straight', flipX: false, flipY: door.side === 'south' };
  }
  const slope = door.appearance?.artSide ?? door.side;
  return { sprite: 'side', flipX: door.side === 'east', flipY: slope !== door.side };
}

interface DoorCameraTarget {
  door: Door;
  room: Room;
  point: Point;
  bounds: Rect;
  arrow: DoorArrowStyle;
}

function doorBounds(door: Door): Rect {
  if (door.appearance) return passagePartBounds(door.side, door.appearance).door;
  const { left, top, size } = BARE_DOOR_REACH;
  return { x: door.outside.x - left, y: door.outside.y - top, w: size, h: size };
}

/** Navigation follows camera links, not door locks, damage or staff clearance. */
export function doorCameraTargets(world: World, room: Room): DoorCameraTarget[] {
  return room.doors.flatMap((door) => {
    const destination = door.to && world.room(door.to.room);
    if (!destination || destination === room) return [];
    const inward = INWARD[door.side];
    const point = {
      x: Math.max(ARROW_EDGE_MARGIN, Math.min(room.width - ARROW_EDGE_MARGIN, door.inside.x + inward.x)),
      y: Math.max(ARROW_EDGE_MARGIN, Math.min(room.height - ARROW_EDGE_MARGIN, door.inside.y + inward.y)),
    };
    return [{ door, room: destination, point, bounds: doorBounds(door), arrow: doorArrowStyle(door) }];
  });
}

/** Rows of doors sit close together, so only the door nearest the pointer offers its arrow. */
export function nearestDoorTarget<T extends Pick<DoorCameraTarget, 'point' | 'bounds'>>(
  targets: readonly T[], point: Point, screenScale: Point,
): T | undefined {
  let best: T | undefined;
  let bestDistance = Infinity;
  for (const target of targets) {
    const door = distanceToRect(point, target.bounds);
    const arrow = Math.hypot((point.x - target.point.x) * screenScale.x, (point.y - target.point.y) * screenScale.y);
    if (door > REVEAL_DISTANCE && arrow > ARROW_REACH) continue;
    const distance = Math.min(door, Math.hypot(point.x - target.point.x, point.y - target.point.y));
    if (distance < bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  return best;
}

type DoorEntry = { target: DoorCameraTarget; button: HTMLButtonElement };

function arrowButton(target: DoorCameraTarget, room: Room) {
  const button = el('button', 'monitor-door-camera');
  button.type = 'button';
  button.dataset.monitorDoorCamera = target.room.id;
  button.dataset.sprite = target.arrow.sprite;
  button.style.left = `clamp(${BUTTON_EDGE_PX}px, ${target.point.x / room.width * 100}%, calc(100% - ${BUTTON_EDGE_PX}px))`;
  button.style.top = `clamp(${BUTTON_EDGE_PX}px, ${target.point.y / room.height * 100}%, calc(100% - ${BUTTON_EDGE_PX}px))`;
  button.style.setProperty('--arrow-flip-x', target.arrow.flipX ? '-1' : '1');
  button.style.setProperty('--arrow-flip-y', target.arrow.flipY ? '-1' : '1');
  const arrow = el('span', 'monitor-door-arrow');
  arrow.setAttribute('aria-hidden', 'true');
  button.append(arrow);
  return button;
}

/** A room-scaled, keyboard-accessible overlay independent of simulation rendering. */
export class DoorNavigation {
  private readonly layer: HTMLElement;
  private readonly world: World;
  private entries: DoorEntry[] = [];

  constructor(
    layer: HTMLElement, surface: HTMLElement, canvas: HTMLCanvasElement, world: World,
    listeners: EventListeners, currentRoom: () => Room, navigate: (room: Room) => void,
    enabled: () => boolean,
  ) {
    this.layer = layer;
    this.world = world;
    listeners.listen<PointerEvent>(surface, 'pointermove', (event) => {
      if (!enabled() || event.pointerType === 'touch') this.clearNear();
      else this.markNearest(canvas, currentRoom(), event);
    });
    listeners.listen(surface, 'pointerleave', () => this.clearNear());
    listeners.listen(window, 'blur', () => this.clearNear());
    listeners.listen<MouseEvent>(layer, 'click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-monitor-door-camera]') : null;
      const entry = this.entries.find((entry) => entry.button === button);
      if (!entry || !enabled()) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(entry.target.room);
    });
  }

  private clearNear() {
    for (const { button } of this.entries) button.classList.remove('is-near');
  }

  /** Reveals only the arrow nearest the pointer. */
  private markNearest(canvas: HTMLCanvasElement, room: Room, event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    const point = {
      x: (event.clientX - rect.left) * room.width / rect.width,
      y: (event.clientY - rect.top) * room.height / rect.height,
    };
    const nearest = nearestDoorTarget(
      this.entries.map(({ target }) => target), point,
      { x: rect.width / room.width, y: rect.height / room.height },
    );
    for (const { target, button } of this.entries) button.classList.toggle('is-near', target === nearest);
  }

  show(room: Room) {
    // Arrows are sized in room pixels by CSS, so they match the feed's pixel art at any scale.
    this.layer.style.setProperty('--room-width', String(room.width));
    this.layer.style.setProperty('--room-height', String(room.height));
    this.entries = doorCameraTargets(this.world, room).map((target) => ({ target, button: arrowButton(target, room) }));
    this.layer.replaceChildren(...this.entries.map(({ button }) => button));
    this.refreshLabels();
  }

  refreshLabels() {
    for (const { target, button } of this.entries) {
      const label = `View ${roomTitle(this.world, target.room)} (${target.room.camera})`;
      if (button.getAttribute('aria-label') === label) continue;
      button.setAttribute('aria-label', label);
      button.title = label;
    }
  }

  dispose() {
    this.entries = [];
    this.layer.replaceChildren();
  }
}
