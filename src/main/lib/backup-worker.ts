/** Worker thread: produce a staged backup, never publish or remove the final archive. */
import { parentPort, workerData } from "worker_threads";
import path from "path";
import { createBackupArchive } from "./backup-archive";

type WorkerData = { serverPath: string; zipPath: string; excludeDir: string };

async function runBackup(): Promise<void> {
  const { serverPath, zipPath, excludeDir } = workerData as WorkerData;
  try {
    const result = await createBackupArchive(serverPath, zipPath, path.basename(excludeDir),
      progress => parentPort?.postMessage({ type: "progress", data: progress }));
    parentPort?.postMessage({ type: "complete", data: result });
  } catch (error) {
    parentPort?.postMessage({ type: "error", data: { message: error instanceof Error ? error.message : String(error) } });
    process.exitCode = 1;
  }
}
void runBackup();
