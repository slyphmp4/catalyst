import fs from "fs/promises";
import path from "path";
import { renameWithoutOverwrite } from "./safety";

type Rename = (source: string, destination: string) => Promise<void>;

export class RestoreRollbackError extends Error {
  constructor(message: string, public readonly rollbackIncomplete: boolean) { super(message); }
}

/**
 * Keep the previous server files until every staged entry has been installed.
 * Both temporary directories must be siblings of the server on the same filesystem.
 * On rollback failure, retain the original files in recoveryPath for manual recovery.
 */
export async function replaceServerFiles(
  serverPath: string,
  stagingPath: string,
  recoveryPath: string,
  preservedDirectory: string,
  rename: Rename = renameWithoutOverwrite,
): Promise<void> {
  const isPreserved = (name: string) => name.toLowerCase() === preservedDirectory.toLowerCase();
  const staged = await fs.readdir(stagingPath);
  if (!staged.length || staged.some(isPreserved)) {
    throw new Error("Backup is empty or contains the reserved backup directory");
  }

  const original = (await fs.readdir(serverPath)).filter(name => !isPreserved(name));
  const saved: string[] = [];
  const installed: string[] = [];
  try {
    for (const name of original) {
      await rename(path.join(serverPath, name), path.join(recoveryPath, name));
      saved.push(name);
    }
    for (const name of staged) {
      await rename(path.join(stagingPath, name), path.join(serverPath, name));
      installed.push(name);
    }
  } catch (error) {
    const failures: string[] = [];
    for (const name of installed.reverse()) {
      try {
        await rename(path.join(serverPath, name), path.join(stagingPath, name));
      } catch {
        failures.push(name);
      }
    }
    for (const name of saved.reverse()) {
      try {
        // Never overwrite an installed file if its rollback failed.
        try {
          await fs.lstat(path.join(serverPath, name));
          throw new Error("Rollback destination already exists");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        await rename(path.join(recoveryPath, name), path.join(serverPath, name));
      } catch {
        failures.push(name);
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    if (failures.length) {
      throw new RestoreRollbackError(`Restore failed: ${message}. Rollback incomplete; original files retained at ${recoveryPath}`, true);
    }
    throw new RestoreRollbackError(`Restore failed; original server restored: ${message}`, false);
  }
}
