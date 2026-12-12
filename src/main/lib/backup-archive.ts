import fs from "fs";
import path from "path";
import archiver from "archiver";
import { pipeline } from "stream/promises";
import { sanitizeDownloadFileName } from "./safety";

type Entry = { source: string; name: string; directory: boolean; size: number };
type Progress = { percent: number; stage: string; processedFiles?: number; totalFiles?: number; processedSize?: number; totalSize?: number };

/** Fail closed: unreadable, linked or special files are not silently omitted. */
function collect(root: string, reservedName: string): Entry[] {
  const entries: Entry[] = [];
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Invalid backup source directory");
  function visit(directory: string) {
    for (const name of fs.readdirSync(directory)) {
      if (directory === root && name.toLowerCase() === reservedName.toLowerCase()) continue;
      sanitizeDownloadFileName(name);
      const source = path.join(directory, name);
      const stat = fs.lstatSync(source);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))) {
        throw new Error("Cannot back up linked or special file: " + source);
      }
      entries.push({ source, name: path.relative(root, source).split(path.sep).join("/"), directory: stat.isDirectory(), size: stat.isFile() ? stat.size : 0 });
      if (stat.isDirectory()) visit(source);
    }
  }
  visit(root);
  return entries;
}

/** Write only to an exclusive staging file; caller publishes after worker exit. */
export async function createBackupArchive(serverPath: string, outputPath: string, reservedName: string, report: (progress: Progress) => void = () => {}) {
  const root = path.resolve(serverPath);
  report({ percent: 0, stage: "calculating" });
  const entries = collect(root, reservedName);
  const files = entries.filter(entry => !entry.directory);
  if (!files.length) throw new Error("Server contains no files to back up");
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  const totalFiles = files.length;
  const output = fs.createWriteStream(outputPath, { flags: "wx" });
  const archive = archiver("zip", { zlib: { level: 1 } });
  // Missing files and other warnings are fatal: an incomplete ZIP is not a successful backup.
  archive.on("warning", error => archive.destroy(error));
  const finished = pipeline(archive, output);
  void finished.catch(() => {});
  let lastPercent = 0;
  let processedFiles = 0;
  archive.on("entry", entry => {
    if (entry.type !== "directory") processedFiles++;
  });
  archive.on("progress", progress => {
    const processedSize = progress.fs.processedBytes;
    const percent = totalSize > 0 ? Math.min(95, Math.floor(processedSize / totalSize * 95)) : 5;
    if (percent >= lastPercent + 2 || percent >= 95) {
      lastPercent = percent;
      report({ percent, stage: "archiving", processedFiles, totalFiles, processedSize, totalSize });
    }
  });
  try {
    report({ percent: 5, stage: "archiving", processedFiles: 0, totalFiles, totalSize });
    for (const entry of entries) {
      // Recheck the entry before queueing. Concurrent external writes still cannot be made snapshot-atomic.
      const current = fs.lstatSync(entry.source);
      if (current.isSymbolicLink() || (entry.directory ? !current.isDirectory() : !current.isFile() || current.nlink > 1)) {
        throw new Error("Backup source changed: " + entry.source);
      }
      if (entry.directory) archive.append(Buffer.alloc(0), { name: entry.name + "/", type: "directory" });
      else archive.file(entry.source, { name: entry.name });
    }
    await Promise.all([archive.finalize(), finished]);
    if (processedFiles !== totalFiles) throw new Error("Backup did not include every file");
    const stat = await fs.promises.stat(outputPath);
    return { size: stat.size, processedFiles, totalFiles };
  } catch (error) {
    archive.destroy(error instanceof Error ? error : new Error(String(error)));
    output.destroy();
    await finished.catch(() => {});
    throw error;
  }
}
