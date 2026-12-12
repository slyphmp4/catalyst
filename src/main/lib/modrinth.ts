import path from "path";
import fs from "fs/promises";
import { createWriteStream } from "fs";
import crypto from "crypto";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";

import { resolveSafeServerPath, sanitizeDownloadFileName, assertRegularServerFile } from "./safety";
import { assertNoPendingRestore } from "./restore-guard";
import { AddonChange, commitAddonChanges, ensureAddonDirectory } from "./addon-transaction";

const MODRINTH_API_BASE = "https://api.modrinth.com/v2";
const META_DIR_NAME = ".catalyst";
const MANIFEST_NAME = "modrinth.json";
const MODRINTH_CACHE_TTL_MS = 5 * 60 * 1000;
const activeMutations = new Set<string>();

function reserveMutation(serverPath: string): (() => void) | null {
  const key = path.resolve(serverPath);
  const normalized = process.platform === "win32" || process.platform === "darwin" ? key.toLowerCase() : key;
  if (activeMutations.has(normalized)) return null;
  activeMutations.add(normalized);
  return () => { activeMutations.delete(normalized); };
}

async function createTransactionDir(serverPath: string): Promise<string> {
  await assertNoPendingRestore(serverPath);
  const meta = resolveSafeServerPath(serverPath, META_DIR_NAME);
  await ensureAddonDirectory(meta);
  return fs.mkdtemp(path.join(meta, "addon-transaction-"));
}

async function cleanupTransaction(dir: string | undefined, preserve: boolean): Promise<void> {
  if (dir && !preserve) await fs.rm(dir, { recursive: true, force: true }).catch(console.warn);
}

export type ModrinthProjectType = "plugin" | "mod";

export type ModrinthSearchParams = {
  query: string;
  projectType: ModrinthProjectType;
  loader?: string;
  gameVersion?: string;
  limit?: number;
  offset?: number;
  sort?: "relevance" | "downloads" | "updated" | "newest";
};

export type ModrinthSearchHit = {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl?: string;
  categories?: string[];
  clientSide?: string;
  serverSide?: string;
  downloads: number;
  follows: number;
  author: string;
  dateModified: string;
};

export type ModrinthSearchResult = {
  hits: ModrinthSearchHit[];
  totalHits: number;
};

export type ModrinthInstallRequest = {
  projectId: string;
  projectType: ModrinthProjectType;
  loader?: string;
  gameVersion?: string;
  versionId?: string;
  title?: string;
  slug?: string;
  iconUrl?: string;
};

export type ModrinthVersionOption = {
  id: string;
  name: string;
  versionNumber: string;
  versionType: "release" | "beta" | "alpha";
  datePublished: string;
  loaders: string[];
  gameVersions: string[];
  fileName: string;
  fileSize?: number;
};

export type ModrinthInstallEntry = {
  projectId: string;
  versionId: string;
  fileName: string;
  title: string;
  slug?: string;
  iconUrl?: string;
  projectType: ModrinthProjectType;
  loader?: string;
  gameVersion?: string;
  installedAt: string;
};

export type ModrinthInstallResult = {
  success: boolean;
  entry?: ModrinthInstallEntry;
  error?: string;
};

export type ModrinthUpdateResult = {
  success: boolean;
  updated: boolean;
  entry?: ModrinthInstallEntry;
  error?: string;
};

export type ModrinthGalleryImage = {
  url: string;
  title?: string;
  description?: string;
  featured?: boolean;
};

export type ModrinthProjectDetails = {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  iconUrl?: string;
  downloads: number;
  followers: number;
  clientSide?: string;
  serverSide?: string;
  categories?: string[];
  projectUrl?: string;
  sourceUrl?: string;
  issuesUrl?: string;
  wikiUrl?: string;
  gallery: ModrinthGalleryImage[];
};

type ModrinthVersionFile = {
  url: string;
  filename: string;
  primary?: boolean;
  size?: number;
  hashes?: {
    sha1?: string;
    sha512?: string;
  };
};

type ModrinthVersionDependency = {
  version_id?: string;
  project_id?: string;
  dependency_type: "required" | "optional" | "incompatible" | "embedded";
};

type ModrinthVersion = {
  id: string;
  name: string;
  version_number: string;
  version_type: "release" | "beta" | "alpha";
  date_published: string;
  loaders: string[];
  game_versions: string[];
  files: ModrinthVersionFile[];
  dependencies?: ModrinthVersionDependency[];
};

type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

const versionCache = new Map<string, CacheEntry<ModrinthVersion[]>>();
const versionRequests = new Map<string, Promise<ModrinthVersion[]>>();
const projectCache = new Map<string, CacheEntry<ModrinthProjectDetails>>();
const projectRequests = new Map<string, Promise<ModrinthProjectDetails>>();

function getCacheEntry<T>(cache: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCacheEntry<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T): void {
  cache.set(key, {
    expiresAt: Date.now() + MODRINTH_CACHE_TTL_MS,
    value,
  });
}

function buildVersionsUrl(projectId: string, loader?: string, gameVersion?: string): URL {
  const url = new URL(`${MODRINTH_API_BASE}/project/${projectId}/version`);
  if (loader) {
    url.searchParams.set("loaders", JSON.stringify([loader]));
  }
  if (gameVersion) {
    url.searchParams.set("game_versions", JSON.stringify([gameVersion]));
  }
  return url;
}

async function fetchModrinthVersions(
  projectId: string,
  loader?: string,
  gameVersion?: string
): Promise<ModrinthVersion[]> {
  const cacheKey = `${projectId}:${loader ?? "any"}:${gameVersion ?? "any"}`;
  const cached = getCacheEntry(versionCache, cacheKey);
  if (cached) return cached;

  const inFlight = versionRequests.get(cacheKey);
  if (inFlight) return inFlight;

  const request = fetch(buildVersionsUrl(projectId, loader, gameVersion).toString(), {
    headers: {
      "User-Agent": "Catalyst/1.0 (Modrinth API)",
    },
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`Modrinth versions failed: ${res.status}`);
      }

      const versions = (await res.json()) as ModrinthVersion[];
      versions.sort((a, b) =>
        new Date(b.date_published).getTime() - new Date(a.date_published).getTime()
      );
      setCacheEntry(versionCache, cacheKey, versions);
      return versions;
    })
    .finally(() => {
      versionRequests.delete(cacheKey);
    });

  versionRequests.set(cacheKey, request);
  return request;
}

async function fetchModrinthProject(projectId: string): Promise<ModrinthProjectDetails> {
  const cached = getCacheEntry(projectCache, projectId);
  if (cached) return cached;

  const inFlight = projectRequests.get(projectId);
  if (inFlight) return inFlight;

  const request = fetch(`${MODRINTH_API_BASE}/project/${projectId}`, {
    headers: {
      "User-Agent": "Catalyst/1.0 (Modrinth API)",
    },
  })
    .then(async (projectRes) => {
      if (!projectRes.ok) {
        throw new Error(`Modrinth project failed: ${projectRes.status}`);
      }

      const project = (await projectRes.json()) as {
        slug: string;
        title: string;
        description: string;
        body: string;
        icon_url?: string;
        downloads: number;
        followers: number;
        client_side?: string;
        server_side?: string;
        categories?: string[];
        project_url?: string;
        source_url?: string;
        issues_url?: string;
        wiki_url?: string;
        gallery?: Array<{
          url: string;
          title?: string;
          description?: string;
          featured?: boolean;
        }>;
      };

      const gallery: ModrinthGalleryImage[] = (project.gallery || []).map((item) => ({
        url: item.url,
        title: item.title,
        description: item.description,
        featured: item.featured,
      }));

      const detail: ModrinthProjectDetails = {
        projectId,
        slug: project.slug,
        title: project.title,
        description: project.description,
        body: project.body,
        iconUrl: project.icon_url,
        downloads: project.downloads,
        followers: project.followers,
        clientSide: project.client_side,
        serverSide: project.server_side,
        categories: project.categories,
        projectUrl: project.project_url,
        sourceUrl: project.source_url,
        issuesUrl: project.issues_url,
        wikiUrl: project.wiki_url,
        gallery,
      };

      setCacheEntry(projectCache, projectId, detail);
      return detail;
    })
    .finally(() => {
      projectRequests.delete(projectId);
    });

  projectRequests.set(projectId, request);
  return request;
}

export async function listModrinthVersions(
  projectId: string,
  loader?: string,
  gameVersion?: string
): Promise<ModrinthVersionOption[]> {
  let versions = await fetchModrinthVersions(projectId, loader, gameVersion);
  if (versions.length === 0 && gameVersion) {
    versions = await fetchModrinthVersions(projectId, loader);
  }
  if (versions.length === 0 && loader) {
    versions = await fetchModrinthVersions(projectId, undefined, gameVersion);
  }
  if (versions.length === 0) {
    versions = await fetchModrinthVersions(projectId);
  }
  return versions.map((version) => {
    const file = version.files.find((f) => f.primary) ?? version.files[0];
    return {
      id: version.id,
      name: version.name,
      versionNumber: version.version_number,
      versionType: version.version_type,
      datePublished: version.date_published,
      loaders: version.loaders ?? [],
      gameVersions: version.game_versions ?? [],
      fileName: file?.filename ?? "No primary file",
      fileSize: file?.size,
    };
  });
}

function getManifestPath(serverPath: string): string {
  return resolveSafeServerPath(serverPath, path.join(META_DIR_NAME, MANIFEST_NAME));
}

async function readManifest(serverPath: string): Promise<ModrinthInstallEntry[]> {
  const manifestPath = getManifestPath(serverPath);
  try {
    const info = await assertRegularServerFile(manifestPath);
    if (info.size > 8 * 1024 * 1024) throw new Error("Modrinth manifest exceeds size limit");
    const content = await fs.readFile(manifestPath, "utf-8");
    const entries = JSON.parse(content) as ModrinthInstallEntry[];
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.projectId !== "string" || !entry.projectId ||
        typeof entry.versionId !== "string" || !entry.versionId ||
        typeof entry.fileName !== "string" || !entry.fileName.toLowerCase().endsWith(".jar") || !["mod", "plugin"].includes(entry.projectType))) {
      throw new Error("Invalid Modrinth manifest");
    }
    const ids = new Set<string>();
    const filenames = new Set<string>();
    for (const entry of entries) {
      const file = sanitizeDownloadFileName(entry.fileName);
      const key = entry.projectType + "/" + (process.platform === "win32" || process.platform === "darwin" ? file.toLowerCase() : file);
      if (ids.has(entry.projectId) || filenames.has(key)) throw new Error("Conflicting Modrinth manifest entries");
      ids.add(entry.projectId);
      filenames.add(key);
    }
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeManifest(
  serverPath: string,
  entries: ModrinthInstallEntry[]
): Promise<void> {
  const manifestPath = getManifestPath(serverPath);
  const metaDir = path.dirname(manifestPath);
  await ensureAddonDirectory(metaDir);
  try { await assertRegularServerFile(manifestPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const temporary = path.join(metaDir, ".manifest-" + crypto.randomUUID() + ".tmp");
  try {
    await fs.writeFile(temporary, JSON.stringify(entries, null, 2), { encoding: "utf-8", flag: "wx" });
    await fs.rename(temporary, manifestPath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(console.warn);
  }
}

function getInstallFolder(projectType: ModrinthProjectType): string {
  return projectType === "plugin" ? "plugins" : "mods";
}

function getSafeInstallPath(installDir: string, fileName: string): { fileName: string; filePath: string } {
  const safeFileName = sanitizeDownloadFileName(fileName);
  if (!safeFileName.toLowerCase().endsWith(".jar")) throw new Error("Add-on must be a JAR file");
  const filePath = resolveSafeServerPath(installDir, safeFileName);
  return { fileName: safeFileName, filePath };
}

function buildFacets(
  params: ModrinthSearchParams,
  options?: { includeLoader?: boolean; includeVersion?: boolean }
): string {
  const facets: string[][] = [];
  facets.push([`project_type:${params.projectType}`]);
  if (params.gameVersion && options?.includeVersion !== false) {
    facets.push([`versions:${params.gameVersion}`]);
  }
  if (params.loader && options?.includeLoader !== false) {
    facets.push([`categories:${params.loader}`]);
  }
  return JSON.stringify(facets);
}

export async function searchModrinthProjects(
  params: ModrinthSearchParams
): Promise<ModrinthSearchResult> {
  const trySearch = async (facets: string) => {
    const rawLimit = Number(params.limit ?? 20);
    const rawOffset = Number(params.offset ?? 0);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
      : 20;
    const offset = Number.isFinite(rawOffset)
      ? Math.max(0, Math.floor(rawOffset))
      : 0;
    const url = new URL(`${MODRINTH_API_BASE}/search`);
    url.searchParams.set("query", params.query || "");
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("index", params.sort ?? "relevance");
    url.searchParams.set("facets", facets);

    const res = await fetch(url.toString(), {
      headers: {
        "User-Agent": "Catalyst/1.0 (Modrinth API)",
      },
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Modrinth search failed: ${res.status} ${body}`);
    }

    return (await res.json()) as {
    hits: Array<{
      project_id: string;
      slug: string;
      title: string;
      description: string;
      icon_url?: string;
      categories?: string[];
      client_side?: string;
      server_side?: string;
      downloads: number;
      follows: number;
      author: string;
      date_modified: string;
    }>;
      total_hits: number;
    };
  };

  let data: Awaited<ReturnType<typeof trySearch>>;

  try {
    data = await trySearch(buildFacets(params));
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (message.includes("400")) {
      try {
        data = await trySearch(buildFacets(params, { includeLoader: false }));
      } catch (innerErr) {
        const innerMessage = innerErr instanceof Error ? innerErr.message : "";
        if (innerMessage.includes("400")) {
          data = await trySearch(
            buildFacets(params, { includeLoader: false, includeVersion: false })
          );
        } else {
          throw innerErr;
        }
      }
    } else {
      throw err;
    }
  }

  return {
    hits: data.hits.map((hit) => ({
      projectId: hit.project_id,
      slug: hit.slug,
      title: hit.title,
      description: hit.description,
      iconUrl: hit.icon_url,
      categories: hit.categories,
      clientSide: hit.client_side,
      serverSide: hit.server_side,
      downloads: hit.downloads,
      follows: hit.follows,
      author: hit.author,
      dateModified: hit.date_modified,
    })),
    totalHits: data.total_hits,
  };
}

export async function getModrinthProjectDetails(
  projectId: string
): Promise<ModrinthProjectDetails> {
  return fetchModrinthProject(projectId);
}

async function getLatestVersion(
  projectId: string,
  loader?: string,
  gameVersion?: string
): Promise<ModrinthVersion> {
  const versions = await fetchModrinthVersions(projectId, loader, gameVersion);
  if (versions.length === 0) {
    throw new Error("No compatible versions found");
  }

  return versions[0];
}

async function getVersionById(
  projectId: string,
  versionId: string,
  _loader?: string,
  _gameVersion?: string
): Promise<ModrinthVersion> {
  const versions = await fetchModrinthVersions(projectId);
  const version = versions.find((candidate) => candidate.id === versionId);
  if (!version) {
    throw new Error("Selected version was not found on Modrinth");
  }
  return version;
}

async function downloadFile(
  url: string,
  filePath: string,
  hashes?: ModrinthVersionFile["hashes"],
  expectedSize?: number
): Promise<void> {
  const maxBytes = 512 * 1024 * 1024;
  if (!hashes || (!hashes.sha1 && !hashes.sha512) ||
      (hashes.sha1 !== undefined && !/^[0-9a-f]{40}$/i.test(hashes.sha1)) ||
      (hashes.sha512 !== undefined && !/^[0-9a-f]{128}$/i.test(hashes.sha512))) {
    throw new Error("Missing or invalid Modrinth download checksum");
  }
  if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize <= 0 || expectedSize > maxBytes)) {
    throw new Error("Invalid Modrinth download size");
  }
  const signal = AbortSignal.timeout(5 * 60_000);
  const validateUrl = (value: string) => {
    const target = new URL(value);
    if (target.protocol !== "https:" || target.hostname !== "cdn.modrinth.com" ||
        target.username || target.password || (target.port && target.port !== "443")) {
      throw new Error("Unsafe Modrinth download URL");
    }
    return target;
  };
  let target = validateUrl(url);
  let res: Response | undefined;
  for (let redirects = 0; redirects <= 5; redirects++) {
    res = await fetch(target, { redirect: "manual", signal });
    if (![301, 302, 303, 307, 308].includes(res.status)) break;
    const location = res.headers.get("location");
    await res.body?.cancel();
    if (!location || redirects === 5) throw new Error("Invalid Modrinth download redirect");
    target = validateUrl(new URL(location, target).href);
  }
  if (!res?.ok || !res.body) {
    await res?.body?.cancel();
    throw new Error("Modrinth download failed: " + (res?.status ?? "no response"));
  }
  const sha1 = crypto.createHash("sha1");
  const sha512 = crypto.createHash("sha512");
  let bytes = 0;
  const hashStream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxBytes || (expectedSize !== undefined && bytes > expectedSize)) {
        callback(new Error("Modrinth download exceeds expected size"));
        return;
      }
      sha1.update(chunk);
      sha512.update(chunk);
      callback(null, chunk);
    },
  });
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(filePath, "wx");
    await pipeline(Readable.fromWeb(res.body as any), hashStream, handle.createWriteStream(), { signal });
    if (!bytes || (expectedSize !== undefined && bytes !== expectedSize) ||
        (hashes.sha1 !== undefined && sha1.digest("hex") !== hashes.sha1.toLowerCase()) ||
        (hashes.sha512 !== undefined && sha512.digest("hex") !== hashes.sha512.toLowerCase())) {
      throw new Error("Download integrity check failed");
    }
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {});
      await fs.rm(filePath, { force: true }).catch(() => {});
    }
    throw error;
  }
}

export async function listModrinthInstalls(
  serverPath: string,
  projectType: ModrinthProjectType
): Promise<ModrinthInstallEntry[]> {
  const entries = await readManifest(serverPath);
  const filtered: ModrinthInstallEntry[] = [];

  for (const entry of entries) {
    if (entry.projectType !== projectType) continue;
    try {
      const filePath = resolveSafeServerPath(serverPath, path.join(getInstallFolder(entry.projectType), sanitizeDownloadFileName(entry.fileName)));
      await assertRegularServerFile(filePath);
      filtered.push(entry);
    } catch {
      // Skip missing file
    }
  }

  return filtered;
}

async function installVersionWithDependencies(
  serverPath: string,
  request: ModrinthInstallRequest,
  version: ModrinthVersion,
  entries: ModrinthInstallEntry[],
  visited: Set<string>,
  transactionDir: string,
  changes: AddonChange[]
): Promise<ModrinthInstallEntry> {
  if (visited.has(request.projectId)) {
    const existing = entries.find((entry) => entry.projectId === request.projectId);
    if (existing) return existing;
    throw new Error(`Circular Modrinth dependency detected for ${request.projectId}`);
  }
  visited.add(request.projectId);

  const requiredDependencies = (version.dependencies ?? []).filter(
    (dependency) => dependency.dependency_type === "required" && dependency.project_id
  );

  for (const dependency of requiredDependencies) {
    const dependencyProjectId = dependency.project_id!;
    const alreadyInstalled = entries.find((entry) => entry.projectId === dependencyProjectId);
    if (alreadyInstalled) {
      if (alreadyInstalled.projectType !== request.projectType ||
          (dependency.version_id && alreadyInstalled.versionId !== dependency.version_id)) {
        throw new Error("Installed dependency has an incompatible version: " + dependencyProjectId);
      }
      const pending = changes.find(change => change.target === getSafeInstallPath(resolveSafeServerPath(serverPath, getInstallFolder(alreadyInstalled.projectType)), alreadyInstalled.fileName).filePath);
      if (!pending) {
        const installedFile = resolveSafeServerPath(serverPath, path.join(getInstallFolder(alreadyInstalled.projectType), alreadyInstalled.fileName));
        await assertRegularServerFile(installedFile);
      }
      continue;
    }

    const dependencyVersion = dependency.version_id
      ? await getVersionById(dependencyProjectId, dependency.version_id)
      : await getLatestVersion(dependencyProjectId, request.loader, request.gameVersion);
    const dependencyProject = await fetchModrinthProject(dependencyProjectId).catch(() => null);

    await installVersionWithDependencies(
      serverPath,
      {
        projectId: dependencyProjectId,
        projectType: request.projectType,
        loader: request.loader,
        gameVersion: request.gameVersion,
        versionId: dependency.version_id,
        title: dependencyProject?.title ?? dependencyProjectId,
        slug: dependencyProject?.slug,
        iconUrl: dependencyProject?.iconUrl,
      },
      dependencyVersion,
      entries,
      visited,
      transactionDir,
      changes
    );
  }

  const file = version.files.find((f) => f.primary) ?? version.files[0];
  if (!file) {
    throw new Error("No downloadable file available");
  }

  const installDir = resolveSafeServerPath(serverPath, getInstallFolder(request.projectType));
  await ensureAddonDirectory(installDir);

  const existing = entries.find((e) => e.projectId === request.projectId);
  if (existing && existing.projectType !== request.projectType) throw new Error("Add-on type mismatch");
  const target = getSafeInstallPath(installDir, file.filename);
  const staged = path.join(transactionDir, "download-" + changes.length);
  await downloadFile(file.url, staged, file.hashes, file.size);
  changes.push({
    previous: existing ? getSafeInstallPath(installDir, existing.fileName).filePath : undefined,
    target: target.filePath,
    staged,
  });

  const entry: ModrinthInstallEntry = {
    projectId: request.projectId,
    versionId: version.id,
    fileName: target.fileName,
    title: request.title ?? request.projectId,
    slug: request.slug,
    iconUrl: request.iconUrl,
    projectType: request.projectType,
    loader: request.loader,
    gameVersion: request.gameVersion,
    installedAt: new Date().toISOString(),
  };

  const existingIndex = entries.findIndex((e) => e.projectId === request.projectId);
  if (existingIndex >= 0) {
    entries[existingIndex] = entry;
  } else {
    entries.push(entry);
  }

  return entry;
}

export async function installModrinthProject(
  serverPath: string,
  request: ModrinthInstallRequest
): Promise<ModrinthInstallResult> {
  const release = reserveMutation(serverPath);
  if (!release) return { success: false, error: "Another add-on operation is in progress" };
  let transactionDir: string | undefined;
  let preserve = false;
  try {
    transactionDir = await createTransactionDir(serverPath);
    const version = request.versionId
      ? await getVersionById(request.projectId, request.versionId, request.loader, request.gameVersion)
      : await getLatestVersion(request.projectId, request.loader, request.gameVersion);
    const entries = await readManifest(serverPath);
    const changes: AddonChange[] = [];
    const entry = await installVersionWithDependencies(serverPath, request, version, entries, new Set(), transactionDir, changes);
    preserve = true;
    await commitAddonChanges(changes, transactionDir, () => writeManifest(serverPath, entries));
    preserve = false;

    return { success: true, entry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, error: msg };
  } finally {
    await cleanupTransaction(transactionDir, preserve);
    release();
  }
}

export async function updateModrinthInstall(
  serverPath: string,
  request: ModrinthInstallRequest
): Promise<ModrinthUpdateResult> {
  const release = reserveMutation(serverPath);
  if (!release) return { success: false, updated: false, error: "Another add-on operation is in progress" };
  let transactionDir: string | undefined;
  let preserve = false;
  try {
    transactionDir = await createTransactionDir(serverPath);
    const entries = await readManifest(serverPath);
    const existing = entries.find((e) => e.projectId === request.projectId);
    if (!existing) {
      return { success: false, updated: false, error: "Not installed" };
    }

    const version = await getLatestVersion(
      request.projectId,
      request.loader ?? existing.loader,
      request.gameVersion ?? existing.gameVersion
    );

    if (version.id === existing.versionId) {
      return { success: true, updated: false, entry: existing };
    }

    const changes: AddonChange[] = [];
    const entry = await installVersionWithDependencies(
      serverPath,
      { ...request, loader: request.loader ?? existing.loader, gameVersion: request.gameVersion ?? existing.gameVersion, projectType: existing.projectType, title: existing.title, slug: existing.slug, iconUrl: existing.iconUrl },
      version,
      entries,
      new Set(),
      transactionDir,
      changes
    );
    preserve = true;
    await commitAddonChanges(changes, transactionDir, () => writeManifest(serverPath, entries));
    preserve = false;

    return { success: true, updated: true, entry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, updated: false, error: msg };
  } finally {
    await cleanupTransaction(transactionDir, preserve);
    release();
  }
}

export async function removeModrinthInstall(
  serverPath: string,
  projectId: string
): Promise<{ success: boolean; error?: string }> {
  const release = reserveMutation(serverPath);
  if (!release) return { success: false, error: "Another add-on operation is in progress" };
  let transactionDir: string | undefined;
  let preserve = false;
  try {
    transactionDir = await createTransactionDir(serverPath);
    const entries = await readManifest(serverPath);
    const entry = entries.find((e) => e.projectId === projectId);
    if (!entry) return { success: true };

    const installDir = resolveSafeServerPath(serverPath, getInstallFolder(entry.projectType));
    await ensureAddonDirectory(installDir);
    const filePath = getSafeInstallPath(installDir, entry.fileName).filePath;
    const updated = entries.filter((e) => e.projectId !== projectId);
    preserve = true;
    await commitAddonChanges([{ previous: filePath }], transactionDir, () => writeManifest(serverPath, updated));
    preserve = false;

    return { success: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, error: msg };
  } finally {
    await cleanupTransaction(transactionDir, preserve);
    release();
  }
}
