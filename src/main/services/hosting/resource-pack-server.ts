import http from 'http';
import fs from 'fs/promises';
import { constants } from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';

/** Only top-level ZIP resource packs may be served. Decode once, before validating. */
export function resolveResourcePackPath(root: string, requestUrl: string): string | null {
  try {
    const rawPath = requestUrl.split('?')[0];
    if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null;
    const filename = decodeURIComponent(rawPath.slice(1));
    if (!filename || !/\.zip$/i.test(filename) || filename.length > 255 ||
        /[\\/<>:"|?*\x00-\x1f]/.test(filename) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(filename) ||
        /[. ]$/.test(filename) || filename.trim() !== filename) return null;
    return path.join(path.resolve(root), filename);
  } catch {
    return null;
  }
}

export function createResourcePackHandler(packsDir: string): http.RequestListener {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }
    const packPath = resolveResourcePackPath(packsDir, req.url || '');
    if (!packPath) {
      res.writeHead(404);
      res.end();
      return;
    }
    let file: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const root = await fs.lstat(packsDir);
      if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('Invalid pack directory');
      const before = await fs.lstat(packPath);
      if (!before.isFile() || before.isSymbolicLink()) throw new Error('Invalid pack file');
      file = await fs.open(packPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = await file.stat();
      const realRoot = await fs.realpath(packsDir);
      const realFile = await fs.realpath(packPath);
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino ||
          path.relative(realRoot, path.dirname(realFile)) !== '') {
        throw new Error('Pack file changed or is outside the resource directory');
      }
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': stat.size,
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      await pipeline(file.createReadStream({ autoClose: false }), res);
    } catch {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(404);
        res.end();
      } else if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      if (file) await file.close().catch(() => {});
    }
  };
}

export class ResourcePackServer {
  private server: http.Server;
  private port: number = 24464;

  constructor(private packsDir: string) {
    this.server = http.createServer(createResourcePackHandler(this.packsDir));
  }

  start() {
    this.server.listen(this.port);
    console.log(`Resource pack server listening on port ${this.port}`);
  }

  getPackUrl(filename: string, ip: string) {
    return `http://${ip}:${this.port}/${encodeURIComponent(filename)}`;
  }
}
