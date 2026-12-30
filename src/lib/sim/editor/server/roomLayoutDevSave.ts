import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { devJsonSave, SaveRequestError } from './devJsonSave.ts';
import { NavMapError } from '../../rooms/navMap.ts';
import { ROOM_LAYOUT_SAVE_PATH } from '../propEditor.ts';
import { validateRoomLayout } from '../../rooms/roomLoader.ts';

export function roomLayoutDevSave(root = process.cwd()) {
  const assets = path.resolve(root, 'src/sim_assets');
  return devJsonSave('axion:room-layout-dev-save', ROOM_LAYOUT_SAVE_PATH, async (data) => {
    if (!data || typeof data !== 'object' || !('room' in data) || typeof data.room !== 'string' ||
      !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(data.room) || !('layout' in data) ||
      !data.layout || typeof data.layout !== 'object' || !('props' in data.layout) || !('items' in data.layout) ||
      !Array.isArray(data.layout.props) || !Array.isArray(data.layout.items)) {
      throw new SaveRequestError(400, 'Send a room folder name and a layout with props and items arrays.');
    }
    const layout = { props: data.layout.props, items: data.layout.items };
    for (const [kind, entries] of Object.entries(layout)) {
      const allowed = kind === 'props'
        ? ['type', 'x', 'y', 'flip', 'layer', 'interactionSide', 'on', 'broken'] : ['type', 'x', 'y', 'flip'];
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          Object.keys(entry).some((key) => !allowed.includes(key))) {
          throw new SaveRequestError(400, `Invalid ${kind} entry or unsupported property.`);
        }
      }
    }
    const rooms = await realpath(path.join(assets, 'rooms'));
    let file: string;
    try {
      file = await realpath(path.join(rooms, data.room, 'room.json'));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new SaveRequestError(404, `No room.json for "${data.room}".`);
      }
      throw error;
    }
    if (!file.startsWith(`${rooms}${path.sep}`)) throw new SaveRequestError(403, 'Room file is outside the rooms directory.');
    try {
      await validateRoomLayout(data.room, layout, assets);
    } catch (error) {
      if (error instanceof NavMapError) throw new SaveRequestError(400, error.message);
      throw error;
    }
    const room: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!room || typeof room !== 'object' || Array.isArray(room)) throw new Error('room.json must contain an object.');
    const text = `${JSON.stringify({ ...room, ...layout }, null, 2)}\n`;
    return { file: file.split(path.sep).join('/'), text };
  });
}
