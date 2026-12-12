import fs from "fs/promises";
import { createWriteStream } from "fs";
import path from "path";
import { EventEmitter } from "events";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { assertRegularServerFile, sanitizeDownloadFileName } from "./safety";

type Entry = { fileName: string; uncompressedSize: number; crc32: number; externalFileAttributes: number; generalPurposeBitFlag: number };
type ZipFile = EventEmitter & {
  entryCount: number; readEntry(): void; close(): void;
  openReadStream(entry: Entry, callback: (error: Error | null, stream: Readable) => void): void;
};
const yauzl = require("yauzl") as {
  open(file: string, options: { lazyEntries: boolean; autoClose: boolean; validateEntrySizes: boolean; strictFileNames: boolean },
    callback: (error: Error | null, zip: ZipFile) => void): void;
};
const crc = require("buffer-crc32") as { unsigned(buffer: Buffer, previous?: number): number };
const MAX_ENTRIES = 250_000;
const MAX_ENTRY_BYTES = 32 * 1024 ** 3;
const MAX_TOTAL_BYTES = 128 * 1024 ** 3;

function openZip(file: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => error ? reject(error) : resolve(zip));
  });
}

function nextEntry(zip: ZipFile): Promise<Entry | null> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { zip.off("entry", onEntry); zip.off("end", onEnd); zip.off("error", onError); };
    const onEntry = (entry: Entry) => { cleanup(); resolve(entry); };
    const onEnd = () => { cleanup(); resolve(null); };
    const onError = (error: Error) => { cleanup(); reject(error); };
    zip.once("entry", onEntry);
    zip.once("end", onEnd);
    zip.once("error", onError);
    try { zip.readEntry(); } catch (error) { cleanup(); reject(error); }
  });
}

function readEntry(zip: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream));
  });
}

/** Stream and validate each ZIP entry into an empty staging directory, never into live server data. */
export async function extractBackupArchive(archivePath: string, directory: string, reservedName: string | null = "backups",
  limits = { maxEntries: MAX_ENTRIES, maxEntryBytes: MAX_ENTRY_BYTES, maxTotalBytes: MAX_TOTAL_BYTES }): Promise<void> {
  const root = path.resolve(directory);
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink() || (await fs.readdir(root)).length) {
    throw new Error("Restore requires an empty regular staging directory");
  }
  await assertRegularServerFile(archivePath);
  const zip = await openZip(archivePath);
  let stream: Readable | undefined;
  let failure: Error | undefined;
  const onError = (error: Error) => { failure = error; stream?.destroy(error); };
  zip.on("error", onError);
  const seen = new Set<string>();
  const nodes = new Map<string, { spelling: string; directory: boolean }>();
  let total = 0;
  let files = 0;
  try {
    if (!Number.isSafeInteger(zip.entryCount) || zip.entryCount > limits.maxEntries) throw new Error("Backup contains too many entries");
    while (true) {
      if (failure) throw failure;
      const entry = await nextEntry(zip);
      if (!entry) break;
      const name = entry.fileName;
      const isDirectory = name.endsWith("/");
      const parts = (isDirectory ? name.slice(0, -1) : name).split("/");
      if (!name || name.includes("\\") || path.posix.isAbsolute(name) || path.win32.isAbsolute(name) ||
          (reservedName !== null && parts[0]?.toLowerCase() === reservedName.toLowerCase())) throw new Error("Unsafe backup entry: " + name);
      for (const part of parts) sanitizeDownloadFileName(part);
      const unixType = (entry.externalFileAttributes >>> 16) & 0xf000;
      if ((unixType !== 0 && unixType !== (isDirectory ? 0x4000 : 0x8000)) || (entry.generalPurposeBitFlag & 1)) {
        throw new Error("Unsupported backup entry: " + name);
      }
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
          entry.uncompressedSize > limits.maxEntryBytes || (isDirectory && entry.uncompressedSize !== 0)) {
        throw new Error("Invalid backup entry size: " + name);
      }
      total += entry.uncompressedSize;
      if (total > limits.maxTotalBytes) throw new Error("Backup exceeds restore size limit");

      const key = parts.join("/").toLowerCase();
      if (seen.has(key)) throw new Error("Duplicate backup entry: " + name);
      seen.add(key);
      // Reject file/directory and case collisions, including implicit parent directories.
      for (let i = 1; i <= parts.length; i++) {
        const spelling = parts.slice(0, i).join("/");
        const normalized = spelling.toLowerCase();
        const directory = i < parts.length || isDirectory;
        const previous = nodes.get(normalized);
        if (previous && (previous.spelling !== spelling || previous.directory !== directory)) {
          throw new Error("Conflicting backup path: " + name);
        }
        nodes.set(normalized, { spelling, directory });
      }
      const target = path.join(root, ...parts);
      if (isDirectory) {
        await fs.mkdir(target, { recursive: true });
        continue;
      }

      await fs.mkdir(path.dirname(target), { recursive: true });
      stream = await readEntry(zip, entry);
      let count = 0;
      let checksum = 0;
      const verify = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          count += chunk.length;
          if (count > entry.uncompressedSize) { callback(new Error("Backup entry size mismatch: " + name)); return; }
          checksum = crc.unsigned(chunk, checksum);
          callback(null, chunk);
        },
        flush(callback) {
          if (count !== entry.uncompressedSize || checksum !== (entry.crc32 >>> 0)) {
            callback(new Error("Backup CRC or size mismatch: " + name));
          } else callback();
        }
      });
      await pipeline(stream, verify, createWriteStream(target, { flags: "wx" }));
      stream = undefined;
      files++;
    }
    if (failure) throw failure;
    if (!files) throw new Error("Backup contains no files");
  } finally {
    stream?.destroy();
    zip.close();
  }
}
