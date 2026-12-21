import type { Rect } from '../rooms/navMap.ts';
import type { Facing } from './characterSprites.ts';

/** Item artwork crops, independent of prop power-state sheets. */
export const ITEM_SPRITES: Record<string, Rect> = {
  can: { x: 45, y: 43, w: 6, h: 10 },
  lunch: { x: 34, y: 43, w: 28, h: 10 },
  glowstick: { x: 46, y: 40, w: 4, h: 16 },
  card_level0: { x: 43, y: 44, w: 10, h: 8 },
  card_level1: { x: 43, y: 44, w: 10, h: 8 },
  card_level2: { x: 43, y: 44, w: 10, h: 8 },
  card_level3: { x: 43, y: 44, w: 10, h: 8 },
  card_level4: { x: 43, y: 44, w: 10, h: 8 },
  card_level5: { x: 43, y: 44, w: 10, h: 8 },
  card_admin: { x: 43, y: 44, w: 10, h: 8 },
};

export function itemFrame(type: string, image: { width: number; height: number }): Rect {
  const frame = ITEM_SPRITES[type] ?? { x: 0, y: 0, w: image.width, h: image.height };
  if (![frame.x, frame.y, frame.w, frame.h].every(Number.isInteger) ||
    frame.x < 0 || frame.y < 0 || frame.w <= 0 || frame.h <= 0 ||
    frame.x + frame.w > image.width || frame.y + frame.h > image.height) {
    throw new Error(`Item sprite "${type}": invalid crop for its ${image.width}x${image.height} image.`);
  }
  return frame;
}
