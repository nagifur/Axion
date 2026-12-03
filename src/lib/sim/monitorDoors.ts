import { passagePartBounds } from './door.ts';
import { el, type EventListeners } from './monitorDom.ts';
import { distanceToRect, type Point, type Rect } from './navMap.ts';
import type { Door, DoorSide, Room } from './room.ts';
import { roomTitle } from './roomTitles.ts';
import type { World } from './world.ts';

const REVEAL_DISTANCE = 36;
const INSET: Record<DoorSide, Point> = {
  north: { x: 0, y: 16 },
  south: { x: 0, y: -16 },
  west: { x: 18, y: 8 },
  east: { x: -18, y: 8 },
};

interface DoorCameraTarget {
  door: Door;
  room: Room;
  point: Point;
  bounds: Rect;
}

/** Navigation follows camera links, not door locks, damage or staff clearance. */
export function doorCameraTargets(world: World, room: Room): DoorCameraTarget[] {
  return room.doors.flatMap((door) => {
    const destination = door.to && world.room(door.to.room);
    if (!destination || destination === room) return [];
    const inset = INSET[door.side];
    const point = {
      x: Math.max(16, Math.min(room.width - 16, door.inside.x + inset.x)),
      y: Math.max(16, Math.min(room.height - 16, door.inside.y + inset.y)),
    };
    const bounds = door.appearance
      ? passagePartBounds(door.side, door.appearance).door
      : { x: door.outside.x - 12, y: door.outside.y - 20, w: 24, h: 24 };
    return [{ door, room: destination, point, bounds }];
  });
}

/** A room-scaled, keyboard-accessible overlay independent of simulation rendering. */
export class DoorNavigation {
  private entries: { target: DoorCameraTarget; button: HTMLButtonElement }[] = [];

  constructor(
    layer: HTMLElement, surface: HTMLElement, canvas: HTMLCanvasElement, world: World,
    listeners: EventListeners, currentRoom: () => Room, navigate: (room: Room) => void,
    enabled: () => boolean,
  ) {
    this.layer = layer;
    this.world = world;
    const clear = () => {
      for (const { button } of this.entries) button.classList.remove('is-near');
    };
    listeners.listen<PointerEvent>(surface, 'pointermove', (event) => {
      if (!enabled() || event.pointerType === 'touch') {
        clear();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const room = currentRoom();
      const point = {
        x: (event.clientX - rect.left) * room.width / rect.width,
        y: (event.clientY - rect.top) * room.height / rect.height,
      };
      for (const { target, button } of this.entries) {
        const nearDoor = distanceToRect(point, target.bounds) <= REVEAL_DISTANCE;
        // Include the complete hit target, even when its minimum CSS size exceeds room pixels.
        const nearArrow = Math.hypot(
          (point.x - target.point.x) * rect.width / room.width,
          (point.y - target.point.y) * rect.height / room.height,
        ) <= 48;
        button.classList.toggle('is-near', nearDoor || nearArrow);
      }
    });
    listeners.listen(surface, 'pointerleave', clear);
    listeners.listen(window, 'blur', clear);
    listeners.listen<MouseEvent>(layer, 'click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-monitor-door-camera]') : null;
      const entry = this.entries.find((entry) => entry.button === button);
      if (!entry || !enabled()) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(entry.target.room);
    });
  }

  private readonly layer: HTMLElement;
  private readonly world: World;

  show(room: Room) {
    this.entries = doorCameraTargets(this.world, room).map((target) => {
      const button = el('button', 'monitor-door-camera');
      button.type = 'button';
      button.dataset.monitorDoorCamera = target.room.id;
      button.dataset.side = target.door.side;
      button.style.left = `clamp(18px, ${target.point.x / room.width * 100}%, calc(100% - 18px))`;
      button.style.top = `clamp(18px, ${target.point.y / room.height * 100}%, calc(100% - 18px))`;
      button.style.width = `${32 / room.width * 100}%`;
      const arrow = el('span', 'monitor-door-arrow');
      arrow.setAttribute('aria-hidden', 'true');
      button.append(arrow);
      return { target, button };
    });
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
