/** Fixed camera-screen framing: every feed shares one screen and each room is fitted inside it. */

export interface FramedRoom {
  id: string;
  /** Rooms built from the same artwork share a layout and count once. */
  templateId?: string;
  width: number;
  height: number;
}

/** Bounds keep the screen a sensible shape however unusual the room set gets. */
export const MIN_FEED_ASPECT = 16 / 9;
export const MAX_FEED_ASPECT = 12 / 5;

/** Share of a screen with `frame` aspect left empty when a room with `room` aspect is fitted inside it. */
export function emptyShare(room: number, frame: number): number {
  return 1 - Math.min(room / frame, frame / room);
}

/** Screen aspect (width / height) that leaves the least empty space, on average, around the distinct room layouts. */
export function feedAspect(rooms: readonly FramedRoom[]): number {
  const layouts = new Map(rooms.map((room) => [room.templateId ?? room.id, room.width / room.height]));
  const aspects = [...layouts.values()].sort((a, b) => a - b);
  if (!aspects.length) return MIN_FEED_ASPECT;
  // Between two room aspects the total empty share is concave, so the best screen matches one of the rooms.
  const cost = (frame: number) => aspects.reduce((sum, room) => sum + emptyShare(room, frame), 0);
  const best = aspects.reduce((winner, candidate) => cost(candidate) < cost(winner) ? candidate : winner);
  return Math.round(Math.min(MAX_FEED_ASPECT, Math.max(MIN_FEED_ASPECT, best)) * 1000) / 1000;
}
