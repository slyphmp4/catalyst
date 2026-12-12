import fs from "fs/promises";
import path from "path";
import { createReadStream, createWriteStream } from "fs";
import { Readable, Transform, Writable } from "stream";
import { pipeline } from "stream/promises";
import { createGunzip } from "zlib";
import { isPathWithin, sanitizeDownloadFileName } from "./safety";

type TarHeader = { name: string; type: string; size: number; mode?: number; linkname?: string };
type TarEntry = Readable & { header: TarHeader };
// tar-stream is already used by the application's archiver dependency; declare it directly.
const tar = require("tar-stream") as { extract(): Writable & AsyncIterable<TarEntry> };
const MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
const EXTRACTION_TIMEOUT_MS = 5 * 60 * 1000;

function entryPath(root: string, name: string): string {
  if (typeof name !== "string" || name.includes("\\") || path.posix.isAbsolute(name) ||
      path.win32.isAbsolute(name)) throw new Error("Unsafe runtime archive path");
  const parts = name.split("/").filter(part => part && part !== ".");
  if (!parts.length) return root;
  for (const part of parts) sanitizeDownloadFileName(part);
  const target = path.join(root, ...parts);
  if (!isPathWithin(target, root)) throw new Error("Unsafe runtime archive path");
  return target;
}

function resolveLink(root: string, destination: string, name: string, hard: boolean): string {
  if (!name || name.includes("\\") || name.includes("\0") ||
      path.posix.isAbsolute(name) || path.win32.isAbsolute(name) || /^[a-z]:/i.test(name)) {
    throw new Error("Unsafe runtime archive link");
  }
  for (const part of name.split("/")) {
    if (part && part !== "." && part !== "..") sanitizeDownloadFileName(part);
  }
  const target = path.resolve(hard ? root : path.dirname(destination), name);
  if (target === root || !isPathWithin(target, root)) throw new Error("Unsafe runtime archive link");
  return target;
}

/** Extract a gzip TAR into an empty private directory; links are validated and created last. */
export async function extractRuntimeTar(archivePath: string, directory: string): Promise<void> {
  const root = path.resolve(directory);
  const rootInfo = await fs.lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await fs.readdir(root)).length) {
    throw new Error("Runtime extraction requires an empty regular directory");
  }
  const source = await fs.lstat(archivePath);
  if (!source.isFile() || source.isSymbolicLink() || source.size > MAX_UNCOMPRESSED_BYTES) {
    throw new Error("Invalid runtime archive");
  }

  const signal = AbortSignal.timeout(EXTRACTION_TIMEOUT_MS);
  let bytes = 0;
  let count = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_UNCOMPRESSED_BYTES) callback(new Error("Runtime archive exceeds extraction limit"));
      else callback(null, chunk);
    }
  });
  const extract = tar.extract();
  const links: Array<{ destination: string; target: string; hard: boolean }> = [];
  const linkNames = new Set<string>();
  const input = pipeline(createReadStream(archivePath), createGunzip(), limit, extract, { signal });
  // Attach a rejection handler immediately; the iterator may still be processing an entry.
  void input.catch(() => {});
  try {
    for await (const entry of extract) {
      if (signal.aborted) throw signal.reason;
      if (++count > MAX_ENTRIES) throw new Error("Runtime archive has too many entries");
      const header = entry.header;
      if (!Number.isSafeInteger(header.size) || header.size < 0 || header.size > MAX_UNCOMPRESSED_BYTES) {
        throw new Error("Invalid runtime archive entry size");
      }
      const destination = entryPath(root, header.name);
      if (destination === root && header.type !== "directory") throw new Error("Invalid runtime archive root entry");

      if (header.type === "directory") {
        await fs.mkdir(destination, { recursive: true, mode: 0o755 });
        entry.resume();
      } else if (header.type === "file") {
        await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o755 });
        await pipeline(entry, createWriteStream(destination, { flags: "wx", mode: (header.mode ?? 0o644) & 0o777 }), { signal });
      } else if (header.type === "symlink" || header.type === "link") {
        if (linkNames.has(destination)) throw new Error("Duplicate runtime archive link");
        linkNames.add(destination);
        const hard = header.type === "link";
        links.push({ destination, target: resolveLink(root, destination, header.linkname ?? "", hard), hard });
        entry.resume();
      } else {
        throw new Error("Unsupported runtime archive entry: " + header.type);
      }
    }
    await input;
    if (!count) throw new Error("Empty runtime archive");

    // Validate all targets before any symbolic link exists. Only direct, materialized targets are allowed.
    for (const link of links) {
      const info = await fs.lstat(link.target);
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) || (link.hard && !info.isFile())) {
        throw new Error("Invalid runtime archive link target");
      }
      await fs.mkdir(path.dirname(link.destination), { recursive: true, mode: 0o755 });
    }
    for (const link of links) {
      if (link.hard) await fs.link(link.target, link.destination);
      else await fs.symlink(path.relative(path.dirname(link.destination), link.target), link.destination);
    }
  } catch (error) {
    extract.destroy(error instanceof Error ? error : new Error(String(error)));
    await input.catch(() => {});
    throw error;
  }
}
