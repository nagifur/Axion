/** Pieces shared by the feed's pointer gestures: thresholds, click suppression and screen-to-room mapping. */
import type { Point, Room } from '../rooms/room.ts';

/** Pointer travel in client pixels before a press stops being a click and becomes a drag, pan or switch. */
export const DRAG_START_PX = 5;

export interface ClientPoint {
  clientX: number;
  clientY: number;
}

/** The browser still fires click and double-click after a gesture used the pointer; these flags swallow them. */
export class ClickSuppression {
  click = false;
  doubleClick = false;
}

/** Converts pointer positions between the screen and the viewed room. */
export interface FeedGeometry {
  /** Client pixels to room pixels of the viewed camera. */
  toRoom(event: ClientPoint): Point;
  /** Whether a client position is over the feed screen (the canvas when the page has no screen frame). */
  insideFeed(clientX: number, clientY: number): boolean;
  /** Whether `point` is past any edge of the viewed room. */
  outsideRoom(point: Point): boolean;
}

export function createFeedGeometry(
  canvas: HTMLCanvasElement, screen: HTMLElement | null, currentRoom: () => Room,
): FeedGeometry {
  return {
    toRoom(event) {
      const rect = canvas.getBoundingClientRect();
      const room = currentRoom();
      return {
        x: ((event.clientX - rect.left) / rect.width) * room.width,
        y: ((event.clientY - rect.top) / rect.height) * room.height,
      };
    },
    insideFeed(clientX, clientY) {
      const rect = (screen ?? canvas).getBoundingClientRect();
      return clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom;
    },
    outsideRoom(point) {
      const room = currentRoom();
      return point.x < 0 || point.y < 0 || point.x >= room.width || point.y >= room.height;
    },
  };
}
