// Build-time image metadata, editor thumbnails, and artwork validation.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { NavMapError, type DoorSide, type Rect } from './navMap.ts';
import type { RoomData } from './room.ts';
import { roomJsonPath } from './facilityLayout.ts';
import { itemArtworkBounds, itemFrame, registerItemArt, type ItemImage } from '../rendering/itemSprites.ts';
import { placeablePropTypes } from '../props/propTypes.ts';
import { propArtworkBounds, propCellOccupancy, propCellSize, propFrame, type PropSheetImage } from '../props/propSprites.ts';
import { itemAssetType } from '../items/item.ts';
import { DOOR_STYLES, passageDoorAsset, passageDoorLayout, passagePanelAsset, passagePanelFrame, type DoorStyle } from '../facility/door.ts';

export const SIM_ASSETS_DIR = path.resolve('src/sim_assets');

export async function imageSize(file: string) {
  const { width, height } = await sharp(file).metadata();
  if (!width || !height) throw new NavMapError(`${file}: could not read image size.`);
  return { width, height };
}

export async function propImage(file: string): Promise<PropSheetImage> {
  const { data, info } = await sharp(file).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const asset = path.basename(file, '.png');
  const image: PropSheetImage = { width: info.width, height: info.height };
  image.propCells = propCellOccupancy(image, data, propCellSize(asset));
  image.propBounds = propArtworkBounds(asset, image, data);
  return image;
}

/** First-frame thumbnail for the editor palette, never the entire sprite sheet. */
export async function propPreview(asset: string, assetsDir = SIM_ASSETS_DIR): Promise<string> {
  const file = path.join(assetsDir, 'props', `${asset}.png`);
  const frame = propFrame(asset, await propImage(file));
  const crop = await sharp(file).extract({ left: frame.x, top: frame.y, width: frame.w, height: frame.h }).ensureAlpha().png().toBuffer();
  const { channels } = await sharp(crop).stats();
  const png = channels[channels.length - 1].max
    ? crop
    : await sharp(path.join(assetsDir, 'missing_texture.png')).resize(frame.w, frame.h, { kernel: 'nearest', fit: 'fill' }).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Every prop type a room can place (see placeablePropTypes). */
export async function listPropTypes(assetsDir = SIM_ASSETS_DIR): Promise<string[]> {
  const files = await readdir(path.join(assetsDir, 'props'));
  return placeablePropTypes(files.filter((file) => file.endsWith('.png')).map((file) => file.slice(0, -4)));
}

/** An item image with its crop measured from transparency, like prop artwork bounds. */
export async function itemImage(file: string): Promise<ItemImage> {
  const { data, info } = await sharp(file).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const image: ItemImage = { width: info.width, height: info.height };
  image.itemBounds = itemArtworkBounds(path.basename(file, '.png'), image, data);
  return image;
}

/** Measures every item PNG and registers the crops so Item.create can size new items. */
export async function loadItemArt(assetsDir = SIM_ASSETS_DIR): Promise<Record<string, Rect>> {
  const folder = path.join(assetsDir, 'items');
  const files = await readdir(folder).catch((error) => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  const assets = files.filter((file) => file.endsWith('.png')).map((file) => file.slice(0, -4)).sort();
  const crops = Object.fromEntries(await Promise.all(assets.map(async (asset) =>
    [asset, (await itemImage(path.join(folder, `${asset}.png`))).itemBounds!] as const)));
  registerItemArt(crops);
  return crops;
}

export async function itemPreview(type: string, assetsDir = SIM_ASSETS_DIR): Promise<string> {
  const asset = itemAssetType(type);
  const file = path.join(assetsDir, 'items', `${asset}.png`);
  const frame = itemFrame(asset, await itemImage(file));
  const png = await sharp(file).extract({ left: frame.x, top: frame.y, width: frame.w, height: frame.h }).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Panel sheets are laid out in 96px cells; see passagePanelFrame in door.ts. */
const PANEL_CELL_SIZE = 96;

/** A door or panel sprite sheet that a room needs, and the door that asked for it (for error messages). */
interface DoorAssetNeed {
  room: string;
  door: string;
  panel: boolean;
  cellSize: number;
  side: DoorSide;
  style?: DoorStyle;
  crop?: Rect;
}

/** The pixels of one decoded sheet, with what error messages need to name it. */
interface DoorSheet {
  asset: string;
  label: string;
  need: DoorAssetNeed;
  data: Uint8Array;
  width: number;
}

/** Every sprite sheet the rooms' configured doors need, keyed by asset name. */
function requiredDoorAssets(rooms: RoomData[]): Map<string, DoorAssetNeed> {
  const required = new Map<string, DoorAssetNeed>();
  for (const room of rooms) {
    for (const [id, config] of Object.entries(room.doors ?? {})) {
      const exit = room.nav.exits.find((candidate) => candidate.kind === 'door' && candidate.id === id);
      if (!exit) throw new NavMapError(`${roomJsonPath(room.templateId ?? room.id)}: door "${id}" has no matching door in nav_map.png.`);
      const side = config.artSide ?? exit.side ?? 'west';
      const layout = passageDoorLayout(side, config.big, config.style);
      required.set(passageDoorAsset(config.clearance, side, config.big, config.style), {
        room: room.templateId ?? room.id, door: id, panel: false, cellSize: layout.cellSize, side, style: config.style, crop: layout.crop,
      });
      if (!config.style || !DOOR_STYLES[config.style].panel.integrated) {
        required.set(passagePanelAsset(side, config.style), {
          room: room.templateId ?? room.id, door: id, panel: true, cellSize: PANEL_CELL_SIZE, side, style: config.style,
        });
      }
    }
  }
  return required;
}

/** One cell of a door or panel sheet must show artwork, and only inside its crop. */
function checkCrop(sheet: DoorSheet, column: number, row: number, crop: Rect) {
  const { asset, label, need, data, width } = sheet;
  const { x, y, w, h } = crop;
  if (![x, y, w, h].every(Number.isSafeInteger) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
    x + w > need.cellSize || y + h > need.cellSize) {
    throw new NavMapError(`${label}: ${asset}.png has a crop that does not fit inside its ${need.cellSize}px cell.`);
  }
  let visibleInCrop = false;
  for (let cellY = 0; cellY < need.cellSize; cellY++) {
    for (let cellX = 0; cellX < need.cellSize; cellX++) {
      const alpha = data[((row * need.cellSize + cellY) * width + column * need.cellSize + cellX) * 4 + 3];
      if (!alpha) continue;
      if (cellX < x || cellX >= x + w || cellY < y || cellY >= y + h) {
        const cell = need.panel ? `, column ${column + 1}` : '';
        throw new NavMapError(
          `${label}: ${asset}.png has visible artwork at (${cellX}, ${cellY}) in row ${row + 1}${cell}, outside crop (${x}, ${y}, ${w}, ${h}).`,
        );
      }
      visibleInCrop = true;
    }
  }
  if (!visibleInCrop) {
    const cell = need.panel ? `, column ${column + 1}` : '';
    throw new NavMapError(`${label}: ${asset}.png has no visible ${need.panel ? 'panel' : 'door'} artwork inside its crop in row ${row + 1}${cell}.`);
  }
}

/** Checks one sheet's file, cell layout, frames and crops. */
async function checkDoorSheet(asset: string, need: DoorAssetNeed, folder: string, files: Set<string>) {
  const label = `${roomJsonPath(need.room)}: door "${need.door}"`;
  if (!files.has(`${asset}.png`)) throw new NavMapError(`${label} needs sim_assets/props/${asset}.png.`);
  const file = path.join(folder, `${asset}.png`);
  const { data, info } = await sharp(file).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = { width: info.width, height: info.height };
  const cells = propCellOccupancy(image, data, need.cellSize);
  const validSize = info.width % need.cellSize === 0 && info.height % need.cellSize === 0;
  const integrated = need.style && DOOR_STYLES[need.style].panel.integrated;
  const validFrames = need.panel || integrated
    ? cells?.[0]?.[0] && cells?.[0]?.[1] && cells?.[3]?.[0] && cells?.[3]?.[1]
    : cells?.[0]?.[0];
  if (!validSize || !validFrames || !cells?.[2]?.[0]) {
    throw new NavMapError(`${label}: ${asset}.png needs complete ${need.cellSize}px cells and ${need.panel || integrated ? 'two red and two green panel frames' : 'a closed door frame'}, plus a broken frame in the third row.`);
  }
  const sheet: DoorSheet = { asset, label, need, data, width: info.width };
  if (!need.panel && need.crop) {
    for (const row of [0, 2]) checkCrop(sheet, 0, row, need.crop);
    if (integrated && need.style) {
      const panel = DOOR_STYLES[need.style].panel;
      for (const row of [0, 3]) {
        const crop = { ...need.crop, y: need.crop.y + (row === 3 ? panel.unlockedY - panel.crop.y : 0) };
        for (const column of [0, 1]) checkCrop(sheet, column, row, crop);
      }
    }
  } else if (need.panel && need.style) {
    for (const row of [0, 2, 3]) {
      const frame = passagePanelFrame(need.side, row === 3, 0, row === 2, undefined, need.style);
      const crop = { ...frame, y: frame.y - row * need.cellSize };
      const columns = row === 2 ? cells[row].flatMap((populated, column) => populated ? [column] : []) : [0, 1];
      for (const column of columns) checkCrop(sheet, column, row, crop);
    }
  }
}

export async function checkDoorAssets(rooms: RoomData[], assetsDir: string) {
  const required = requiredDoorAssets(rooms);
  if (!required.size) return;
  const folder = path.join(assetsDir, 'props');
  const files = new Set(await readdir(folder));
  for (const [asset, need] of required) await checkDoorSheet(asset, need, folder, files);
}
