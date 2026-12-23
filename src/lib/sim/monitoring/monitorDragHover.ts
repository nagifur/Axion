/** While carrying an actor, hovering a camera or floor button for a moment switches to that camera. */
import { distance } from '../rooms/navMap.ts';
import type { Point, Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';
import type { World } from '../world.ts';
import { DRAG_START_PX } from './monitorGesture.ts';

const HOLD_TO_SWITCH_MS = 450;
const CAMERA_BUTTONS = '[data-monitor-camera], [data-monitor-level]';

interface DragCameraHoverDeps {
  root: HTMLElement;
  world: World;
  /** Where the carried actor is held in client pixels; null unless a carry is under way. */
  carriedAt(): Point | null;
  currentRoom(): Room;
  cameraOnLevel(level: number): Room | undefined;
  switchCamera(room: Room): void;
}

export class DragCameraHover {
  private button: HTMLButtonElement | null = null;
  private timer = 0;
  /** Where the pointer was when the camera changed; buttons there are ignored until it moves on. */
  private switchPoint: Point | null = null;
  private readonly deps: DragCameraHoverDeps;

  constructor(deps: DragCameraHoverDeps) {
    this.deps = deps;
  }

  /** Highlights the button under the carried actor, arms the switch, and returns the hint to show (if any). */
  update(): string | null {
    const { root, world, carriedAt, currentRoom, switchCamera } = this.deps;
    const at = carriedAt();
    if (!at) return null;
    if (this.switchPoint && distance(at, this.switchPoint) >= DRAG_START_PX) this.switchPoint = null;
    const button = document.elementFromPoint(at.x, at.y)?.closest<HTMLButtonElement>(CAMERA_BUTTONS);
    const room = button && root.contains(button) ? this.roomOf(button) : undefined;
    if (!button || !room) {
      this.clear();
      return null;
    }
    const viewed = currentRoom();
    if (room === viewed || this.switchPoint) {
      this.clear();
      return `Move into the feed to drop in ${viewed.name} (${viewed.label})`;
    }
    if (this.button !== button) {
      this.clear();
      this.button = button;
      button.classList.add('is-drag-hover');
      this.timer = window.setTimeout(() => {
        const now = carriedAt();
        if (!now) return;
        if (document.elementFromPoint(now.x, now.y)?.closest(CAMERA_BUTTONS) !== button) {
          this.clear();
          return;
        }
        switchCamera(room);
      }, HOLD_TO_SWITCH_MS);
    }
    return `Hold to switch to ${roomTitle(world, room)} (${room.label})`;
  }

  clear() {
    window.clearTimeout(this.timer);
    this.button?.classList.remove('is-drag-hover');
    this.button = null;
  }

  /** The carry ended. */
  reset() {
    this.clear();
    this.switchPoint = null;
  }

  /** A new layout can move floor buttons under a stationary pointer. */
  cameraChanged(at: Point) {
    this.clear();
    this.switchPoint = { ...at };
  }

  private roomOf(button: HTMLButtonElement) {
    return button.dataset.monitorCamera
      ? this.deps.world.room(button.dataset.monitorCamera)
      : this.deps.cameraOnLevel(Number(button.dataset.monitorLevel));
  }
}
