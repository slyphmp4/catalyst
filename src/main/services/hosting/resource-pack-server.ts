import http from 'http';
import fs from 'fs/promises';
import { constants } from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { sanitizeDownloadFileName, resolveSafeServerPath } from '../../lib/safety';

/** Only top-level ZIP resource packs may be served. Decode once, before validating. */
export function resolveResourcePackPath(root: string, requestUrl: string): string | null {
  try {
    const rawPath = requestUrl.split('?')[0];
    if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null;
    const filename = decodeURIComponent(rawPath.slice(1));
    if (!/\.zip$/i.test(filename) || filename.includes('/') || filename.includes('\\')) return null;
    return resolveSafeServerPath(root, sanitizeDownloadFileName(filename));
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
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new Error('Invalid pack file');
      // O_NONBLOCK prevents a swapped FIFO from indefinitely blocking open on Unix.
      file = await fs.open(packPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const stat = await file.stat();
      const realRoot = await fs.realpath(packsDir);
      const realFile = await fs.realpath(packPath);
      const after = await fs.lstat(packPath);
      const rootAfter = await fs.lstat(packsDir);
      if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino ||
          !after.isFile() || after.isSymbolicLink() || after.nlink !== 1 ||
          after.dev !== stat.dev || after.ino !== stat.ino ||
          !rootAfter.isDirectory() || rootAfter.isSymbolicLink() ||
          rootAfter.dev !== root.dev || rootAfter.ino !== root.ino ||
          path.relative(realRoot, path.dirname(realFile)) !== '') {
        throw new Error('Pack file changed or is outside the resource directory');
      }
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': stat.size,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });
      if (req.method === 'HEAD' || stat.size === 0) {
        res.end();
        return;
      }
      // Limit the response to the size advertised in Content-Length even if a writer appends.
      await pipeline(file.createReadStream({ autoClose: true, start: 0, end: stat.size - 1 }), res);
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
    this.server = http.createServer({
      requestTimeout: 30_000,
      headersTimeout: 15_000,
      keepAliveTimeout: 5_000,
      maxHeaderSize: 16 * 1024
    }, createResourcePackHandler(this.packsDir));
    this.server.setTimeout(60_000, socket => socket.destroy());
  }

  start() {
    this.server.listen(this.port);
    console.log(`Resource pack server listening on port ${this.port}`);
  }

  getPackUrl(filename: string, ip: string) {
    const safeName = sanitizeDownloadFileName(filename);
    if (!/\.zip$/i.test(safeName)) throw new Error('Resource pack must be a ZIP file');
    const host = ip.includes(':') && !ip.startsWith('[') ? '[' + ip + ']' : ip;
    return `http://${host}:${this.port}/${encodeURIComponent(safeName)}`;
  }
}
