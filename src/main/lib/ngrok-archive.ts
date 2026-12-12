import fs from "fs/promises";
import path from "path";
import AdmZip from "adm-zip";
import { sanitizeDownloadFileName } from "./safety";

const MAX_BINARY_BYTES = 128 * 1024 * 1024;

/** Publish only the expected executable, never extract arbitrary archive paths or invoke a shell. */
export async function installNgrokArchive(
  archivePath: string,
  directory: string,
  binaryName: string
): Promise<void> {
  const name = sanitizeDownloadFileName(binaryName);
  if (name !== "ngrok" && name !== "ngrok.exe") throw new Error("Unexpected ngrok binary name");
  const root = path.resolve(directory);
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Unsafe ngrok installation directory");
  const archiveStat = await fs.lstat(archivePath);
  if (!archiveStat.isFile() || archiveStat.isSymbolicLink() || archiveStat.size > MAX_BINARY_BYTES) {
    throw new Error("Invalid ngrok archive");
  }
  const zip = new AdmZip(archivePath);
  const matches = zip.getEntries().filter(entry => entry.entryName === name);
  if (matches.length !== 1) throw new Error("Archive must contain exactly one expected ngrok binary");
  const entry = matches[0];
  const unixType = (entry.attr >>> 16) & 0xf000;
  if (entry.isDirectory || (unixType !== 0 && unixType !== 0x8000) ||
      entry.header.size <= 0 || entry.header.size > MAX_BINARY_BYTES) {
    throw new Error("Invalid ngrok binary entry");
  }
  const data = entry.getData();
  if (data.length !== entry.header.size || data.length > MAX_BINARY_BYTES) throw new Error("Invalid ngrok binary size");

  const temporary = await fs.mkdtemp(path.join(root, ".ngrok-install-"));
  try {
    const staged = path.join(temporary, name);
    await fs.writeFile(staged, data, { flag: "wx", mode: 0o755 });
    if (process.platform !== "win32") await fs.chmod(staged, 0o755);
    await fs.copyFile(staged, path.join(root, name), fs.constants.COPYFILE_EXCL);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true }).catch(error => {
      console.warn("Could not remove ngrok staging directory:", error);
    });
  }
}
