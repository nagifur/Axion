import path from 'node:path';
import { devJsonSave, SaveRequestError } from './devJsonSave.ts';
import { COLLISIONS_FILE, COLLISIONS_SAVE_PATH, formatCollisions, parseCollisions } from '../../props/propCollisions.ts';

export function propCollisionsDevSave(root = process.cwd()) {
  const file = path.resolve(root, COLLISIONS_FILE).split(path.sep).join('/');
  return devJsonSave('axion:prop-collisions-dev-save', COLLISIONS_SAVE_PATH, async (data) => {
    try {
      return { file, text: formatCollisions(parseCollisions(data)) };
    } catch (error) {
      throw new SaveRequestError(400, error instanceof Error ? error.message : String(error));
    }
  });
}
