// Build-time only: reads the "props" and "items" lists of a room.json, checks each entry against
// the artwork in sim_assets/, and sizes it from its sprite sheet.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { NavMapError } from './navMap.ts';
import type { PlacedProp } from './room.ts';
import { ITEM_ASSET_PREFIX, itemFrame } from '../rendering/itemSprites.ts';
import { propFrame, type PropSheetImage } from '../props/propSprites.ts';
import { isPropSide, propSheetFeatures, propTypeOf } from '../props/propTypes.ts';
import { itemAssetType, type PlacedItem } from '../items/item.ts';
import { isPropLayer } from '../props/prop.ts';
import { itemImage, listPropTypes, propImage } from './roomAssets.ts';

interface PropJson {
  type?: unknown;
  x?: unknown;
  y?: unknown;
  flip?: unknown;
  on?: unknown;
  broken?: unknown;
  interactionSide?: unknown;
  layer?: unknown;
}

interface ItemJson {
  type?: unknown;
  x?: unknown;
  y?: unknown;
  flip?: unknown;
}

/** The prop types that may be placed, and the sprite sheets read so far (many props share one). */
interface PropSheets {
  assetsDir: string;
  known: string[];
  images: Map<string, PropSheetImage>;
}

const isWholeNumber = (value: unknown): value is number => Number.isInteger(value);

async function sheetImage(sheets: PropSheets, asset: string): Promise<PropSheetImage> {
  let image = sheets.images.get(asset);
  if (!image) {
    image = await propImage(path.join(sheets.assetsDir, 'props', `${asset}.png`));
    sheets.images.set(asset, image);
  }
  return image;
}

/** One entry of "props"; `where` names the file and the entry's position. */
async function readProp(entry: PropJson, where: string, sheets: PropSheets): Promise<PlacedProp> {
  const { type, x, y, flip, on, broken, interactionSide, layer } = entry;
  if (typeof type !== 'string' || !sheets.known.includes(type)) {
    throw new NavMapError(
      `${where} has unknown type "${String(type)}". ` +
      `Known: ${sheets.known.join(', ')} (any image in sim_assets/props/ can be placed).`,
    );
  }
  if (!isWholeNumber(x) || !isWholeNumber(y) || (flip !== undefined && typeof flip !== 'boolean')) {
    throw new NavMapError(`${where} (${type}) needs whole-number "x"/"y" and an optional boolean "flip".`);
  }
  if (layer !== undefined && !isPropLayer(layer)) {
    throw new NavMapError(`${where} (${type}) "layer" must be "scene" or "foreground".`);
  }
  if (interactionSide !== undefined && !isPropSide(interactionSide)) {
    throw new NavMapError(`${where} (${type}) "interactionSide" must be "top", "bottom", "left", or "right".`);
  }
  const baseKind = propTypeOf(type);
  if (interactionSide !== undefined && baseKind.seats?.length) {
    throw new NavMapError(`${where} (${type}) uses seat positions, not "interactionSide".`);
  }
  const image = await sheetImage(sheets, baseKind.asset);
  const frame = propFrame(baseKind.asset, image);
  const kind = propTypeOf(type, image);
  const start: PlacedProp['start'] = {};
  if (on !== undefined) {
    if (typeof on !== 'boolean' || !kind.switchable) {
      throw new NavMapError(`${where} (${type}) can't have "on"; only switchable props like lights can, as true or false.`);
    }
    if (!on) start.on = false;
  }
  if (broken !== undefined) {
    if (typeof broken !== 'boolean' || !kind.breakable) {
      throw new NavMapError(`${where} (${type}) can't have "broken"; only breakable props can, as true or false.`);
    }
    if (broken) start.broken = true;
  }
  return {
    type, asset: kind.asset, x, y, w: frame.w, h: frame.h, flip: flip === true,
    ...(layer === 'foreground' ? { layer } : {}),
    ...(interactionSide !== undefined ? { interactionSide } : {}),
    ...propSheetFeatures(type, image),
    ...(Object.keys(start).length ? { start } : {}),
  };
}

export async function readProps(raw: unknown, file: string, assetsDir: string): Promise<PlacedProp[]> {
  const entries: (PropJson | null | undefined)[] = Array.isArray(raw) ? raw : [];
  const sheets: PropSheets = {
    assetsDir,
    known: entries.length ? await listPropTypes(assetsDir) : [],
    images: new Map(),
  };
  const props: PlacedProp[] = [];
  for (const [index, entry] of entries.entries()) {
    props.push(await readProp(entry ?? {}, `${file}: prop ${index + 1}`, sheets));
  }
  return props;
}

/** One entry of "items"; `known` lists the item artwork that exists. */
async function readItem(entry: ItemJson, where: string, known: string[], assetsDir: string): Promise<PlacedItem> {
  const { type, x, y, flip } = entry;
  if (typeof type !== 'string' || !known.includes(itemAssetType(type))) {
    throw new NavMapError(`${where} has unknown type "${String(type)}". Known: ${known.join(', ')}.`);
  }
  if (!isWholeNumber(x) || !isWholeNumber(y) || (flip !== undefined && typeof flip !== 'boolean')) {
    throw new NavMapError(`${where} needs whole-number "x"/"y" and an optional boolean "flip".`);
  }
  const assetType = itemAssetType(type);
  const frame = itemFrame(assetType, await itemImage(path.join(assetsDir, 'items', `${assetType}.png`)));
  return { type, asset: `${ITEM_ASSET_PREFIX}${assetType}`, x, y, w: frame.w, h: frame.h, flip: flip === true };
}

export async function readItems(raw: unknown, file: string, assetsDir: string): Promise<PlacedItem[]> {
  if (raw !== undefined && !Array.isArray(raw)) {
    throw new NavMapError(`${file}: "items" must be an array.`);
  }
  if (!Array.isArray(raw) || !raw.length) return [];
  const entries: (ItemJson | null | undefined)[] = raw;
  const known = (await readdir(path.join(assetsDir, 'items')))
    .filter((name) => name.endsWith('.png')).map((name) => name.slice(0, -4));
  const items: PlacedItem[] = [];
  for (const [index, entry] of entries.entries()) {
    items.push(await readItem(entry ?? {}, `${file}: item ${index + 1}`, known, assetsDir));
  }
  return items;
}
