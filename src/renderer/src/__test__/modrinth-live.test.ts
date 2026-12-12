// @vitest-environment node
import { expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { createReadStream } from "fs";
import {
  installModrinthProject, listModrinthInstalls, listModrinthVersions,
  updateModrinthInstall, removeModrinthInstall,
  type ModrinthInstallRequest, type ModrinthInstallEntry
} from "../../../main/lib/modrinth";

const live = process.env.CATALYST_MODRINTH_LIVE_TEST === "1";
const gameVersion = "1.21.1";
const fixtures = [
  { slug: "fabric-api", type: "mod", loader: "fabric", upgrade: true },
  { slug: "lithium", type: "mod", loader: "fabric", upgrade: false },
  { slug: "luckperms", type: "plugin", loader: "paper", upgrade: false },
  { slug: "worldedit", type: "plugin", loader: "paper", upgrade: false },
] as const;

async function api<T>(route: string): Promise<T> {
  const res = await fetch("https://api.modrinth.com/v2/" + route, {
    headers: { "User-Agent": "slyphmp4/Catalyst (GitHub CI integration test)" },
    signal: AbortSignal.timeout(30_000),
    redirect: "error"
  });
  if (!res.ok) throw new Error("Modrinth API " + res.status + ": " + route);
  return await res.json() as T;
}

async function verifyInstalled(root: string, entry: ModrinthInstallEntry) {
  const version = await api<{
    project_id: string; loaders: string[]; game_versions: string[];
    files: { filename: string; size: number; hashes: { sha1: string; sha512: string } }[];
  }>("version/" + encodeURIComponent(entry.versionId));
  expect(version.project_id).toBe(entry.projectId);
  expect(version.loaders).toContain(entry.loader);
  expect(version.game_versions).toContain(gameVersion);
  const metadata = version.files.find(file => file.filename === entry.fileName);
  if (!metadata) throw new Error("Installed filename not in Modrinth version metadata");
  const jar = path.join(root, entry.projectType === "mod" ? "mods" : "plugins", entry.fileName);
  expect((await fs.stat(jar)).size).toBe(metadata.size);
  const sha1 = crypto.createHash("sha1");
  const sha512 = crypto.createHash("sha512");
  for await (const chunk of createReadStream(jar)) { sha1.update(chunk); sha512.update(chunk); }
  expect(sha1.digest("hex")).toBe(metadata.hashes.sha1.toLowerCase());
  expect(sha512.digest("hex")).toBe(metadata.hashes.sha512.toLowerCase());
  const handle = await fs.open(jar, "r");
  try {
    const magic = Buffer.alloc(4);
    await handle.read(magic, 0, magic.length, 0);
    expect(magic.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
  } finally { await handle.close(); }
  console.log("Verified real JAR:", entry.fileName, metadata.size, "bytes; SHA-1 and SHA-512 OK");
  return jar;
}

for (const fixture of fixtures) {
  test.skipIf(!live)("real Modrinth install and removal: " + fixture.slug + " (" + fixture.loader + ")", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-modrinth-live-"));
    try {
      // Resolve canonical ID so the test exercises the same identifier as search results.
      const project = await api<{ id: string; title: string; slug: string }>("project/" + fixture.slug);
      expect(project.id).toBeTruthy();
      const versions = (await listModrinthVersions(project.id, fixture.loader, gameVersion))
        .filter(version => version.loaders.includes(fixture.loader) &&
          version.gameVersions.includes(gameVersion) && version.fileName.toLowerCase().endsWith(".jar"));
      expect(versions.length).toBeGreaterThan(fixture.upgrade ? 1 : 0);
      const selected = fixture.upgrade ? versions[1] : versions.find(version => version.versionType === "release") ?? versions[0];
      const request: ModrinthInstallRequest = {
        projectId: project.id, projectType: fixture.type, loader: fixture.loader,
        gameVersion, title: project.title, slug: project.slug, versionId: selected.id
      };
      const installed = await installModrinthProject(root, request);
      expect(installed.success, installed.error).toBe(true);
      expect(installed.entry?.versionId).toBe(selected.id);
      if (!installed.entry) throw new Error("Missing installed entry");
      let entry = installed.entry;
      const previousJar = await verifyInstalled(root, entry);
      expect(await listModrinthInstalls(root, fixture.type)).toContainEqual(entry);
      if (fixture.upgrade) {
        const updated = await updateModrinthInstall(root, { ...request, versionId: undefined });
        expect(updated.success, updated.error).toBe(true);
        expect(updated.updated).toBe(true);
        expect(updated.entry?.versionId).toBe(versions[0].id);
        if (!updated.entry) throw new Error("Missing updated entry");
        entry = updated.entry;
        const updatedJar = await verifyInstalled(root, entry);
        if (updatedJar !== previousJar) await expect(fs.stat(previousJar)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await listModrinthInstalls(root, fixture.type)).toContainEqual(entry);
      }
      const removed = await removeModrinthInstall(root, project.id);
      expect(removed.success, removed.error).toBe(true);
      expect((await listModrinthInstalls(root, fixture.type)).some(item => item.projectId === project.id)).toBe(false);
      await expect(fs.stat(path.join(root, fixture.type === "mod" ? "mods" : "plugins", entry.fileName))).rejects.toMatchObject({ code: "ENOENT" });
      const transactionDirs = (await fs.readdir(path.join(root, ".catalyst"))).filter(name => name.startsWith("addon-transaction-"));
      expect(transactionDirs).toEqual([]);
      console.log("Verified install, manifest and removal:", fixture.slug, fixture.loader, gameVersion);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }, 180_000);
}
