import { cameraGroupsOnLevel } from '../rooms/facilityLayout.ts';
import type { RoomData } from '../rooms/room.ts';

/** Camera buttons are laid out like a floor plan: rooms sit on odd grid tracks, the even tracks between them are corridors. */
const MIN_ROOM_COLUMN_PX = 120;
const CORRIDOR_COLUMN_PX = 10;
const CORRIDOR_ROW_PX = 8;

/** A camera button and the 1-based CSS grid lines of its room's cell. */
export interface CameraMapRoom {
  room: RoomData;
  gridColumn: number;
  gridRow: number;
}

/** A thin marker between two neighbouring rooms that are linked by a door (1-based CSS grid lines). */
export interface CameraMapCorridor {
  col: number;
  row: number;
  dir: 'h' | 'v';
}

export interface CameraMapLevel {
  level: number;
  rooms: CameraMapRoom[];
  /** Linked camera groups on this floor, listed beside the plan. */
  groups: ReturnType<typeof cameraGroupsOnLevel>;
  corridors: CameraMapCorridor[];
  /** `grid-template-columns` / `grid-template-rows` for the plan. */
  columns: string;
  rows: string;
}

/** Lays out every level's camera buttons from the room map positions assigned by `orderRooms`. */
export function cameraMapLevels(rooms: RoomData[]): CameraMapLevel[] {
  return [...new Set(rooms.map((room) => room.level))].map((level) => {
    const cells = rooms.filter((room) => room.level === level && !room.cameraGroup).map((room) => {
      if (!room.map) throw new Error(`Room ${room.id} has no camera map position.`);
      return { room, col: room.map.col, row: room.map.row };
    });
    const cols = Math.max(0, ...cells.map((cell) => cell.col + 1));
    const rowCount = Math.max(0, ...cells.map((cell) => cell.row + 1));
    const columnWidth = (col: number) => Math.max(1, ...cells.filter((cell) => cell.col === col).map((cell) => cell.room.width));
    const cellAt = (col: number, row: number) => cells.find((cell) => cell.col === col && cell.row === row);
    const linked = (a: RoomData, b?: RoomData) => !!b && Object.values(a.links).some((link) => link.room === b.id);

    const corridors: CameraMapCorridor[] = [];
    for (const { room, col, row } of cells) {
      if (linked(room, cellAt(col + 1, row)?.room)) corridors.push({ col: col * 2 + 2, row: row * 2 + 1, dir: 'h' });
      if (linked(room, cellAt(col, row + 1)?.room)) corridors.push({ col: col * 2 + 1, row: row * 2 + 2, dir: 'v' });
    }

    return {
      level,
      rooms: cells.map(({ room, col, row }) => ({ room, gridColumn: col * 2 + 1, gridRow: row * 2 + 1 })),
      groups: cameraGroupsOnLevel(rooms, level),
      corridors,
      columns: Array.from({ length: cols }, (_, col) => `minmax(${MIN_ROOM_COLUMN_PX}px, ${columnWidth(col)}fr)`).join(` ${CORRIDOR_COLUMN_PX}px `),
      rows: Array.from({ length: rowCount }, () => 'auto').join(` ${CORRIDOR_ROW_PX}px `),
    };
  });
}
