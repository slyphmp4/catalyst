import fs from "fs/promises";
import path from "path";
import { createHash } from "crypto";
import { resolveSafeServerPath } from "./safety";

function markerPath(serverPath: string): string {
  const root = resolveSafeServerPath(serverPath, ".", { allowRoot: true });
  // Keep the journal outside the editable/restored server tree. The hash avoids
  // collisions between servers sharing a parent and excessively long filenames.
  const key = createHash("sha256").update(path.basename(root).toLowerCase()).digest("hex");
  return path.join(path.dirname(root), ".catalyst-restore-pending-" + key + ".json");
}

/** Fail closed after an interrupted or incomplete restore. Never automatically discard recovery data. */
export async function assertNoPendingRestore(serverPath: string): Promise<void> {
  const marker = markerPath(serverPath);
  try {
    await fs.lstat(marker);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error("Unfinished server restore. Inspect recovery data and " + marker + " before restarting or modifying backups.");
}

export async function markRestorePending(serverPath: string, stagingPath: string, recoveryPath: string): Promise<string> {
  const marker = markerPath(serverPath);
  const handle = await fs.open(marker, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify({ version: 1, serverPath, stagingPath, recoveryPath, createdAt: new Date().toISOString() }, null, 2));
    await handle.sync();
  } finally { await handle.close(); }
  return marker;
}

export async function clearPendingRestore(marker: string): Promise<void> {
  await fs.unlink(marker);
}
