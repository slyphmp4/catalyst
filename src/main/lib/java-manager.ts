import { app } from "electron";
import path from "path";
import fs from "fs/promises";
import { existsSync } from "fs";
import { execFile, execFileSync } from "child_process";
import { renameWithoutOverwrite } from "./safety";
import { downloadRuntimeArchive } from "./runtime-download";
import { extractBackupArchive } from "./backup-extract";
import { extractRuntimeTar } from "./runtime-tar";

const RUNTIMES_DIR = path.join(app.getPath("userData"), "runtimes");


export { getRequiredJavaVersion } from "./java-requirements";
import { createRuntimeInstallCoordinator, type RuntimeProgress } from "./runtime-install-coordinator";
const coordinateInstall = createRuntimeInstallCoordinator();

function getPlatformString(): string {
  switch (process.platform) {
    case "win32": return "windows";
    case "darwin": return "mac";
    case "linux": return "linux";
    default: throw new Error("Unsupported Java runtime platform: " + process.platform);
  }
}

function getArchString(): string {
  const arch = process.arch;
  if (arch === "x64") return "x64";
  if (arch === "arm64") return "aarch64";
  throw new Error("Unsupported Java runtime architecture: " + arch);
}

/**
 * Tests if a Java executable works and returns its major version.
 */
export async function getJavaVersion(javaPath: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(javaPath, ["-version"], { timeout: 10000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) return resolve(null);
      resolve(parseJavaVersion(stderr + "\n" + stdout));
    });
  });
}

function parseJavaVersion(versionStr: string): number | null {
  // openjdk version "21.0.2" ...
  // java version "1.8.0_202"
  const match = versionStr.match(/version "(\d+)/);
  if (match) {
    let v = parseInt(match[1]);
    if (v === 1) {
      const secondaryMatch = versionStr.match(/version "1\.(\d+)/);
      if (secondaryMatch) v = parseInt(secondaryMatch[1]);
    }
    return v;
  }
  return null;
}

/**
 * Scan common installation paths for Java runtimes.
 */
export async function discoverInstalledJavas(): Promise<Array<{ path: string; version: number }>> {
  const found: Array<{ path: string; version: number }> = [];
  const searchPaths = new Set<string>();

  // 1. Check JAVA_HOME
  if (process.env.JAVA_HOME) {
    searchPaths.add(path.join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java"));
  }

  // 2. Check system PATH
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const pathOutput = execFileSync(whichCmd, ["java"]).toString().trim().split(/\r?\n/);
    for (const p of pathOutput) {
        if (p) searchPaths.add(p);
    }
  } catch {}

  // 3. Platform specific common paths
  const platformPaths: string[] = [];
  if (process.platform === "win32") {
    const programFiles = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean) as string[];
    const localApps = process.env.LOCALAPPDATA;
    
    for (const pf of programFiles) {
        platformPaths.push(path.join(pf, "Java"));
        platformPaths.push(path.join(pf, "Eclipse Foundation"));
        platformPaths.push(path.join(pf, "AdoptOpenJDK"));
        platformPaths.push(path.join(pf, "Amazon Corretto"));
        platformPaths.push(path.join(pf, "BellSoft"));
        platformPaths.push(path.join(pf, "Zulu"));
    }
    if (localApps) {
        platformPaths.push(path.join(localApps, "Programs", "Eclipse Foundation"));
    }
  } else if (process.platform === "darwin") {
    platformPaths.push("/Library/Java/JavaVirtualMachines");
    platformPaths.push("/System/Library/Java/JavaVirtualMachines");
  } else if (process.platform === "linux") {
    platformPaths.push("/usr/lib/jvm");
    platformPaths.push("/usr/java");
  }

  const discoveredBins = new Set<string>();
  for (const basePath of platformPaths) {
    try {
      if (existsSync(basePath)) {
        await findJavaBinaries(basePath, discoveredBins, 0);
      }
    } catch {}
  }

  const allPossiblePaths = new Set([...searchPaths, ...discoveredBins]);

  for (const javaPath of allPossiblePaths) {
    const version = await getJavaVersion(javaPath);
    if (version) {
      found.push({ path: javaPath, version });
    }
  }

  // Add catalyst-managed runtimes
  if (existsSync(RUNTIMES_DIR)) {
    try {
        const root = await fs.lstat(RUNTIMES_DIR);
        if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("Unsafe runtime directory");
        const runtimes = await fs.readdir(RUNTIMES_DIR);
        for (const r of runtimes) {
            if (!/^java-\d+$/.test(r)) continue;
            const rPath = path.join(RUNTIMES_DIR, r);
            const info = await fs.lstat(rPath);
            if (!info.isDirectory() || info.isSymbolicLink()) continue;
            const jdkHome = await findJdkHome(rPath);
            if (jdkHome) {
                const bin = path.join(jdkHome, "bin", process.platform === "win32" ? "java.exe" : "java");
                const version = await getJavaVersion(bin);
                if (version) found.push({ path: bin, version });
            }
        }
    } catch {}
  }

  // De-duplicate by path
  const unique = Array.from(new Map(found.map(j => [j.path, j])).values());
  return unique.sort((a, b) => b.version - a.version);
}

async function findJavaBinaries(dir: string, found: Set<string>, depth: number) {
  if (depth > 4) return;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await findJavaBinaries(fullPath, found, depth + 1);
      } else if (entry.isFile() && (entry.name === "java" || entry.name === "java.exe")) {
        // Only consider if in a bin directory or similar
        if (fullPath.toLowerCase().includes("bin")) {
            found.add(fullPath);
        }
      }
    }
  } catch {}
}

function extractArchive(archivePath: string, destDir: string): Promise<void> {
  if (process.platform === "win32") {
    return extractBackupArchive(archivePath, destDir, null, {
      maxEntries: 100_000, maxEntryBytes: 2 * 1024 ** 3, maxTotalBytes: 2 * 1024 ** 3
    });
  }
  return extractRuntimeTar(archivePath, destDir);
}

async function findJdkHome(dir: string): Promise<string | null> {
  const executableName = process.platform === "win32" ? "java.exe" : "java";
  try {
    const binDir = path.join(dir, "bin");
    const candidate = path.join(binDir, executableName);
    try {
      await fs.access(candidate);
      return dir;
    } catch {}

    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const found = await findJdkHome(path.join(dir, entry.name));
        if (found) return found;
      }
    }
  } catch {}
  return null;
}

/**
 * Downloads and sets up the required Java runtime if no suitable version is found locally.
 */
export function ensureJavaInstalled(version: number, onProgress?: RuntimeProgress): Promise<string> {
  if (!Number.isInteger(version) || version < 8 || version > 100) {
    return Promise.reject(new Error("Invalid Java runtime version"));
  }
  return coordinateInstall(version, report => installJavaRuntime(version, report), onProgress);
}

async function installJavaRuntime(version: number, onProgress: RuntimeProgress): Promise<string> {
  // 1. Discover existing javas first
  if (onProgress) onProgress('discovering', 0);
  const installed = await discoverInstalledJavas();
  
  // Find a compatible version (exact or higher within reasonable limits)
  // For Java 8, we want 8. For 17, 17 or 21. For 21, 21.
  const bestMatch = installed.find(j => j.version === version) ??
    (version > 8 && version < 21
      ? installed.filter(j => j.version > version && j.version <= 21).sort((a, b) => a.version - b.version)[0]
      : undefined);

  if (bestMatch) {
    if (onProgress) onProgress('discovering', 100);
    console.log(`[java-manager] Found suitable local Java ${bestMatch.version} at ${bestMatch.path}`);
    return bestMatch.path;
  }

  return installManagedJavaRuntime(version, RUNTIMES_DIR, onProgress);
}

/** Install an exact Java major in the managed runtime directory, without consulting system Java. */
export async function installManagedJavaRuntime(version: number, runtimeDirectory: string, onProgress: RuntimeProgress = () => {}): Promise<string> {
  if (!Number.isInteger(version) || version < 8 || version > 100) throw new Error("Invalid Java runtime version");
  const runtimePath = path.join(runtimeDirectory, "java-" + version);
  const executableName = process.platform === "win32" ? "java.exe" : "java";
  let staging: string | undefined;
  let preserve = false;
  try {
    await fs.mkdir(runtimeDirectory, { recursive: true });
    const root = await fs.lstat(runtimeDirectory);
    if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("Unsafe runtime directory");
    const existing = await fs.lstat(runtimePath).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("Unsafe existing managed runtime");
      const home = await findJdkHome(runtimePath);
      if (home) {
        const bin = path.join(home, "bin", executableName);
        if (await getJavaVersion(bin) === version) {
          onProgress("discovering", 100);
          return bin;
        }
      }
    }
    // Install privately; discovery ignores directories that are not named java-N.
    staging = await fs.mkdtemp(path.join(runtimeDirectory, ".install-java-" + version + "-"));
    const archivePath = path.join(staging, process.platform === "win32" ? "runtime.zip" : "runtime.tar.gz");
    const extracted = path.join(staging, "extracted");
    await fs.mkdir(extracted);
    onProgress("downloading", 0, 0, 0);
    await downloadRuntimeArchive(version, getPlatformString(), getArchString(), archivePath, (downloaded, total) => {
      onProgress("downloading", total ? Math.min(100, downloaded / total * 100) : 0, downloaded, total);
    });
    onProgress("extracting", 0);
    await extractArchive(archivePath, extracted);
    await fs.unlink(archivePath);
    const home = await findJdkHome(extracted);
    if (!home) throw new Error("JDK home not found after extraction");
    const bin = path.join(home, "bin", executableName);
    const info = await fs.lstat(bin);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid Java executable");
    if (process.platform !== "win32") await fs.chmod(bin, 0o755);
    if (await getJavaVersion(bin) !== version) throw new Error("Installed Java runtime has unexpected version");
    const relativeBin = path.relative(extracted, bin);

    // Keep an existing invalid runtime recoverable until the verified replacement is published.
    const previous = path.join(staging, "previous");
    let movedPrevious = false;
    try {
      const current = await fs.lstat(runtimePath);
      if (!current.isDirectory() || current.isSymbolicLink()) throw new Error("Unsafe existing managed runtime");
      const existingHome = await findJdkHome(runtimePath);
      if (existingHome) {
        const existingBin = path.join(existingHome, "bin", executableName);
        if (await getJavaVersion(existingBin) === version) return existingBin;
      }
      await renameWithoutOverwrite(runtimePath, previous);
      movedPrevious = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      await renameWithoutOverwrite(extracted, runtimePath);
    } catch (error) {
      if (movedPrevious) {
        try { await renameWithoutOverwrite(previous, runtimePath); }
        catch { preserve = true; throw new Error("Runtime rollback incomplete; previous runtime retained at " + previous); }
      }
      throw error;
    }
    onProgress("extracting", 100);
    return path.join(runtimePath, relativeBin);
  } catch (err) {
    throw new Error("Failed to install Java " + version + ": " + (err instanceof Error ? err.message : String(err)));
  } finally {
    if (staging && !preserve) await fs.rm(staging, { recursive: true, force: true }).catch(console.warn);
  }
}

export function getJavaHome(javaBinaryPath: string): string {
  return path.dirname(path.dirname(javaBinaryPath));
}
