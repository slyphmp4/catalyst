// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import AdmZip from "adm-zip";
import { createBackupArchive } from "../../../main/lib/backup-archive";

describe("backup archive creation", () => {
  let temp: string, server: string, output: string;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-backup-"));
    server = path.join(temp, "server");
    output = path.join(temp, "staged.zip");
    await fs.mkdir(path.join(server, "world", "empty"), { recursive: true });
    await fs.mkdir(path.join(server, "backups"));
    await fs.writeFile(path.join(server, "world", "level.dat"), "world data");
    await fs.writeFile(path.join(server, "server.properties"), "config");
    await fs.writeFile(path.join(server, "backups", "old.zip"), "old backup");
  });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

  test("creates a complete readable ZIP and preserves empty directories while excluding backups", async () => {
    const result = await createBackupArchive(server, output, "backups");
    const zip = new AdmZip(output);
    expect(zip.readAsText("world/level.dat")).toBe("world data");
    expect(zip.readAsText("server.properties")).toBe("config");
    expect(zip.getEntry("world/empty/")?.isDirectory).toBe(true);
    expect(zip.getEntries().some(entry => entry.entryName.startsWith("backups/"))).toBe(false);
    expect(result.processedFiles).toBe(2);
    expect(result.size).toBe((await fs.stat(output)).size);
  });

  test("rejects links instead of silently publishing an incomplete archive", async () => {
    const outside = path.join(temp, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "private.txt"), "outside");
    await fs.symlink(outside, path.join(server, "external"), process.platform === "win32" ? "junction" : "dir");
    await expect(createBackupArchive(server, output, "backups")).rejects.toThrow("linked or special");
    await expect(fs.stat(output)).rejects.toMatchObject({code: "ENOENT"});
  });

  test("never overwrites an existing archive", async () => {
    await fs.writeFile(output, "previous backup");
    await expect(createBackupArchive(server, output, "backups")).rejects.toThrow();
    expect(await fs.readFile(output, "utf8")).toBe("previous backup");
  });

  test("rejects a hard link before writing an archive", async () => {
    await fs.link(path.join(server, "server.properties"), path.join(server, "alias"));
    await expect(createBackupArchive(server, output, "backups")).rejects.toThrow("linked or special");
    await expect(fs.stat(output)).rejects.toMatchObject({code: "ENOENT"});
  });
});
