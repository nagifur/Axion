// Dev-server endpoint behind the prop editor's "Save to file": writes collision areas to
// src/sim_assets/props/collisions.json. Never part of a build.

import { writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';
import { COLLISIONS_FILE, COLLISIONS_SAVE_PATH, formatCollisions, parseCollisions } from './propCollisions.ts';

/** Generous for a few hundred prop types; anything larger is not a collision data file. */
const MAX_BODY_BYTES = 256 * 1024;

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'Collision data is too large.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Only the editor page itself may save: other sites open in the browser cannot write files. */
function sameOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function propCollisionsDevSave(root = process.cwd()): Plugin {
  // Vite reports changed files with forward slashes on every platform.
  const file = path.resolve(root, COLLISIONS_FILE).split(path.sep).join('/');
  /** What this endpoint last wrote, so the resulting file change doesn't reload the editor. */
  let written: string | null = null;

  const save = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      if (request.method !== 'PUT') throw new RequestError(405, 'Use PUT.');
      if (!sameOrigin(request)) throw new RequestError(403, 'Saving is only allowed from the editor page.');
      if (!request.headers['content-type']?.startsWith('application/json')) throw new RequestError(415, 'Send JSON.');
      let data: unknown;
      try {
        data = JSON.parse(await readBody(request));
      } catch (error) {
        if (error instanceof RequestError) throw error;
        throw new RequestError(400, 'Collision data is not valid JSON.');
      }
      const text = formatCollisions(parseCollisions(data));
      written = text;
      await writeFile(file, text);
      response.statusCode = 204;
      response.end();
    } catch (error) {
      response.statusCode = error instanceof RequestError ? error.status : 400;
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.end(error instanceof Error ? error.message : String(error));
    }
  };

  return {
    name: 'axion:prop-collisions-dev-save',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(COLLISIONS_SAVE_PATH, (request, response) => void save(request, response));
    },
    async handleHotUpdate({ file: changed, read }) {
      // The running editor already has these collisions; edits made outside it still reload.
      if (changed === file && written !== null && await read() === written) return [];
    },
  };
}
