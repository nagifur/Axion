import { getImage } from 'astro:assets';
import { getCollection } from 'astro:content';
import type { ImageMetadata } from 'astro';
import { toSimCharacter, toSimCreature, toSimImpostor, type SimCharacter } from './sim/actors/roster';
import type { MonitorConfig } from './sim/monitoring/monitor';
import { cameraMapLevels } from './sim/monitoring/cameraMap';
import { feedAspect } from './sim/monitoring/feedFrame';
import { itemPreview, listPropTypes, loadFacility, loadItemArt, propPreview, SIM_ASSETS_DIR } from './sim/rooms/roomLoader';
import { paintedLayers, paintedLayerVersion } from './sim/rooms/roomArt';
import { roomArtId, type RoomData } from './sim/rooms/room';
import { particleAsset } from './sim/rooms/particles';
import { propTypeOf } from './sim/props/propTypes';
import characterSheet from '../sim_assets/characters/char_spritesheet.png';
import securitySheet from '../sim_assets/characters/security_spritesheet.png';
import creatureSheet from '../sim_assets/creatures/creature_spritesheet.png';
import missingTexture from '../sim_assets/missing_texture.png';

// Room folder in src/sim_assets/rooms/ shown first, before the viewer picks a camera.
const INITIAL_ROOM = 'level-1-offices';

type ImageModule = { default: ImageMetadata };
const fileStem = (path: string) => path.split('/').pop()!.replace(/\.[^.]+$/, '');

const profileImages = import.meta.glob<ImageModule>(
  '../assets/images/*/*.{png,jpg,jpeg,webp,gif}',
  { eager: true },
);
const roomImages = import.meta.glob<ImageModule>('../sim_assets/rooms/*/room.png', { eager: true });
const foregroundImages = import.meta.glob<ImageModule>('../sim_assets/rooms/*/fg_*.png', { eager: true });
const propImages = import.meta.glob<ImageModule>('../sim_assets/props/*.png', { eager: true });
const itemImages = import.meta.glob<ImageModule>('../sim_assets/items/*.png', { eager: true });
const particleImages = import.meta.glob<ImageModule>('../sim_assets/particles/*.png', { eager: true });
const remainsImages = import.meta.glob<ImageModule>('../sim_assets/remains/*.png', { eager: true });

/** Maps every asset file in a folder to its built URL, keyed by `key(stem)`. */
const assetUrls = (images: Record<string, ImageModule>, key: (stem: string) => string) =>
  Object.fromEntries(Object.entries(images).map(([path, image]) => [key(fileStem(path)), image.default.src]));

/** URLs of every room's background and foreground art, keyed `room:<art id>` / `foreground:<art id>:<file>`. */
async function roomArtAssets(rooms: RoomData[], base: string) {
  // Rooms whose art uses palette key colours load a painted copy (src/pages/sim-art/); see roomArt.ts.
  const paintedArt = new Map(await Promise.all(paintedLayers(rooms).map(async (layer) =>
    [layer.route, `${base}/${layer.route}?v=${await paintedLayerVersion(layer, SIM_ASSETS_DIR)}`] as const)));
  const roomArt = (room: RoomData, file: string) => {
    if (room.palette) {
      const route = `sim-art/${roomArtId(room)}/${file}`;
      const painted = paintedArt.get(route);
      if (!painted) throw new Error(`Missing painted art: ${route}`);
      return painted;
    }
    const id = room.templateId ?? room.id;
    const image = (file === 'room.png' ? roomImages : foregroundImages)[`../sim_assets/rooms/${id}/${file}`]?.default;
    if (!image) throw new Error(`Missing src/sim_assets/rooms/${id}/${file}`);
    return image.src;
  };
  const artSources = [...new Map(rooms.map((room) => [roomArtId(room), room])).entries()];
  return {
    ...Object.fromEntries(artSources.map(([id, room]) => [`room:${id}`, roomArt(room, 'room.png')])),
    ...Object.fromEntries(artSources.flatMap(([id, room]) =>
      (room.foregrounds ?? []).map((file) => [`foreground:${id}:${file}`, roomArt(room, file)]))),
  };
}

// Small thumbnails for the file panel, matched like profile pages do (same name, any extension).
async function thumbnail(folder: string, file: string) {
  const stem = file.replace(/\.[^.]+$/, '');
  const match = Object.entries(profileImages).find(([path]) => {
    const [dir, name] = path.split('/').slice(-2);
    return dir === folder && name.replace(/\.[^.]+$/, '') === stem;
  });
  if (!match) return undefined;
  const image = await getImage({ src: match[1].default, width: 144, height: 144, format: 'webp' });
  return image.src;
}

/** Everything the monitoring page renders or hands to the client: the monitor config plus the camera map and editor palettes. */
export async function loadMonitorPage(base: string) {
  const rooms = await loadFacility();
  const initialRoom = rooms.find((room) => room.id === INITIAL_ROOM) ?? rooms[0];
  if (!initialRoom) throw new Error('No rooms found in src/sim_assets/rooms/');

  const personnel = await getCollection('personnel', ({ data }) => !data.draft);
  const entities = await getCollection('entities', ({ data }) => !data.draft);

  const roster = (await Promise.all(personnel.map(async (entry) => {
    const id = entry.id.replace(/\.md$/, '');
    return toSimCharacter(entry, base, await thumbnail(id, entry.data.profileImage));
  }))).filter((character): character is SimCharacter => character !== null);

  const entityProfiles = await Promise.all(entities.map(async (entry) => {
    const id = entry.id.replace(/\.md$/, '');
    const image = await thumbnail(id, entry.data.profileImage);
    return { creature: toSimCreature(entry, base, image), impostor: toSimImpostor(entry, base, image) };
  }));

  const itemSources = assetUrls(itemImages, (stem) => `item:${stem}`);
  const itemTypes = await Promise.all(Object.keys(itemSources).map(async (asset) => ({
    type: asset, src: await itemPreview(asset.slice(5)),
  })));
  // Prop palette for the debug prop editor.
  const propTypes = await Promise.all((await listPropTypes()).map(async (type) => ({
    type, src: await propPreview(propTypeOf(type).asset),
  })));

  const config: MonitorConfig = {
    roster,
    creatureRoster: entityProfiles.flatMap(({ creature }) => creature ? [creature] : []),
    impostors: entityProfiles.flatMap(({ impostor }) => impostor ? [impostor] : []),
    rooms,
    initialRoom: initialRoom.id,
    itemArt: await loadItemArt(),
    assets: {
      ...await roomArtAssets(rooms, base),
      character: characterSheet.src,
      security: securitySheet.src,
      creature: creatureSheet.src,
      'missing-texture': missingTexture.src,
      ...assetUrls(propImages, (stem) => stem),
      ...itemSources,
      ...assetUrls(particleImages, particleAsset),
      ...assetUrls(remainsImages, (stem) => `remains:${stem}`),
    },
  };

  return {
    config,
    initialRoom,
    // One screen shape for every camera, chosen to leave the least empty space around the rooms.
    screenAspect: feedAspect(rooms),
    levels: cameraMapLevels(rooms),
    propTypes,
    itemTypes,
  };
}
