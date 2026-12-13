import { writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import type { Plugin } from 'vite';

const MAX_BODY_BYTES = 256 * 1024;

export class SaveRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new SaveRequestError(413, 'Save data is too large.');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new SaveRequestError(400, 'Save data is not valid JSON.');
  }
}

function sameOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Shared dev-only JSON writes; only our own writes suppress the resulting page reload. */
export function devJsonSave(
  name: string,
  route: string,
  prepare: (data: unknown) => Promise<{ file: string; text: string }>,
): Plugin {
  const written = new Map<string, string>();
  return {
    name,
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(route, (request, response) => {
        const save = async () => {
          if (request.method !== 'PUT') throw new SaveRequestError(405, 'Use PUT.');
          if (!sameOrigin(request)) throw new SaveRequestError(403, 'Saving is only allowed from the editor page.');
          if (!request.headers['content-type']?.startsWith('application/json')) throw new SaveRequestError(415, 'Send JSON.');
          const { file, text } = await prepare(await readJson(request));
          written.set(file, text);
          await writeFile(file, text);
          response.statusCode = 204;
          response.end();
        };
        void save().catch((error: unknown) => {
          response.statusCode = error instanceof SaveRequestError ? error.status : 500;
          response.setHeader('Content-Type', 'text/plain; charset=utf-8');
          response.end(error instanceof Error ? error.message : String(error));
        });
      });
    },
    async handleHotUpdate({ file, read }) {
      if (written.has(file) && await read() === written.get(file)) return [];
    },
  };
}
