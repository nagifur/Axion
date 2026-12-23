// Item artwork: asset names, measured crops, and the registry that lets items be sized before any image loads.

import type { Rect } from '../rooms/navMap.ts';

/** Asset names of item images start with this, followed by the artwork file name: "item:<file>". */
export const ITEM_ASSET_PREFIX = 'item:';

/** The artwork file name inside an item asset name. */
export const itemFileOf = (asset: string): string => asset.slice(ITEM_ASSET_PREFIX.length);

/** An item image, with its visible-artwork crop attached when loaded (see itemArtworkBounds). */
export interface ItemImage {
  width: number;
  height: number;
  itemBounds?: Rect;
}

/** Tight box around every visible pixel of an item image; items are one still frame. */
export function itemArtworkBounds(asset: string, image: { width: number; height: number }, rgba: ArrayLike<number>): Rect {
  if (rgba.length !== image.width * image.height * 4) {
    throw new Error(`Item sprite "${asset}": pixel data must match the image size.`);
  }
  let left = image.width, top = image.height, right = -1, bottom = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!rgba[(y * image.width + x) * 4 + 3]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) throw new Error(`Item sprite "${asset}": the image has no visible pixels.`);
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

// Measured crops by asset file name, so items can be sized before any image is loaded in the browser.
const itemArt = new Map<string, Rect>();

/** Records measured item crops (from loadFacility, or the page config in the browser). */
export function registerItemArt(crops: Record<string, Rect>) {
  for (const [asset, crop] of Object.entries(crops)) itemArt.set(asset, crop);
}

/** The measured crop for an item asset file, if its artwork has been registered. */
export const itemArtCrop = (asset: string): Rect | undefined => itemArt.get(asset);

export function itemFrame(asset: string, image: ItemImage): Rect {
  const frame = image.itemBounds ?? itemArt.get(asset) ?? { x: 0, y: 0, w: image.width, h: image.height };
  if (![frame.x, frame.y, frame.w, frame.h].every(Number.isInteger) ||
    frame.x < 0 || frame.y < 0 || frame.w <= 0 || frame.h <= 0 ||
    frame.x + frame.w > image.width || frame.y + frame.h > image.height) {
    throw new Error(`Item sprite "${asset}": invalid crop for its ${image.width}x${image.height} image.`);
  }
  return frame;
}
