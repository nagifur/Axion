/**
 * The outline of a room's painted art. Room images are rectangles, but most rooms are drawn in
 * perspective (or on a diagonal) inside a black void that reaches the image border. The shape keeps,
 * for every band of rows and of columns, where the painted room starts and ends, so rooms can be
 * pressed together until their art touches (see dockOffset) and drawn without their void.
 */
import type { Point } from './navMap.ts';

/** Start and end (exclusive) of the art across one band, or null when the band is all void. */
export type Span = readonly [number, number] | null;

export interface RoomShape {
  /** Pixels per band. */
  step: number;
  /** Horizontal extent of each band of `step` rows, top to bottom. */
  rows: Span[];
  /** Vertical extent of each band of `step` columns, left to right. */
  cols: Span[];
}

export const ROOM_SHAPE_STYLE = {
  step: 8,
  /**
   * A pixel is void when its brightest channel is at most `voidLevel` or its alpha is below
   * `minAlpha`, and it reaches the image border through other void pixels. Dark paint inside a room stays.
   */
  voidLevel: 16,
  minAlpha: 8,
};

/**
 * Measures the shape of RGBA pixels. Returns undefined when nothing is void, so rooms painted to the
 * edges keep their plain rectangle.
 */
export function measureShape(rgba: ArrayLike<number>, width: number, height: number, style = ROOM_SHAPE_STYLE): RoomShape | undefined {
  const dark = (i: number) => rgba[i * 4 + 3] < style.minAlpha
    || Math.max(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) <= style.voidLevel;
  const outside = new Uint8Array(width * height);
  const queue: number[] = [];
  for (let x = 0; x < width; x++) queue.push(x, (height - 1) * width + x);
  for (let y = 0; y < height; y++) queue.push(y * width, y * width + width - 1);
  let voids = 0;
  while (queue.length) {
    const i = queue.pop()!;
    if (outside[i] || !dark(i)) continue;
    outside[i] = 1;
    voids++;
    const x = i % width;
    if (x > 0) queue.push(i - 1);
    if (x < width - 1) queue.push(i + 1);
    if (i >= width) queue.push(i - width);
    if (i < (height - 1) * width) queue.push(i + width);
  }
  if (!voids) return undefined;

  const { step } = style;
  const rows: [number, number][] = Array.from({ length: Math.ceil(height / step) }, () => [width, 0]);
  const cols: [number, number][] = Array.from({ length: Math.ceil(width / step) }, () => [height, 0]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (outside[y * width + x]) continue;
      const row = rows[(y / step) | 0], col = cols[(x / step) | 0];
      row[0] = Math.min(row[0], x);
      row[1] = Math.max(row[1], x + 1);
      col[0] = Math.min(col[0], y);
      col[1] = Math.max(col[1], y + 1);
    }
  }
  const spans = (bands: [number, number][]): Span[] => bands.map(([a, b]) => (a < b ? [a, b] : null));
  return { step, rows: spans(rows), cols: spans(cols) };
}

interface Shaped {
  width: number;
  height: number;
  shape?: RoomShape;
}

/**
 * Where the art spans across row `y` ('rows') or column `x` ('cols'), in pixels. A room without a
 * shape is a plain rectangle.
 */
export function spanAt(room: Shaped, axis: 'rows' | 'cols', at: number): Span {
  const length = axis === 'rows' ? room.height : room.width;
  if (at < 0 || at >= length) return null;
  if (!room.shape) return [0, axis === 'rows' ? room.width : room.height];
  return room.shape[axis][Math.floor(at / room.shape.step)] ?? null;
}

/** A polygon around the art, clockwise down its right side and back up its left, for clipping the room. */
export function outline(room: Shaped): Point[] {
  if (!room.shape) return [{ x: 0, y: 0 }, { x: room.width, y: 0 }, { x: room.width, y: room.height }, { x: 0, y: room.height }];
  const { step, rows } = room.shape;
  const left: Point[] = [], right: Point[] = [];
  rows.forEach((span, band) => {
    if (!span) return;
    const top = band * step, bottom = Math.min(room.height, top + step);
    left.push({ x: span[0], y: top }, { x: span[0], y: bottom });
    right.push({ x: span[1], y: top }, { x: span[1], y: bottom });
  });
  return [...right, ...left.reverse()];
}
